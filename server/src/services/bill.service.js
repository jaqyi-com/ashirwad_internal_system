/**
 * Purchase-bill capture: store the original file, read it with a vision model,
 * and save the structured fields. Bills are a standalone record — they never
 * touch stock, purchase orders or the inventory ledger.
 */
const crypto = require('crypto');
const { OpenAI } = require('openai');
const mammoth = require('mammoth');
const prisma = require('../config/prisma');
const { nextDocNumber, withDocNumberRetry, round2, TX_OPTIONS } = require('../utils/stock');

// Vercel caps a serverless response at ~4.5 MB, and the file is served back through the API.
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const SUPPORTED_MIME = /^(image\/(jpeg|jpg|png|webp|gif|heic|heif)|application\/pdf|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document)$/i;
const MAX_BILLS_PER_FILE = 10;
const EXT_MIME = { pdf: 'application/pdf', docx: DOCX_MIME, jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif' };

/** Fix generic / missing MIME types using the file extension (phones often send octet-stream). */
function normalizeMime(mimeType, fileName) {
  let m = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (m === 'image/jpg') m = 'image/jpeg';
  if (!m || m === 'application/octet-stream' || m === 'application/zip' || m === 'binary/octet-stream') {
    const ext = String(fileName || '').toLowerCase().split('.').pop();
    if (EXT_MIME[ext]) return EXT_MIME[ext];
  }
  return m;
}
// Gemini is preferred when configured; OpenAI is the fallback.
const PROVIDER = process.env.GEMINI_API_KEY ? 'gemini' : process.env.OPENAI_API_KEY ? 'openai' : null;
const MODEL = process.env.BILL_AI_MODEL || (PROVIDER === 'openai' ? 'gpt-4o' : 'gemini-3.5-flash');
// Tried in order when the primary Gemini model is busy (429/503), retired (404) or slow.
const GEMINI_FALLBACKS = (process.env.BILL_AI_FALLBACK_MODELS ?? 'gemini-flash-lite-latest').split(',').map((m) => m.trim()).filter(Boolean);
const GEMINI_URL = (process.env.GEMINI_API_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');

const openai = PROVIDER === 'openai' ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY }) : null;

const SYSTEM_PROMPT = `You read purchase bills / tax invoices (mostly Indian GST invoices, sometimes handwritten or photographed at an angle) and extract their contents.
A single file may contain SEVERAL separate bills (e.g. a PDF where each page is a different invoice, or one photo with two receipts).
Return one entry per distinct bill, in the order they appear. Several pages belonging to the same bill are ONE entry. At most ${MAX_BILLS_PER_FILE} entries.
Respond ONLY with JSON of exactly this shape. Use null for anything not present or unreadable — never guess or invent values.
{ "bills": [ {
  "isBill": boolean,                 // false if the image is clearly not a bill/invoice/receipt
  "vendorName": string|null,         // the SELLER who issued the bill
  "vendorGstin": string|null,        // 15-char GSTIN of the seller
  "vendorPhone": string|null,
  "vendorAddress": string|null,
  "buyerName": string|null,          // billed-to party
  "buyerGstin": string|null,
  "invoiceNumber": string|null,
  "invoiceDate": "YYYY-MM-DD"|null,  // Indian bills are usually DD/MM/YYYY — convert carefully
  "category": string|null,           // short spend category, e.g. "Hardware", "Fuel", "Electrical", "Stationery", "Food", "Transport", "Raw material", "Services"
  "paymentMode": string|null,        // Cash / UPI / Card / Credit / Bank transfer, if printed
  "currency": "INR",
  "items": [ { "description": string, "hsn": string|null, "quantity": number|null, "unit": string|null, "rate": number|null, "gstPercent": number|null, "amount": number|null } ],
  "subtotal": number|null,           // taxable value before GST
  "cgst": number|null, "sgst": number|null, "igst": number|null,
  "taxAmount": number|null,          // total GST
  "discount": number|null,
  "otherCharges": number|null,       // freight, packing, etc.
  "roundOff": number|null,           // signed
  "totalAmount": number|null,        // final payable / grand total
  "confidence": number               // 0-1, your confidence in this bill's extraction
} ] }
Numbers must be plain numbers without currency symbols or thousands separators.`;

const toNum = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? round2(n) : null;
};
const toStr = (v, max = 500) => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
};
const toDate = (v) => {
  if (!v) return null;
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const year = d.getUTCFullYear();
  return Number.isNaN(d.getTime()) || year < 2000 || year > new Date().getFullYear() + 1 ? null : d;
};

