const express = require('express');
const crypto = require('crypto');
const prisma = require('../config/prisma');
const whatsappService = require('../services/whatsapp.service');
const billService = require('../services/bill.service');

// Keeps the serverless function alive after we've answered Meta (no-op outside Vercel).
let waitUntil = (p) => p;
try { ({ waitUntil } = require('@vercel/functions')); } catch { /* optional */ }

const BILLS_PER_HOUR = parseInt(process.env.BILLS_PER_HOUR_LIMIT, 10) || 60;
const PARALLEL = 4; // files read at the same time from one webhook delivery
const HELP_TEXT = 'Namaste! 🙏 This is the Ashirwad Enterprises purchase-bill desk.\n\n📸 Send purchase bills as photos, PDFs or Word (.docx) files — one or many at once — and I will save each one and read the details automatically.\n\nTip: lay paper bills flat, in good light, with all four corners visible.';

const router = express.Router();

// Meta requires a GET endpoint for webhook verification during setup
router.get('/webhook', (req, res) => {
  const verify_token = process.env.META_WEBHOOK_VERIFY_TOKEN;

  let mode = req.query['hub.mode'];
  let token = req.query['hub.verify_token'];
  let challenge = req.query['hub.challenge'];

  if (mode && token) {
    if (mode === 'subscribe' && token === verify_token) {
      console.log('WEBHOOK_VERIFIED');
      res.status(200).send(challenge);
    } else {
      res.sendStatus(403);
    }
  } else {
    res.sendStatus(400);
  }
});

/**
 * Verify Meta's X-Hub-Signature-256 header (HMAC-SHA256 of the raw body with the App Secret).
 * Enforced only when META_APP_SECRET is configured, so existing deployments keep working.
 */
function hasValidSignature(req) {
  const secret = process.env.META_APP_SECRET;
  if (!secret) return true;
  const header = req.get('x-hub-signature-256') || '';
  if (!header.startsWith('sha256=') || !req.rawBody) return false;
  const expected = Buffer.from('sha256=' + crypto.createHmac('sha256', secret).update(req.rawBody).digest('hex'));
  const given = Buffer.from(header);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/**
 * Incoming WhatsApp messages → purchase-bill capture.
 * Photos / PDFs are stored with the original file, read by AI and summarised back.
 * Any other message gets instructions. (The old complaint flow was retired; existing
 * tickets remain available under /api/tickets.)
 */
router.post('/webhook', (req, res) => {
  if (!hasValidSignature(req)) {
    console.warn('[WhatsApp] Rejected webhook with invalid signature');
    return res.sendStatus(401);
  }
  const body = req.body;
  if (body?.object !== 'whatsapp_business_account') return res.sendStatus(404);

  // Answer Meta immediately so it doesn't retry while the AI reads the bill.
  res.sendStatus(200);
  waitUntil(handleWebhook(body).catch((e) => console.error('[WhatsApp] webhook processing error:', e)));
});

async function handleWebhook(body) {
  const ctx = { acked: new Set() }; // senders already told "reading now" in this delivery
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      const contactName = value.contacts?.[0]?.profile?.name || '';
      const messages = value.messages || [];
      // Read several files at once so a batch fits inside the serverless time limit.
      for (let i = 0; i < messages.length; i += PARALLEL) {
        await Promise.all(messages.slice(i, i + PARALLEL).map((message) => handleMessage(message, contactName, ctx)
          .catch((e) => console.error(`[WhatsApp] failed to handle message ${message.id}:`, e.message))));
      }
    }
  }
}

async function reply(to, text) {
  try { await whatsappService.sendMessage(to, text); } catch { /* logged in service */ }
}

async function handleMessage(message, contactName, ctx = { acked: new Set() }) {
  const from = message.from;
  const media = message.type === 'image' ? message.image
    : message.type === 'document' ? message.document : null;

  if (!media) {
    // Only answer things a person typed or sent; ignore reactions/system events.
    if (['text', 'audio', 'video', 'sticker', 'location', 'contacts', 'interactive', 'button'].includes(message.type)) {
      await reply(from, HELP_TEXT);
    }
    return;
  }

  // Meta retries deliveries — never store the same message twice.
  if (await prisma.purchaseBill.findUnique({ where: { waMessageId: message.id }, select: { id: true } })) return;

  const mimeType = billService.normalizeMime(media.mime_type, media.filename);
  if (!billService.SUPPORTED_MIME.test(mimeType)) {
    const name = media.filename ? `"${media.filename}"` : 'That file';
    const hint = /msword|\.doc$/i.test(`${mimeType} ${media.filename || ''}`)
      ? ' Old .doc files are not supported — please save it as .docx or PDF.'
      : /sheet|excel|csv/i.test(`${mimeType} ${media.filename || ''}`)
        ? ' Spreadsheets are not supported — please export it as PDF.'
        : '';
    await reply(from, `Sorry, ${name} can't be read. I accept bills as photos (JPG/PNG), PDFs or Word (.docx) files.${hint}`);
    return;
  }

  const recent = await prisma.purchaseBill.count({
    where: { senderWaNumber: from, createdAt: { gte: new Date(Date.now() - 60 * 60 * 1000) } },
  });
  if (recent >= BILLS_PER_HOUR) {
    await reply(from, `You've sent ${recent} bills in the last hour, which is the limit. Please try again a little later.`);
    return;
  }

  let file;
  try {
    file = await whatsappService.downloadMedia(media.id, { maxBytes: billService.MAX_FILE_BYTES });
  } catch (e) {
    await reply(from, e.code === 'TOO_LARGE'
      ? 'That file is too large (max 4 MB). Please send a photo instead of a scan, or compress the PDF.'
      : 'Sorry, I could not download that file. Please try sending it again.');
    if (e.code !== 'TOO_LARGE') console.error('[WhatsApp] media download failed:', e.message);
    return;
  }

  // One "reading" acknowledgement per burst, not one per file when several are sent together.
  if (!ctx.acked.has(from)) {
    ctx.acked.add(from); // synchronous check-and-set: parallel files in this delivery see it
    const justSent = await prisma.purchaseBill.count({
      where: { senderWaNumber: from, createdAt: { gte: new Date(Date.now() - 45 * 1000) } },
    });
    if (!justSent) await reply(from, '📄 Got it — reading your bill now… (send as many as you like)');
  }

  let bill;
  try {
    bill = await billService.createBill({
      buffer: file.buffer,
      mimeType: billService.normalizeMime(file.mimeType || mimeType, media.filename),
      fileName: media.filename || null,
      source: 'WHATSAPP',
      waMessageId: message.id,
      senderWaNumber: from,
      senderName: contactName,
      notes: media.caption || null,
    });
  } catch (e) {
    if (e.code === 'P2002') return; // a concurrent retry already stored it
    throw e;
  }
  await reply(from, billService.whatsappSummary(bill));
}

module.exports = router;
