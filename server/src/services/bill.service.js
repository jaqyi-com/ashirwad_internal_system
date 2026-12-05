/**
 * Purchase-bill capture: store the original file, read it with a vision model,
 * and save the structured fields. Bills are a standalone record — they never
 * touch stock, purchase orders or the inventory ledger.
 */
const { OpenAI } = require('openai');
const prisma = require('../config/prisma');
const { nextDocNumber, withDocNumberRetry, round2, TX_OPTIONS } = require('../utils/stock');

// Vercel caps a serverless response at ~4.5 MB, and the file is served back through the API.
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const SUPPORTED_MIME = /^(image\/(jpeg|jpg|png|webp|gif|heic|heif)|application\/pdf)$/i;
const MODEL = process.env.BILL_AI_MODEL || 'gpt-4o';

const openai = process.env.OPENAI_API_KEY ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY }) : null;

const SYSTEM_PROMPT = `You read purchase bills / tax invoices (mostly Indian GST invoices, sometimes handwritten or photographed at an angle) and extract their contents.
Respond ONLY with a JSON object of exactly this shape. Use null for anything not present or unreadable — never guess or invent values.
{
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
  "confidence": number               // 0-1, your confidence in the extraction overall
}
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

/** Send the file to the vision model and return the parsed JSON. */
async function runExtraction(buffer, mimeType, fileName) {
  if (!openai) throw new Error('AI reading is not configured (OPENAI_API_KEY missing). The original file was saved — fill the details in manually.');
  const b64 = buffer.toString('base64');
  const filePart = /pdf/i.test(mimeType)
    ? { type: 'file', file: { filename: fileName || 'bill.pdf', file_data: `data:application/pdf;base64,${b64}` } }
    : { type: 'image_url', image_url: { url: `data:${mimeType};base64,${b64}`, detail: 'high' } };

  const res = await openai.chat.completions.create({
    model: MODEL,
    temperature: 0,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: [{ type: 'text', text: 'Extract this bill.' }, filePart] },
    ],
  }, { timeout: 45000 });
  const content = res.choices?.[0]?.message?.content;
  if (!content) throw new Error('AI returned an empty response');
  return JSON.parse(content);
}

function friendlyError(err) {
  const msg = String(err?.message || err || 'Unknown error').replace(/^\d{3}\s+/, '').trim();
  if (/timed? ?out/i.test(msg)) return 'The AI took too long to read this bill.';
  if (/json/i.test(msg)) return 'The AI response could not be understood.';
  return `AI could not read this bill: ${msg}`.replace(/[.\s]*$/, '.').slice(0, 500);
}

/** (Re)read the stored file for a bill and save the extracted fields. Never throws. */
async function processBill(billId) {
  const bill = await prisma.purchaseBill.findUnique({ where: { id: billId }, include: { file: true } });
  if (!bill?.file) return bill;
  try {
    const raw = await runExtraction(Buffer.from(bill.file.data), bill.file.mimeType, bill.file.fileName);
    const data = mapExtraction(raw);
    const notABill = raw.isBill === false;
    return await prisma.purchaseBill.update({
      where: { id: billId },
      data: {
        ...data,
        items: data.items,
        extractedData: raw,
        aiModel: MODEL,
        status: 'NEEDS_REVIEW',
        errorMessage: notABill ? 'This does not look like a bill. Check the image.' : null,
      },
    });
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
 * Returns the bill after extraction (or failure).
 */
async function createBill({ buffer, mimeType, fileName, source, waMessageId, senderWaNumber, senderName, uploadedById, notes }) {
  const bill = await withDocNumberRetry(() => prisma.$transaction(async (tx) => {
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
        file: { create: { fileName: toStr(fileName, 200), mimeType, size: buffer.length, data: buffer } },
      },
    });
  }, TX_OPTIONS));
  return processBill(bill.id);
}

const inr = (n) => (n === null || n === undefined ? null
  : `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`);

/** Short WhatsApp reply summarising what was captured. */
function whatsappSummary(bill) {
  if (bill.status === 'FAILED') {
    return `📄 Bill saved as *${bill.refNumber}*, but I couldn't read the details automatically.\n\nThe original image is stored — the team can fill in the details from the web app. You can also try sending a clearer, well-lit photo.`;
  }
  const lines = [`✅ Bill saved as *${bill.refNumber}*`, ''];
  if (bill.vendorName) lines.push(`*Vendor:* ${bill.vendorName}`);
  if (bill.invoiceNumber) lines.push(`*Bill no:* ${bill.invoiceNumber}`);
  if (bill.invoiceDate) lines.push(`*Date:* ${new Date(bill.invoiceDate).toLocaleDateString('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' })}`);
  const items = Array.isArray(bill.items) ? bill.items : [];
  if (items.length) lines.push(`*Items:* ${items.length}`);
  if (bill.taxAmount !== null && bill.taxAmount !== undefined) lines.push(`*GST:* ${inr(bill.taxAmount)}`);
  if (bill.totalAmount !== null && bill.totalAmount !== undefined) lines.push(`*Total:* ${inr(bill.totalAmount)}`);
  if (bill.errorMessage) lines.push('', `⚠️ ${bill.errorMessage}`);
  lines.push('', 'Details will be reviewed in the Ashirwad IMS. Send another photo to add more bills.');
  return lines.join('\n');
}

module.exports = { createBill, processBill, whatsappSummary, mapExtraction, MAX_FILE_BYTES, SUPPORTED_MIME, MODEL };
