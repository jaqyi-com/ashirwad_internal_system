// Print a GST invoice in a new window. The layout code loads only when printing.

export const COPIES = [
  { key: 'original', label: 'Original for Recipient' },
  { key: 'duplicate', label: 'Duplicate for Transporter' },
  { key: 'triplicate', label: 'Triplicate for Supplier' },
];

/**
 * `invoice`: the full invoice, or a function returning a promise of it.
 * The window opens straight away (inside the click) so pop-up blockers allow it.
 */
export async function printInvoice(invoice, copyKeys = ['original']) {
  const win = window.open('', '_blank');
  if (!win) { alert('Allow pop-ups for this site to print invoices.'); return; }
  win.document.write('<p style="font:14px Arial;padding:24px;color:#555">Preparing invoice…</p>');
  try {
    const [{ buildInvoiceHtml }, inv] = await Promise.all([
      import('./invoiceHtml'),
      typeof invoice === 'function' ? invoice() : invoice,
    ]);
    win.document.open(); win.document.write(buildInvoiceHtml(inv, copyKeys)); win.document.close();
    let done = false;
    const go = () => { if (done) return; done = true; try { win.focus(); win.print(); } catch { /* window closed */ } };
    win.onload = go;
    setTimeout(go, 700);
  } catch {
    win.document.body.innerHTML = '<p style="font:14px Arial;padding:24px;color:#b91c1c">Could not prepare the invoice. Close this tab and try again.</p>';
  }
}
