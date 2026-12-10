import * as SecureStore from 'expo-secure-store';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import api, { BASE_URL } from './api';

// ─── Types ────────────────────────────────────────────────────────────
export type BillStatus = 'PROCESSING' | 'NEEDS_REVIEW' | 'VERIFIED' | 'FAILED' | 'DUPLICATE';

export interface BillRef {
  id: string;
  refNumber: string;
  vendorName?: string | null;
  invoiceNumber?: string | null;
  totalAmount?: string | number | null;
  createdAt: string;
  senderName?: string | null;
  senderWaNumber?: string | null;
  source: 'WHATSAPP' | 'WEB';
  status: BillStatus;
}

export interface BillItem {
  description?: string | null; hsn?: string | null; quantity?: number | string | null; unit?: string | null;
  rate?: number | string | null; gstPercent?: number | string | null; amount?: number | string | null;
}

export interface Bill extends BillRef {
  vendorGstin?: string | null; vendorPhone?: string | null; vendorAddress?: string | null;
  buyerName?: string | null; buyerGstin?: string | null;
  invoiceDate?: string | null; category?: string | null; paymentMode?: string | null;
  subtotal?: string | null; cgst?: string | null; sgst?: string | null; igst?: string | null; taxAmount?: string | null;
  discount?: string | null; otherCharges?: string | null; roundOff?: string | null;
  items?: BillItem[] | null;
  confidence?: number | null; errorMessage?: string | null; notes?: string | null;
  verifiedAt?: string | null; notDuplicate?: boolean;
  file?: { fileName?: string | null; mimeType: string; size: number } | null;
  duplicateOf?: BillRef | null;
  duplicates?: BillRef[];
  possibleMatches?: BillRef[];
}

export interface BillSummary {
  totalSpend: number; totalCount: number; monthSpend: number; monthCount: number;
  counts: Partial<Record<BillStatus, number>>;
}

// Same labels and colours as the web app
export const STATUS: Record<BillStatus, { label: string; tone: 'gray' | 'yellow' | 'green' | 'red' | 'orange' }> = {
  PROCESSING:   { label: 'Reading…',     tone: 'gray' },
  NEEDS_REVIEW: { label: 'Needs review', tone: 'yellow' },
  VERIFIED:     { label: 'Verified',     tone: 'green' },
  FAILED:       { label: 'Unreadable',   tone: 'red' },
  DUPLICATE:    { label: 'Duplicate',    tone: 'orange' },
};

export const CATEGORIES = ['Hardware', 'Raw material', 'Electrical', 'Fuel', 'Transport', 'Stationery', 'Food', 'Services', 'Repairs', 'Packaging'];
export const MAX_FILE_BYTES = 4 * 1024 * 1024;
export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

// ─── Formatting ───────────────────────────────────────────────────────
export const num = (v: any): number | null => (v === null || v === undefined || v === '' ? null : Number.isFinite(parseFloat(v)) ? parseFloat(v) : null);
export const fmtINR = (n: any) => {
  const v = num(n);
  return v === null ? '—' : '₹' + v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
};
export const fmtDate = (d?: string | null) =>
  d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
export const fmtDateTime = (d?: string | null) =>
  d ? new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
export const fmtPhone = (n?: string | null) => (n ? `+${String(n).replace(/^\+/, '')}` : '');
export const whoSent = (b: BillRef) => (b.source === 'WEB' ? `uploaded by ${b.senderName || 'web'}` : `from ${b.senderName || fmtPhone(b.senderWaNumber)}`);
export const fileKind = (mime?: string) => (!mime ? 'file' : mime === 'application/pdf' ? 'pdf' : mime === DOCX_MIME ? 'docx' : mime.startsWith('image/') ? 'image' : 'file');

const errMsg = (e: any, fallback: string) => e?.response?.data?.error || (e?.code === 'ECONNABORTED' ? 'Timed out — check your connection.' : e?.message === 'Network Error' ? 'No internet connection.' : fallback);
export { errMsg };

