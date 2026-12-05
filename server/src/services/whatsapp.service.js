class WhatsAppService {
  constructor() {
    this.token = process.env.META_WHATSAPP_TOKEN;
    this.phoneNumberId = process.env.META_PHONE_NUMBER_ID;
    this.apiVersion = 'v19.0';
    // Overridable for local testing against a mock Graph API.
    this.graphUrl = (process.env.META_GRAPH_URL || 'https://graph.facebook.com').replace(/\/$/, '');
  }

  get isConfigured() {
    return !!(this.token && this.phoneNumberId && !this.token.includes('your_meta'));
  }

  /**
   * Download media a user sent (image/document). Meta gives a short-lived URL
   * that must itself be fetched with the bearer token.
   * @returns {Promise<{ buffer: Buffer, mimeType: string, size: number }>}
   */
  async downloadMedia(mediaId, { maxBytes } = {}) {
    if (!this.token) throw new Error('META_WHATSAPP_TOKEN is not configured');
    const metaRes = await fetch(`${this.graphUrl}/${this.apiVersion}/${encodeURIComponent(mediaId)}`, {
      headers: { Authorization: `Bearer ${this.token}` },
    });
    const meta = await metaRes.json().catch(() => ({}));
    if (!metaRes.ok || !meta.url) throw new Error(meta.error?.message || `Could not look up media ${mediaId}`);
    if (maxBytes && meta.file_size && Number(meta.file_size) > maxBytes) {
      const err = new Error('File too large'); err.code = 'TOO_LARGE'; throw err;
    }
    const fileRes = await fetch(meta.url, { headers: { Authorization: `Bearer ${this.token}` } });
    if (!fileRes.ok) throw new Error(`Media download failed (${fileRes.status})`);
    const buffer = Buffer.from(await fileRes.arrayBuffer());
    if (maxBytes && buffer.length > maxBytes) {
      const err = new Error('File too large'); err.code = 'TOO_LARGE'; throw err;
    }
    return { buffer, mimeType: meta.mime_type || fileRes.headers.get('content-type') || 'application/octet-stream', size: buffer.length };
  }

  async sendMessage(to, bodyText) {
    if (!this.isConfigured) {
      console.log(`[WhatsApp Mock] Sending message to ${to}: ${bodyText}`);
      return { status: 'mocked' };
    }

    // Clean phone number (Meta expects pure numbers, e.g., '919876543210' without '+' or 'whatsapp:')
    let cleanTo = to.replace(/\D/g, '');

    try {
      const response = await fetch(`${this.graphUrl}/${this.apiVersion}/${this.phoneNumberId}/messages`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${this.token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: cleanTo,
          type: 'text',
          text: {
            preview_url: false,
            body: bodyText
          }
        })
      });

      const data = await response.json();
      
      if (!response.ok) {
        throw new Error(data.error?.message || 'Failed to send WhatsApp message');
      }

      return data;
    } catch (error) {
      console.error(`Meta WhatsApp send error to ${cleanTo}:`, error.message);
      throw error;
    }
  }
}

module.exports = new WhatsAppService();