/** Normalise model output into PurchaseBill columns. */
function mapExtraction(x) {
  const items = Array.isArray(x.items) ? x.items.slice(0, 200).map((it) => ({
    description: toStr(it?.description, 300) || '—',
    hsn: toStr(it?.hsn, 20),
    quantity: toNum(it?.quantity),
    unit: toStr(it?.unit, 20),
    rate: toNum(it?.rate),
    gstPercent: toNum(it?.gstPercent),
    amount: toNum(it?.amount),
  })) : [];
  const gstin = (v) => { const s = toStr(v, 20); return s ? s.replace(/\s/g, '').toUpperCase() : null; };
  const conf = Number(x.confidence);
  return {
    vendorName: toStr(x.vendorName, 200),
    vendorGstin: gstin(x.vendorGstin),
    vendorPhone: toStr(x.vendorPhone, 40),
    vendorAddress: toStr(x.vendorAddress, 500),
    buyerName: toStr(x.buyerName, 200),
    buyerGstin: gstin(x.buyerGstin),
    invoiceNumber: toStr(x.invoiceNumber, 80),
    invoiceDate: toDate(x.invoiceDate),
    category: toStr(x.category, 60),
    paymentMode: toStr(x.paymentMode, 40),
    currency: toStr(x.currency, 8) || 'INR',
    subtotal: toNum(x.subtotal),
    cgst: toNum(x.cgst),
    sgst: toNum(x.sgst),
    igst: toNum(x.igst),
    taxAmount: toNum(x.taxAmount),
    discount: toNum(x.discount),
    otherCharges: toNum(x.otherCharges),
    roundOff: toNum(x.roundOff),
    totalAmount: toNum(x.totalAmount),
    items,
    confidence: Number.isFinite(conf) ? Math.max(0, Math.min(1, conf)) : null,
  };
}

/**
 * Turn a stored file into model input parts: [{ text } | { inline: { mime, b64 } }].
 * Images and PDFs go to the model as-is; Word files are converted to HTML (keeps tables)
 * plus any embedded images (e.g. a scanned bill pasted into a document).
 */