// ─── API ──────────────────────────────────────────────────────────────
export async function listBills(params: { status?: string; search?: string; page?: number; limit?: number }) {
  const { data } = await api.get('/purchase-bills', { params: { ...params, status: params.status || undefined, search: params.search || undefined } });
  return data as { bills: Bill[]; total: number; summary: BillSummary };
}
export async function getBill(id: string) { return (await api.get(`/purchase-bills/${id}`)).data as Bill; }
export async function updateBill(id: string, body: Record<string, any>) { return (await api.put(`/purchase-bills/${id}`, body)).data as Bill; }
export async function rereadBill(id: string) { return (await api.post(`/purchase-bills/${id}/reprocess`, null, { timeout: 90000 })).data as Bill; }
export async function deleteBill(id: string) { return (await api.delete(`/purchase-bills/${id}`)).data as { message: string }; }

export async function authHeaders(): Promise<Record<string, string>> {
  const token = await SecureStore.getItemAsync('auth_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}
export const fileUrl = (id: string) => `${BASE_URL}/purchase-bills/${id}/file`;

export interface PickedFile { uri: string; name: string; mimeType: string; size?: number | null; width?: number; isImage: boolean }

/** Photos are resized to ≤2000px JPEG: smaller upload, still sharp enough for the AI. */
async function prepare(f: PickedFile): Promise<PickedFile> {
  if (!f.isImage) return f;
  try {
    const ctx = ImageManipulator.manipulate(f.uri);
    if (!f.width || f.width > 2000) ctx.resize({ width: 2000, height: null });
    const out = await (await ctx.renderAsync()).saveAsync({ compress: 0.82, format: SaveFormat.JPEG });
    return { ...f, uri: out.uri, mimeType: 'image/jpeg', name: f.name.replace(/\.\w+$/, '') + '.jpg', size: null };
  } catch { return f; }
}

export type UploadResult =
  | { ok: true; file: PickedFile; bills: Bill[] }
  | { ok: false; file: PickedFile; duplicateOf?: BillRef[]; error?: string };

/** Upload one file; the server reads it with AI before replying (can take up to ~50s). */
export async function uploadBill(picked: PickedFile): Promise<UploadResult> {
  const f = await prepare(picked);
  if (!f.isImage && f.size && f.size > MAX_FILE_BYTES) return { ok: false, file: picked, error: 'File is larger than 4 MB' };
  const fd = new FormData();
  fd.append('file', { uri: f.uri, name: f.name, type: f.mimeType } as any);
  try {
    const { data } = await api.post('/purchase-bills', fd, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 120000, transformRequest: (d) => d });
    return { ok: true, file: picked, bills: [data, ...(data.extraBills || [])] };
  } catch (e: any) {
    if (e?.response?.status === 409) return { ok: false, file: picked, duplicateOf: e.response.data.duplicateOf || [] };
    return { ok: false, file: picked, error: errMsg(e, 'Upload failed') };
  }
}

/** Download the original into the cache and hand it to the phone's viewer / share sheet. */
export async function openOriginal(bill: Bill) {
  const ext = fileKind(bill.file?.mimeType) === 'pdf' ? 'pdf' : fileKind(bill.file?.mimeType) === 'docx' ? 'docx' : (bill.file?.mimeType.split('/')[1] || 'jpg');
  const name = (bill.file?.fileName || `${bill.refNumber}.${ext}`).replace(/[^\w.\- ]/g, '_');
  const dest = new File(Paths.cache, `${bill.refNumber}-${name}`);
  const file = await File.downloadFileAsync(fileUrl(bill.id), dest, { headers: await authHeaders(), idempotent: true });
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this device');
  await Sharing.shareAsync(file.uri, { mimeType: bill.file?.mimeType, dialogTitle: `Bill ${bill.refNumber}`, UTI: ext === 'pdf' ? 'com.adobe.pdf' : undefined });
}
