// Move existing product images into the database (product_images table).
//
//   node scripts/migrate-product-images.js            # do it
//   node scripts/migrate-product-images.js --dry-run  # only report what it would do
//
// Handles Google Drive links (downloaded) and inline data URIs (the old mobile app's format).
// Safe to run again: images already in the database are skipped. Files on Google Drive are
// left untouched. A link that can't be downloaded is kept as is and reported.

require('dotenv').config();
const prisma = require('../src/config/prisma');
const { imageIdOf, parseDataUri, saveImage, IMAGE_TYPES, MAX_IMAGE_BYTES } = require('../src/utils/productImages');

const DRY = process.argv.includes('--dry-run');

const driveId = (url) => url.match(/drive\.google\.com\/.*?(?:[?&]id=|\/d\/)([\w-]{10,})/)?.[1] || null;

async function download(url) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const mimeType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!IMAGE_TYPES.has(mimeType)) throw new Error(`not an image (${mimeType || 'unknown type'})`);
  const buffer = Buffer.from(await res.arrayBuffer());
  return { buffer, mimeType };
}

async function fetchImage(url) {
  const id = driveId(url);
  // The original file first; Drive's large thumbnail if the original isn't served directly.
  const tries = id
    ? [`https://drive.google.com/uc?export=download&id=${id}`, `https://drive.google.com/thumbnail?id=${id}&sz=w2000`]
    : [url];
  let lastErr;
  for (const u of tries) {
    try {
      const img = await download(u);
      if (img.buffer.length <= MAX_IMAGE_BYTES) return img;
      lastErr = new Error('larger than 5 MB');
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

async function main() {
  const products = await prisma.product.findMany({
    select: { id: true, name: true, productImages: true, designImages: true },
    orderBy: { createdAt: 'asc' },
  });
  const stats = { products: 0, moved: 0, alreadyInDb: 0, failed: 0 };
  const failures = [];

  for (const p of products) {
    const lists = { productImages: p.productImages || [], designImages: p.designImages || [] };
    const pending = [...lists.productImages, ...lists.designImages].filter((u) => u && !imageIdOf(u));
    stats.alreadyInDb += [...lists.productImages, ...lists.designImages].filter((u) => imageIdOf(u)).length;
    if (!pending.length) continue;
    stats.products++;

    // Download outside the transaction; then save this product's images in one go.
    const fetched = new Map();
    for (const u of pending) {
      try { fetched.set(u, parseDataUri(u) || (await fetchImage(u))); }
      catch (e) { stats.failed++; failures.push(`${p.name}: ${u.startsWith('data:') ? 'inline image' : u} — ${e.message}`); }
    }
    if (DRY) { stats.moved += fetched.size; continue; }
    if (!fetched.size) continue;

    await prisma.$transaction(async (tx) => {
      const convert = async (list, kind) => {
        const out = [];
        for (const u of list) {
          const img = fetched.get(u);
          out.push(img ? await saveImage(tx, p.id, kind, img.buffer, img.mimeType) : u);
        }
        return out;
      };
      await tx.product.update({
        where: { id: p.id },
        data: {
          productImages: await convert(lists.productImages, 'product'),
          designImages:  await convert(lists.designImages, 'design'),
        },
      });
    }, { timeout: 60000 });
    stats.moved += fetched.size;
    console.log(`✓ ${p.name}: ${fetched.size} image(s)`);
  }

  console.log(`\n${DRY ? '[dry run] ' : ''}Products with images to move: ${stats.products}`);
  console.log(`Images ${DRY ? 'that would be moved' : 'moved'}: ${stats.moved}`);
  console.log(`Images already in the database: ${stats.alreadyInDb}`);
  console.log(`Could not move: ${stats.failed}`);
  failures.forEach((f) => console.log('  ✗ ' + f));
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