async function buildParts(buffer, mimeType) {
  if (mimeType !== DOCX_MIME) return [{ inline: { mime: mimeType, b64: buffer.toString('base64') } }];

  const images = [];
  const { value: html } = await mammoth.convertToHtml({ buffer }, {
    convertImage: mammoth.images.imgElement(async (image) => {
      const b64 = await image.read('base64');
      if (images.length < 4 && b64.length < 4 * 1024 * 1024 && /^image\/(png|jpe?g|webp|gif)$/i.test(image.contentType)) {
        images.push({ inline: { mime: image.contentType.replace('jpg', 'jpeg'), b64 } });
      }
      return { src: '' };
    }),
  });
  const cleaned = html.replace(/<img[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  const hasText = cleaned.replace(/<[^>]+>/g, '').trim().length > 20;
  if (!hasText && !images.length) throw new Error('The Word file has no readable text or images');
  const parts = [];
  if (hasText) parts.push({ text: `Contents of the Word document (as HTML):\n${cleaned.slice(0, 120000)}` });
  if (images.length) parts.push({ text: 'Images embedded in the document:' }, ...images);
  return parts;
}

// Bill reading is transcription, not reasoning: minimal "thinking" is ~3x faster with the same result.
const GEMINI_THINKING = process.env.BILL_AI_THINKING || 'minimal';

/** Gemini (native REST): JSON output mode. */
async function extractWithGemini(parts, model, timeoutMs, { thinking = GEMINI_THINKING } = {}) {
  const started = Date.now();
  const res = await fetch(`${GEMINI_URL}/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{
        role: 'user',
        parts: [{ text: 'Extract every bill in this file.' }, ...parts.map((p) => (p.text ? { text: p.text } : { inline_data: { mime_type: p.inline.mime, data: p.inline.b64 } }))],
      }],
      generationConfig: {
        temperature: 0,
        responseMimeType: 'application/json',
        ...(thinking && thinking !== 'default' ? { thinkingConfig: { thinkingLevel: thinking } } : {}),
      },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => ({}));
  // Some models don't accept thinkingLevel — retry once without it.
  if (res.status === 400 && thinking && /thinking/i.test(data.error?.message || '')) {
    return extractWithGemini(parts, model, Math.max(3000, timeoutMs - (Date.now() - started)), { thinking: null });
  }
  if (!res.ok) throw Object.assign(new Error(data.error?.message || `Gemini request failed (${res.status})`), { status: res.status });
  const cand = data.candidates?.[0];
  const text = (cand?.content?.parts || []).filter((p) => !p.thought && p.text).map((p) => p.text).join('');
  if (!text) throw new Error(cand?.finishReason ? `AI returned no result (${cand.finishReason})` : 'AI returned an empty response');
  return JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''));
}

async function extractWithOpenAI(parts, fileName) {
  const content = [{ type: 'text', text: 'Extract every bill in this file.' }, ...parts.map((p) => {
    if (p.text) return { type: 'text', text: p.text };
    if (/pdf/i.test(p.inline.mime)) return { type: 'file', file: { filename: fileName || 'bill.pdf', file_data: `data:application/pdf;base64,${p.inline.b64}` } };
    return { type: 'image_url', image_url: { url: `data:${p.inline.mime};base64,${p.inline.b64}`, detail: 'high' } };
  })];
  const res = await openai.chat.completions.create({
    model: MODEL,
    temperature: 0,
    response_format: { type: 'json_object' },
    messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content }],
  }, { timeout: 45000 });
  const out = res.choices?.[0]?.message?.content;
  if (!out) throw new Error('AI returned an empty response');
  return JSON.parse(out);
}

/** Accept both { bills: [...] } and a bare single-bill object. */
function toBillList(raw) {
  const list = Array.isArray(raw?.bills) ? raw.bills : Array.isArray(raw) ? raw : [raw];
  const bills = list.filter((b) => b && typeof b === 'object').slice(0, MAX_BILLS_PER_FILE);
  return bills.length ? bills : [{ isBill: false }];
}

/**
 * Send the file to the configured model.
 * @returns {Promise<{ bills: object[], model: string }>}
 */
async function runExtraction(buffer, mimeType, fileName) {
  if (!PROVIDER) throw new Error('AI reading is not configured (set GEMINI_API_KEY). The original file was saved — fill the details in manually.');
  const parts = await buildParts(buffer, normalizeMime(mimeType, fileName));
  if (PROVIDER === 'openai') return { bills: toBillList(await extractWithOpenAI(parts, fileName)), model: MODEL };

  const models = [MODEL, ...GEMINI_FALLBACKS.filter((m) => m !== MODEL)];
  const deadline = Date.now() + 52000; // stay inside the 60 s serverless limit
  let lastErr;
  for (let i = 0; i < models.length; i++) {
    const remaining = deadline - Date.now();
    if (remaining < 5000) break;
    const perTry = i === models.length - 1 ? remaining : Math.min(25000, remaining);
    try {
      return { bills: toBillList(await extractWithGemini(parts, models[i], perTry)), model: models[i] };
    } catch (err) {
      lastErr = err;
      const retryable = [404, 429, 500, 503].includes(err.status) || /abort|timeout/i.test(err.message);
      console.warn(`[bills] ${models[i]} failed (${err.status || err.message}); ${retryable && i < models.length - 1 ? 'trying next model' : 'giving up'}`);
      if (!retryable) break;
    }
  }
  throw lastErr || new Error('AI reading failed');
}

function friendlyError(err) {
  const msg = String(err?.message || err || 'Unknown error').replace(/^\d{3}\s+/, '').trim();
  if (/timed? ?out|aborted/i.test(msg)) return 'The AI took too long to read this bill.';
  if (/json/i.test(msg)) return 'The AI response could not be understood.';
  if (/Word file/i.test(msg)) return `${msg}.`;
  return `AI could not read this bill: ${msg}`.replace(/[.\s]*$/, '.').slice(0, 500);
}

const partNote = (k, n) => `Bill ${k} of ${n} in the same file.`;
const withPartNote = (notes, k, n) => [toStr(notes, 900), n > 1 ? partNote(k, n) : null].filter(Boolean).join('\n') || null;

// ─── Duplicate detection ────────────────────────────────────────────────
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
/** "SBS/2026/0412", "sbs-2026-0412" and "SBS 2026 0412" all become "SBS20260412". */
const invoiceKeyOf = (inv) => { const k = String(inv || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return k.length >= 2 ? k : null; };
const vendorKey = (name) => String(name || '').toLowerCase()
  .replace(/\b(m\/s|ms|messrs|pvt|private|ltd|limited|llp|co|company|and|the|shree|shri|sri)\b/g, '')
  .replace(/[^a-z0-9]/g, '');
const amountsMatch = (a, b) => a !== null && a !== undefined && b !== null && b !== undefined && Math.abs(Number(a) - Number(b)) <= 1;
function vendorsMatch(a, b) {
  if (a.vendorGstin && b.vendorGstin) return a.vendorGstin === b.vendorGstin;
  const va = vendorKey(a.vendorName); const vb = vendorKey(b.vendorName);
  return va.length >= 4 && vb.length >= 4 && (va === vb || va.includes(vb) || vb.includes(va));
}
/** Same bill number → duplicate unless the GSTINs clearly differ; needs vendor or amount to agree. */
function isSameBill(a, b) {
  if (a.vendorGstin && b.vendorGstin && a.vendorGstin !== b.vendorGstin) return false;
  return vendorsMatch(a, b) || amountsMatch(a.totalAmount, b.totalAmount);
}

const DUP_SELECT = { id: true, refNumber: true, vendorName: true, invoiceNumber: true, totalAmount: true, createdAt: true, senderName: true, senderWaNumber: true, source: true, status: true };

/** Earliest existing bill this one duplicates, or null. Must run inside the dedupe lock. */
async function findOriginal(tx, data, excludeId) {
  let where;
  if (data.invoiceKey) where = { invoiceKey: data.invoiceKey };
  else if (data.totalAmount !== null && data.totalAmount !== undefined && data.invoiceDate) where = { totalAmount: data.totalAmount, invoiceDate: data.invoiceDate };
  else return null;
  const candidates = await tx.purchaseBill.findMany({
    where: { ...where, ...(excludeId ? { id: { not: excludeId } } : {}), status: { notIn: ['DUPLICATE', 'PROCESSING', 'FAILED'] } },
    orderBy: { createdAt: 'asc' },
    select: { ...DUP_SELECT, vendorGstin: true },
    take: 20,
  });
  return candidates.find((c) => (data.invoiceKey ? isSameBill(data, c) : vendorsMatch(data, c))) || null;
}

/**
 * Save extracted data, flagging it as a duplicate of an earlier bill when it matches one.
 * Serialised per bill number with an advisory lock so two copies arriving at once can't both pass.
 */
async function saveWithDupCheck(data, { excludeId, notDuplicate }, write) {
  const lockKey = data.invoiceKey || (data.totalAmount !== null && data.totalAmount !== undefined && data.invoiceDate ? `${data.totalAmount}|${new Date(data.invoiceDate).toISOString().slice(0, 10)}` : null);
  return prisma.$transaction(async (tx) => {
    if (lockKey) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'billdup:' + lockKey}))`;
    const original = notDuplicate || data.isBillFalse ? null : await findOriginal(tx, data, excludeId);
    const { isBillFalse, ...clean } = data;
    const final = original
      ? { ...clean, status: 'DUPLICATE', duplicateOfId: original.id }
      : { ...clean, duplicateOfId: null };
    return write(tx, final);
  }, TX_OPTIONS);
}

/** Columns to save for one extracted bill. */
function billData(b, { model, part, count }) {
  const data = mapExtraction(b);
  return {
    ...data,
    items: data.items,
    invoiceKey: invoiceKeyOf(data.invoiceNumber),
    extractedData: { ...b, _part: part, _count: count },
    aiModel: model,
    status: 'NEEDS_REVIEW',
    errorMessage: b.isBill === false ? 'This does not look like a bill. Check the image.' : null,
    isBillFalse: b.isBill === false,
  };
}

/**
 * (Re)read the stored file for a bill and save the extracted fields. Never throws.
 * When the file holds several bills and `split` is on, extra bills are created as their
 * own records (with a copy of the file) and returned on `result.extraBills`.
 * Re-reading (`split: false`) only refreshes this record, keeping its position in the file.
 * Bills matching an earlier one are saved with status DUPLICATE and `duplicateOf` filled in.
 */
async function processBill(billId, { split = true } = {}) {
  const bill = await prisma.purchaseBill.findUnique({ where: { id: billId }, include: { file: true } });
  if (!bill?.file) return bill;
  const include = { duplicateOf: { select: DUP_SELECT } };
  try {
    const { bills, model } = await runExtraction(Buffer.from(bill.file.data), bill.file.mimeType, bill.file.fileName);
    const count = bills.length;
    const opts = { excludeId: billId, notDuplicate: bill.notDuplicate };

    if (!split) {
      const part = Math.min(Number(bill.extractedData?._part) || 0, count - 1);
      return await saveWithDupCheck(billData(bills[part], { model, part, count }), opts,
        (tx, data) => tx.purchaseBill.update({ where: { id: billId }, data, include }));
    }

    const primary = await saveWithDupCheck(
      { ...billData(bills[0], { model, part: 0, count }), notes: withPartNote(bill.notes, 1, count) }, opts,
      (tx, data) => tx.purchaseBill.update({ where: { id: billId }, data, include }),
    );
    const extraBills = [];
    for (let i = 1; i < count; i++) {
      try {
        extraBills.push(await withDocNumberRetry(() => saveWithDupCheck(
          { ...billData(bills[i], { model, part: i, count }), notes: withPartNote(bill.notes, i + 1, count) }, {},
          async (tx, data) => tx.purchaseBill.create({
            data: {
              refNumber: await nextDocNumber(tx, 'purchaseBill', 'refNumber', 'PB'),
              source: bill.source,
              senderWaNumber: bill.senderWaNumber,
              senderName: bill.senderName,
              uploadedById: bill.uploadedById,
              ...data,
              file: { create: { fileName: bill.file.fileName, mimeType: bill.file.mimeType, size: bill.file.size, sha256: bill.file.sha256, data: bill.file.data } },
            },
            include,
          }),
        )));
      } catch (e) {
        console.error(`[bills] could not save bill ${i + 1}/${count} from ${bill.refNumber}:`, e.message);
      }
    }
    return Object.assign(primary, { extraBills });
  } catch (err) {
    console.error(`[bills] extraction failed for ${bill.refNumber}:`, err.message);
    return prisma.purchaseBill.update({
      where: { id: billId },
      data: { status: 'FAILED', errorMessage: friendlyError(err), aiModel: MODEL },
    });
  }
}

/**
 * Store the original file as a new bill (status PROCESSING), then read it.
 * Returns the first bill after extraction (or failure); any further bills found
 * in the same file are on `.extraBills`.
 *
 * If this exact file was received before, nothing new is stored and the result is
 * `{ duplicateFile: true, originals: [...] }` — unless the earlier copy couldn't be
 * read, in which case that bill is simply read again.
 */
async function createBill({ buffer, mimeType, fileName, source, waMessageId, senderWaNumber, senderName, uploadedById, notes }) {
  const mime = normalizeMime(mimeType, fileName);
  const hash = sha256(buffer);
  const created = await withDocNumberRetry(() => prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'billfile:' + hash}))`;
    const same = await tx.purchaseBillFile.findMany({
      where: { sha256: hash },
      select: { bill: { select: { ...DUP_SELECT, extractedData: true } } },
      orderBy: { createdAt: 'asc' },
    });
    if (same.length) return { duplicateFile: true, originals: same.map((f) => f.bill) };
    const refNumber = await nextDocNumber(tx, 'purchaseBill', 'refNumber', 'PB');
    return tx.purchaseBill.create({
      data: {
        refNumber,
        source,
        status: 'PROCESSING',
        waMessageId: waMessageId || null,
        senderWaNumber: senderWaNumber || null,
        senderName: toStr(senderName, 120),
        uploadedById: uploadedById || null,
        notes: toStr(notes, 1000),
        file: { create: { fileName: toStr(fileName, 200), mimeType: mime, size: buffer.length, sha256: hash, data: buffer } },
      },
    });
  }, TX_OPTIONS));

  if (created.duplicateFile) {
    const failed = created.originals.find((b) => b.status === 'FAILED');
    if (failed && created.originals.length === 1) return Object.assign(await processBill(failed.id), { retriedFailed: true });
    return created;
  }
  return processBill(created.id);
}

/** One-off: fill fingerprints / bill-number keys for bills saved before duplicate tracking existed. */
async function backfillDedupe() {
  const files = await prisma.purchaseBillFile.findMany({ where: { sha256: null }, select: { id: true } });
  for (const { id } of files) {
    const f = await prisma.purchaseBillFile.findUnique({ where: { id }, select: { data: true } });
    await prisma.purchaseBillFile.update({ where: { id }, data: { sha256: sha256(Buffer.from(f.data)) } });
  }
  const bills = await prisma.purchaseBill.findMany({ where: { invoiceKey: null, invoiceNumber: { not: null } }, select: { id: true, invoiceNumber: true } });
  for (const b of bills) await prisma.purchaseBill.update({ where: { id: b.id }, data: { invoiceKey: invoiceKeyOf(b.invoiceNumber) } });
  return { files: files.length, bills: bills.length };
}

const inr = (n) => (n === null || n === undefined ? null
  : `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`);

const fmtDate = (d) => new Date(d).toLocaleDateString('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });

const fmtDateTime = (d) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const who = (b) => b.senderName || (b.senderWaNumber ? `+${b.senderWaNumber}` : null);
const dupLine = (o) => `*${o.refNumber}*${o.vendorName ? ` (${o.vendorName}${o.totalAmount !== null && o.totalAmount !== undefined ? `, ${inr(o.totalAmount)}` : ''})` : ''}, received ${fmtDateTime(o.createdAt)}${who(o) ? ` from ${who(o)}` : ''}`;

/** Reply when the exact same file was sent before (nothing new saved). */
function duplicateFileMessage(result) {
  const o = result.originals;
  if (o.length === 1) return `⚠️ *Already received.* You sent this exact file before — it's bill ${dupLine(o[0])}.\n\nI haven't saved it again.`;
  return `⚠️ *Already received.* You sent this exact file before. It contained ${o.length} bills:\n${o.map((b, i) => `${i + 1}. ${dupLine(b)}`).join('\n')}\n\nI haven't saved it again.`;
}

