// Product photos and design drawings are stored in the database (product_images table).
// Product.productImages / designImages keep their URLs in display order, so every
// client (web, mobile app, WhatsApp) can show them with a plain <img src>.

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_PATH = '/api/products/images/';
// No SVG: it can carry scripts, and these are served from the API's own domain.
const IMAGE_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif']);
const IMAGE_ID_RE = /\/api\/products\/images\/([a-z0-9]+)/i;

// Absolute so old app versions and WhatsApp messages can load them too.
const publicBase = () => (process.env.PUBLIC_API_URL || 'https://ashirwad-ims-api.vercel.app').replace(/\/+$/, '');
const imageUrl = (id) => `${publicBase()}${IMAGE_PATH}${id}`;
const imageIdOf = (url) => (typeof url === 'string' ? url.match(IMAGE_ID_RE)?.[1] || null : null);

/** "data:image/jpeg;base64,..." → { buffer, mimeType }, or null if it isn't an image data URI. */
function parseDataUri(s) {
  const m = typeof s === 'string' && s.match(/^data:(image\/[\w.+-]+);base64,(.+)$/s);
  if (!m) return null;
  return { mimeType: m[1].toLowerCase(), buffer: Buffer.from(m[2], 'base64') };
}

async function saveImage(db, productId, kind, buffer, mimeType) {
  const bad = (msg) => Object.assign(new Error(msg), { statusCode: 400 });
  mimeType = String(mimeType || '').toLowerCase();
  if (!IMAGE_TYPES.has(mimeType)) throw bad('Only JPG, PNG, WebP, GIF or HEIC images are allowed.');
  if (!buffer?.length) throw bad('Image is empty.');
  if (buffer.length > MAX_IMAGE_BYTES) throw bad('Each image must be 5 MB or smaller.');
  if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
  const row = await db.productImage.create({
    data: { productId, kind, mimeType, size: buffer.length, data: buffer },
    select: { id: true },
  });
  return imageUrl(row.id);
}

/**
 * Turn a list sent by a client into stored URLs: data URIs are saved as new images,
 * our image URLs are normalised, anything else (old external links) is kept as is.
 */
async function resolveImageList(db, productId, kind, list) {
  if (!Array.isArray(list)) return [];
  // Only keep references to this product's own stored images.
  const ids = list.map(imageIdOf).filter(Boolean);
  const own = new Set(ids.length
    ? (await db.productImage.findMany({ where: { productId, id: { in: ids } }, select: { id: true } })).map((r) => r.id)
    : []);
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string' || !item.trim()) continue;
    const parsed = parseDataUri(item);
    if (parsed) { out.push(await saveImage(db, productId, kind, parsed.buffer, parsed.mimeType)); continue; }
    const id = imageIdOf(item);
    if (!id) { if (!item.startsWith('data:')) out.push(item); }  // an older external link: keep as is
    else if (own.has(id)) out.push(imageUrl(id));
  }
  return out;
}

/** Delete this product's stored images that neither list refers to any more. */
async function pruneImages(db, productId, productImages, designImages) {
  const keep = [...(productImages || []), ...(designImages || [])].map(imageIdOf).filter(Boolean);
  await db.productImage.deleteMany({ where: { productId, id: { notIn: keep } } });
}

module.exports = { MAX_IMAGE_BYTES, IMAGE_TYPES, imageUrl, imageIdOf, parseDataUri, saveImage, resolveImageList, pruneImages };
