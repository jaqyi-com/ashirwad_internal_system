/**
 * Read a product's photos, design drawings and name with a vision model and describe it
 * as a sheet-metal part (see utils/partModel.js). The result is a suggestion: staff check
 * it in the 3D screen before it is saved.
 */
const sharp = require('sharp');
const { OpenAI } = require('openai');
const prisma = require('../config/prisma');
const { normalizeModel } = require('../utils/partModel');

const PROVIDER = process.env.GEMINI_API_KEY ? 'gemini' : process.env.OPENAI_API_KEY ? 'openai' : null;
const MODEL = process.env.PART_AI_MODEL || process.env.BILL_AI_MODEL || (PROVIDER === 'openai' ? 'gpt-4o' : 'gemini-3.5-flash');
const GEMINI_URL = (process.env.GEMINI_API_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
const MAX_PHOTOS = 6;
const MAX_DRAWINGS = 4;
const TIMEOUT_MS = 45000; // Vercel stops the function at 60 s

const IMAGE_ID_RE = /\/api\/products\/images\/([a-z0-9]+)/i;

const SYSTEM_PROMPT = `You are a sheet-metal engineer. From a product's name, notes, photos and design drawings, describe the part so a 3D model can be built from it.

Model the part as ONE sheet of constant thickness and width, made of flat sections joined by bends:
- flat plate / strip / patti / insert / nut plate: 1 section, no bends
- L-bracket: 2 sections, bends [90]
- U-bracket / channel: 3 sections, bends [90, 90]
- Z-bracket: 3 sections, bends [90, -90]
- other bent shapes: up to 8 sections, following the profile from one end
- washer: kind "washer" with od, id, thickness
Section lengths are OUTSIDE dimensions in mm, in order from one end of the profile. "width" is the sheet width across all sections (the dimension along the bend lines).
A bend angle is how far the sheet turns at that bend: 90 for a right angle, negative to turn the other way, e.g. 135 for a 45° flange.

Holes: list them on the section they are on. x = centre distance from that section's start along its length, y = centre distance from the sheet edge across the width, d = diameter. A slot: d = slot width, slot = overall slot length (along x). A welded nut on a hole: nut = "M6", "M8", etc.

Where numbers come from, in order of trust:
1. Dimensions written on a design drawing (use them exactly).
2. Dimensions in the product name, often "length x width x thickness" (e.g. "Bkt 150*40*2mm" → the part's main sizes are 150 and 40, thickness 2; for a bracket decide from the photos which size is which leg/width).
3. Estimates from photos, scaled from known sizes — only when 1 and 2 are missing.
Never invent holes you cannot see. If the photos don't show the part, describe what the name supports and say so in notes.

Respond ONLY with JSON:
{
  "isPart": boolean,            // false if the images don't show a manufactured metal part at all
  "kind": "sheet" | "washer",
  "thickness": number,
  "width": number,              // sheet only
  "segments": [ { "length": number, "holes": [ { "x": number, "y": number, "d": number, "slot": number, "nut": string|null } ] } ],
  "bends": [ number ],          // one fewer than segments
  "od": number, "id": number,   // washer only
  "source": "drawing" | "name" | "photo-estimate",   // where the main dimensions came from
  "confidence": "high" | "medium" | "low",
  "notes": string               // short, plain English: what you assumed, what staff should check
}`;

const bad = (msg, statusCode = 400) => Object.assign(new Error(msg), { statusCode });

/** Load up to 6 photos and 4 drawings, shrunk so the request stays small and fast. */
async function loadImages(product) {
  const pick = (list, n) => (list || []).map((u) => (typeof u === 'string' ? u.match(IMAGE_ID_RE)?.[1] : null)).filter(Boolean).slice(0, n);
  const photoIds = pick(product.productImages, MAX_PHOTOS);
  const drawingIds = pick(product.designImages, MAX_DRAWINGS);
  const ids = [...photoIds, ...drawingIds];
  if (!ids.length) return { photos: [], drawings: [] };
  const rows = await prisma.productImage.findMany({ where: { productId: product.id, id: { in: ids } }, select: { id: true, mimeType: true, data: true } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const prep = async (id, maxSide) => {
    const r = byId.get(id);
    if (!r) return null;
    try {
      const buf = await sharp(Buffer.from(r.data)).rotate().resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
      return { mime: 'image/jpeg', b64: buf.toString('base64') };
    } catch {
      // e.g. HEIC that sharp can't decode here: the model can still read the original
      return r.data.length <= 4 * 1024 * 1024 ? { mime: r.mimeType, b64: Buffer.from(r.data).toString('base64') } : null;
    }
  };
  // Drawings keep more detail so small dimension text stays readable.
  const photos = (await Promise.all(photoIds.map((id) => prep(id, 1024)))).filter(Boolean);
  const drawings = (await Promise.all(drawingIds.map((id) => prep(id, 1600)))).filter(Boolean);
  return { photos, drawings };
}

function userParts(product, { photos, drawings }) {
  const facts = [
    `Product name: ${product.name}`,
    product.publicName && `Public name: ${product.publicName}`,
    product.description && `Description: ${product.description}`,
    product.specifications && `Specifications: ${product.specifications}`,
    product.partNumber && `Part number: ${product.partNumber}`,
    `Photos attached: ${photos.length}. Design drawings attached: ${drawings.length}.`,
  ].filter(Boolean).join('\n');
  return [
    { text: facts },
    ...(drawings.length ? [{ text: 'Design drawings:' }, ...drawings.map((i) => ({ inline: i }))] : []),
    ...(photos.length ? [{ text: 'Photos of the part:' }, ...photos.map((i) => ({ inline: i }))] : []),
  ];
}

async function askGemini(parts) {
  const res = await fetch(`${GEMINI_URL}/models/${encodeURIComponent(MODEL)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: 'user', parts: parts.map((p) => (p.text ? { text: p.text } : { inline_data: { mime_type: p.inline.mime, data: p.inline.b64 } })) }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json' },
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw bad(data.error?.message || `AI request failed (${res.status})`, 502);
  const cand = data.candidates?.[0];
  const out = (cand?.content?.parts || []).filter((p) => !p.thought && p.text).map((p) => p.text).join('');
  if (!out) throw bad(cand?.finishReason ? `AI returned no result (${cand.finishReason})` : 'AI returned an empty response', 502);
  return JSON.parse(out.replace(/^```(?:json)?\s*|\s*```$/g, ''));
}

async function askOpenAI(parts) {
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const res = await client.chat.completions.create({
    model: MODEL,
    temperature: 0,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: parts.map((p) => (p.text ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: `data:${p.inline.mime};base64,${p.inline.b64}`, detail: 'high' } })) },
    ],
  }, { timeout: TIMEOUT_MS });
  const out = res.choices?.[0]?.message?.content;
  if (!out) throw bad('AI returned an empty response', 502);
  return JSON.parse(out);
}

/** Returns { model, raw } — model is validated, raw is the AI's answer (for showing notes). */
async function suggestModel(productId) {
  if (!PROVIDER) throw bad('No AI key is set up (GEMINI_API_KEY or OPENAI_API_KEY).', 503);
  const product = await prisma.product.findUnique({
    where: { id: productId },
    select: { id: true, name: true, publicName: true, description: true, specifications: true, partNumber: true, productImages: true, designImages: true },
  });
  if (!product) throw bad('Product not found.', 404);
  const images = await loadImages(product);
  const parts = userParts(product, images);

  let raw;
  try {
    raw = PROVIDER === 'gemini' ? await askGemini(parts) : await askOpenAI(parts);
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') throw bad('The AI took too long. Try again, or with fewer photos.', 504);
    if (err instanceof SyntaxError) throw bad('The AI answer could not be read. Try again.', 502);
    throw err;
  }
  if (raw?.isPart === false) {
    throw bad(`The photos don't look like a metal part${raw.notes ? `: ${raw.notes}` : '.'} Upload clear photos or a drawing, or enter the sizes by hand.`, 422);
  }
  let model;
  try {
    model = normalizeModel({ ...raw, showOnWebsite: false });
  } catch (err) {
    throw bad(`The AI's answer was incomplete (${err.message}) Enter or correct the sizes by hand.`, 422);
  }
  return { model, used: { photos: images.photos.length, drawings: images.drawings.length }, aiModel: MODEL };
}

module.exports = { suggestModel };