/** Short WhatsApp reply summarising what was captured from one file. */
function whatsappSummary(result) {
  if (result.duplicateFile) return duplicateFileMessage(result);
  if (result.status === 'FAILED') {
    return `📄 Bill saved as *${result.refNumber}*, but I couldn't read the details automatically.\n\n${result.errorMessage ? `${result.errorMessage}\n\n` : ''}The original file is stored — the team can fill in the details from the web app. You can also try sending a clearer, well-lit photo.`;
  }
  const all = [result, ...(result.extraBills || [])];
  if (all.length > 1) {
    const lines = [`✅ Found *${all.length} bills* in this file:`, ''];
    all.forEach((b, i) => {
      lines.push(`${i + 1}. *${b.refNumber}* — ${b.vendorName || 'Unknown vendor'}${b.totalAmount !== null && b.totalAmount !== undefined ? ` — ${inr(b.totalAmount)}` : ''}${b.invoiceDate ? ` (${fmtDate(b.invoiceDate)})` : ''}${b.status === 'DUPLICATE' && b.duplicateOf ? `\n   ⚠️ Duplicate of *${b.duplicateOf.refNumber}* — not counted` : ''}`);
    });
    const counted = all.filter((b) => b.status !== 'DUPLICATE');
    const sum = counted.reduce((a, b) => a + (Number(b.totalAmount) || 0), 0);
    if (sum) lines.push('', `*Total (new bills):* ${inr(sum)}`);
    lines.push('', 'Details will be reviewed in the Ashirwad IMS.');
    return lines.join('\n');
  }
  const bill = result;
  if (bill.status === 'DUPLICATE' && bill.duplicateOf) {
    return `⚠️ *Duplicate bill.* This is the same bill as ${dupLine(bill.duplicateOf)}.\n\nI've noted it as *${bill.refNumber}* (marked duplicate), and it *won't be counted* again. If it really is a different bill, the team can mark it as "not a duplicate" in the web app.`;
  }
  const lines = [result.retriedFailed ? `✅ Read it this time — bill *${bill.refNumber}*` : `✅ Bill saved as *${bill.refNumber}*`, ''];
  if (bill.vendorName) lines.push(`*Vendor:* ${bill.vendorName}`);
  if (bill.invoiceNumber) lines.push(`*Bill no:* ${bill.invoiceNumber}`);
  if (bill.invoiceDate) lines.push(`*Date:* ${fmtDate(bill.invoiceDate)}`);
  const items = Array.isArray(bill.items) ? bill.items : [];
  if (items.length) lines.push(`*Items:* ${items.length}`);
  if (bill.taxAmount !== null && bill.taxAmount !== undefined) lines.push(`*GST:* ${inr(bill.taxAmount)}`);
  if (bill.totalAmount !== null && bill.totalAmount !== undefined) lines.push(`*Total:* ${inr(bill.totalAmount)}`);
  if (bill.errorMessage) lines.push('', `⚠️ ${bill.errorMessage}`);
  lines.push('', 'Details will be reviewed in the Ashirwad IMS. Send more bills any time — photos, PDFs or Word files.');
  return lines.join('\n');
}

module.exports = { createBill, processBill, whatsappSummary, mapExtraction, normalizeMime, invoiceKeyOf, backfillDedupe, DUP_SELECT, MAX_FILE_BYTES, SUPPORTED_MIME, DOCX_MIME, MODEL };
