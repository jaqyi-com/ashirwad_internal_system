import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, TextInput, Image, Alert,
  ActivityIndicator, Modal, KeyboardAvoidingView, Platform, Dimensions,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { useTheme } from '../../../store/themeStore';
import { useAuth } from '../../../store/authStore';
import { StatusBadge, Notice } from '../../../components/BillBits';
import { Spacing, Radius } from '../../../constants/Colors';
import {
  Bill, BillRef, CATEGORIES, getBill, updateBill, rereadBill, deleteBill, openOriginal,
  fileUrl, authHeaders, fileKind, fmtINR, fmtDate, fmtDateTime, whoSent, num, errMsg,
} from '../../../services/billService';

const STR_FIELDS = ['vendorName', 'vendorGstin', 'vendorPhone', 'vendorAddress', 'buyerName', 'buyerGstin', 'invoiceNumber', 'category', 'paymentMode', 'notes'] as const;
const NUM_FIELDS = ['subtotal', 'cgst', 'sgst', 'igst', 'taxAmount', 'discount', 'otherCharges', 'roundOff', 'totalAmount'] as const;
type Item = { description: string; hsn: string; quantity: string; unit: string; rate: string; gstPercent: string; amount: string };
type Form = Record<string, any> & { items: Item[]; invoiceDate: string };

const s = (v: any) => (v === null || v === undefined ? '' : String(v));
/** ISO date → DD/MM/YYYY for typing; and back. */
const isoToDmy = (iso?: string | null) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');
function dmyToIso(v: string): string | null | undefined {
  if (!v.trim()) return null;
  const m = v.trim().match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2}|\d{4})$/);
  if (!m) return undefined;
  const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const d = new Date(Date.UTC(y, Number(m[2]) - 1, Number(m[1])));
  if (d.getUTCDate() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1) return undefined;
  return d.toISOString().slice(0, 10);
}

function toForm(b: Bill): Form {
  const f: any = {};
  STR_FIELDS.forEach((k) => { f[k] = s((b as any)[k]); });
  NUM_FIELDS.forEach((k) => { const n = num((b as any)[k]); f[k] = n === null ? '' : String(n); });
  f.invoiceDate = isoToDmy(b.invoiceDate ? String(b.invoiceDate).slice(0, 10) : '');
  f.items = (Array.isArray(b.items) ? b.items : []).map((it) => ({
    description: s(it.description), hsn: s(it.hsn), quantity: s(it.quantity), unit: s(it.unit),
    rate: s(it.rate), gstPercent: s(it.gstPercent), amount: s(it.amount),
  }));
  return f;
}

export default function BillScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors, isDark } = useTheme();
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const canDelete = user?.role === 'ADMIN' || user?.role === 'MANAGER';

  const [bill, setBill] = useState<Bill | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [headers, setHeaders] = useState<Record<string, string>>({});
  const [imgErr, setImgErr] = useState(false);
  const [viewer, setViewer] = useState(false);
  const leaving = useRef(false);

  const apply = (b: Bill) => { setBill(b); setForm(toForm(b)); };
  const load = useCallback(async () => {
    try { apply(await getBill(id)); setError(null); }
    catch (e) { setError(errMsg(e, 'Could not load this bill')); }
  }, [id]);

  useEffect(() => { load(); authHeaders().then(setHeaders); }, [load]);

  // AI still reading → poll
  useEffect(() => {
    if (bill?.status !== 'PROCESSING') return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [bill?.status, load]);

  const dirty = useMemo(() => !!bill && !!form && JSON.stringify(toForm(bill)) !== JSON.stringify(form), [bill, form]);

  // Ask before leaving with unsaved changes (back button, swipe, Android back)
  useEffect(() => {
    const unsub = navigation.addListener('beforeRemove' as any, (e: any) => {
      if (!dirty || leaving.current) return;
      e.preventDefault();
      Alert.alert('Discard changes?', 'You have unsaved changes to this bill.', [
        { text: 'Keep editing', style: 'cancel' },
        { text: 'Discard', style: 'destructive', onPress: () => navigation.dispatch(e.data.action) },
      ]);
    });
    return unsub;
  }, [navigation, dirty]);

  const set = (k: string, v: string) => setForm((f) => (f ? { ...f, [k]: v } : f));
  const setItem = (i: number, k: keyof Item, v: string) => setForm((f) => f && ({ ...f, items: f.items.map((it, j) => (j === i ? { ...it, [k]: v } : it)) }));
  const addItem = () => setForm((f) => f && ({ ...f, items: [...f.items, { description: '', hsn: '', quantity: '', unit: '', rate: '', gstPercent: '', amount: '' }] }));
  const removeItem = (i: number) => setForm((f) => f && ({ ...f, items: f.items.filter((_, j) => j !== i) }));

  const itemsSum = useMemo(() => (form?.items || []).reduce((a, it) => a + (num(it.amount) || 0), 0), [form?.items]);
  const computedTotal = useMemo(() => {
    if (!form || num(form.subtotal) === null) return null;
    return ['subtotal', 'taxAmount', 'otherCharges', 'roundOff'].reduce((a, k) => a + (num(form[k]) || 0), 0) - (num(form.discount) || 0);
  }, [form]);
  const mismatch = computedTotal !== null && num(form?.totalAmount) !== null && Math.abs(computedTotal - (num(form!.totalAmount) as number)) > 1.5;

  const save = async (nextStatus?: 'NEEDS_REVIEW' | 'VERIFIED') => {
    if (!form || !bill) return;
    const invoiceDate = dmyToIso(form.invoiceDate);
    if (invoiceDate === undefined) { Alert.alert('Check the bill date', 'Type it as DD/MM/YYYY, e.g. 28/11/2026.'); return; }
    for (const k of NUM_FIELDS) if (form[k] !== '' && num(form[k]) === null) { Alert.alert('Check the amounts', `"${form[k]}" is not a number.`); return; }
    const body: Record<string, any> = {};
    STR_FIELDS.forEach((k) => { body[k] = form[k]; });
    NUM_FIELDS.forEach((k) => { body[k] = form[k] === '' ? null : form[k]; });
    body.invoiceDate = invoiceDate;
    body.items = form.items.filter((it) => Object.values(it).some((v) => String(v).trim() !== ''));
    if (nextStatus) body.status = nextStatus;
    setBusy(nextStatus || 'save');
    try {
      const wasDup = bill.status === 'DUPLICATE';
      const b = await updateBill(bill.id, body);
      apply(b);
      if (nextStatus === 'VERIFIED') Alert.alert('Verified', `${b.refNumber} is marked as verified.`);
      else if (nextStatus === 'NEEDS_REVIEW' && wasDup) Alert.alert('Kept as a separate bill', `${b.refNumber} is no longer marked as a duplicate.`);
    } catch (e) {
      Alert.alert('Could not save', errMsg(e, 'Please try again.'));
    } finally { setBusy(null); }
  };

  const reread = () => {
    if (!bill) return;
    Alert.alert('Re-read with AI?', 'The AI reads the original again and replaces the details shown here. Your edits will be lost.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Re-read', onPress: async () => {
        setBusy('reread');
        try { apply(await rereadBill(bill.id)); } catch (e) { Alert.alert('Could not re-read', errMsg(e, 'Please try again.')); }
        finally { setBusy(null); }
      } },
    ]);
  };

  const remove = () => {
    if (!bill) return;
    Alert.alert(`Delete ${bill.refNumber}?`, 'The bill and its original file will be removed permanently.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => {
        setBusy('delete');
        try {
          const r = await deleteBill(bill.id);
          leaving.current = true;
          router.back();
          if (r.message !== 'Bill deleted.') setTimeout(() => Alert.alert('Deleted', r.message), 400);
        } catch (e) { Alert.alert('Could not delete', errMsg(e, 'Please try again.')); setBusy(null); }
      } },
    ]);
  };

  const share = async () => {
    if (!bill) return;
    setBusy('open');
    try { await openOriginal(bill); } catch (e: any) { Alert.alert('Could not open the file', e?.message || 'Please try again.'); }
    finally { setBusy(null); }
  };

  const openOther = (other: BillRef) => router.push({ pathname: '/more/bill/[id]', params: { id: other.id } });

  // ─── Render ────────────────────────────────────────────────────────
  if (!bill || !form) {
    return (
      <SafeAreaView style={[st.root, { backgroundColor: colors.bgPrimary }]} edges={['top']}>
        <TopBar colors={colors} title="Purchase bill" />
        <View style={st.center}>
          {error ? (
            <>
              <Feather name="alert-circle" size={30} color={colors.red} />
              <Text style={[st.centerText, { color: colors.textSecondary }]}>{error}</Text>
              <TouchableOpacity onPress={load} style={[st.btn, { backgroundColor: colors.bgCard, borderColor: colors.border }]}><Text style={{ color: colors.textPrimary, fontWeight: '700' }}>Try again</Text></TouchableOpacity>
            </>
          ) : <ActivityIndicator color={colors.accent} size="large" />}
        </View>
      </SafeAreaView>
    );
  }

  const kind = fileKind(bill.file?.mimeType);
  const isDup = bill.status === 'DUPLICATE';
  const verified = bill.status === 'VERIFIED';
  const processing = bill.status === 'PROCESSING';
  const imgW = Dimensions.get('window').width - Spacing.lg * 2 - 2;

  const Ref = ({ b }: { b: BillRef }) => (
    <Text onPress={() => openOther(b)} style={[st.link, { color: colors.accentLight }]}>
      {b.refNumber}{b.vendorName ? ` · ${b.vendorName}` : ''}{b.totalAmount !== null && b.totalAmount !== undefined ? ` · ${fmtINR(b.totalAmount)}` : ''} ↗
    </Text>
  );

  return (
    <SafeAreaView style={[st.root, { backgroundColor: colors.bgPrimary }]} edges={['top']}>
      <TopBar colors={colors} title={bill.vendorName || (processing ? 'Reading bill…' : 'Purchase bill')}>
        <StatusBadge status={bill.status} />
      </TopBar>

      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={0}>
        <ScrollView contentContainerStyle={st.body} keyboardShouldPersistTaps="handled">
          <Text style={[st.sub, { color: colors.textMuted }]}>
            <Text style={st.mono}>{bill.refNumber}</Text>  ·  {bill.source === 'WHATSAPP' ? `WhatsApp ${whoSent(bill)}` : `Uploaded by ${bill.senderName || 'web'}`}  ·  {fmtDateTime(bill.createdAt)}
          </Text>

          {/* Original file */}
          <View style={[st.viewer, { backgroundColor: colors.bgSecondary, borderColor: colors.border }]}>
            <View style={[st.viewerBar, { backgroundColor: colors.bgCard, borderBottomColor: colors.border }]}>
              <Text style={[st.viewerLabel, { color: colors.textSecondary }]}>
                Original {kind === 'pdf' ? 'PDF' : kind === 'docx' ? 'Word file' : kind === 'image' ? 'image' : 'file'}{bill.file?.size ? ` · ${Math.round(bill.file.size / 1024)} KB` : ''}
              </Text>
              <TouchableOpacity onPress={share} disabled={!!busy || !bill.file} hitSlop={8} style={st.viewerBtn}>
                {busy === 'open' ? <ActivityIndicator size="small" color={colors.accentLight} /> : <Feather name={Platform.OS === 'ios' ? 'share' : 'external-link'} size={17} color={colors.accentLight} />}
              </TouchableOpacity>
            </View>
            {kind === 'image' && headers.Authorization && !imgErr ? (
              <TouchableOpacity activeOpacity={0.9} onPress={() => setViewer(true)}>
                <Image source={{ uri: fileUrl(bill.id), headers }} style={{ width: imgW, height: imgW * 1.15, backgroundColor: '#fff' }} resizeMode="contain" onError={() => setImgErr(true)} />
                <View style={st.zoomHint}><Feather name="maximize-2" size={12} color="#fff" /><Text style={st.zoomHintText}>Tap to enlarge</Text></View>
              </TouchableOpacity>
            ) : (
              <View style={st.docCard}>
                <Feather name={imgErr ? 'image' : 'file-text'} size={34} color={colors.accentLight} />
                <Text style={[st.docName, { color: colors.textPrimary }]} numberOfLines={2}>{bill.file?.fileName || (kind === 'image' ? 'Bill photo' : 'Bill document')}</Text>
                <Text style={[st.docHint, { color: colors.textMuted }]}>{imgErr ? 'The photo could not be shown here.' : 'Open it in a viewer app to compare with the details below.'}</Text>
                <TouchableOpacity onPress={share} disabled={!!busy} style={[st.btn, { backgroundColor: colors.bgCard, borderColor: colors.border, marginTop: 12 }]}>
                  <Feather name="external-link" size={14} color={colors.textPrimary} />
                  <Text style={{ color: colors.textPrimary, fontWeight: '700' }}>Open original</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>

          {/* Notices — same wording as the web app */}
          {processing && <Notice tone="accent" icon="loader">The AI is reading this bill. Details will appear here in a few seconds.</Notice>}
          {!!bill.errorMessage && <Notice tone="red" icon="alert-triangle">{`${bill.errorMessage}${bill.status === 'FAILED' ? ' Type the details in yourself, or try Re-read with AI.' : ''}`}</Notice>}
          {bill.status === 'NEEDS_REVIEW' && !bill.errorMessage && (
            <Notice tone="yellow" icon="alert-triangle">{`Read by AI${bill.confidence !== null && bill.confidence !== undefined ? ` (${Math.round(bill.confidence * 100)}% confident)` : ''}. Compare with the original, correct anything wrong, then mark it verified.`}</Notice>
          )}
          {verified && <Notice tone="green" icon="check-circle">{`Verified ${bill.verifiedAt ? fmtDateTime(bill.verifiedAt) : ''}`}</Notice>}
          {isDup && bill.duplicateOf && (
            <Notice tone="orange" icon="copy">
              <Text style={[st.noticeText, { color: colors.textPrimary }]}>
                <Text style={{ fontWeight: '800' }}>Duplicate — not counted in totals. </Text>
                Same bill as <Ref b={bill.duplicateOf} />, received {fmtDateTime(bill.duplicateOf.createdAt)} {whoSent(bill.duplicateOf)}.
              </Text>
              <Text style={[st.noticeSub, { color: colors.textSecondary }]}>If this is actually a different bill, tap Not a duplicate. Otherwise you can delete it.</Text>
            </Notice>
          )}
          {!isDup && !!bill.duplicates?.length && (
            <Notice tone="accent" icon="copy">
              <Text style={[st.noticeText, { color: colors.textPrimary }]}>
                Sent again {bill.duplicates.length} time{bill.duplicates.length === 1 ? '' : 's'}: {bill.duplicates.map((d, i) => (
                  <Text key={d.id}>{i > 0 ? ', ' : ''}<Ref b={d} /> <Text style={{ color: colors.textMuted }}>({fmtDate(d.createdAt)}, {whoSent(d)})</Text></Text>
                ))}. Copies are kept but not counted.
              </Text>
            </Notice>
          )}
          {!isDup && !!bill.possibleMatches?.length && (
            <Notice tone="yellow" icon="alert-triangle">
              <Text style={[st.noticeText, { color: colors.textPrimary }]}>
                Same bill number as {bill.possibleMatches.map((d, i) => <Text key={d.id}>{i > 0 ? ', ' : ''}<Ref b={d} /></Text>)}
                {bill.notDuplicate ? ' — marked as not a duplicate.' : ". Check this isn't the same bill."}
              </Text>
            </Notice>
          )}

          {/* Vendor */}
          <Section title="Vendor" colors={colors}>
            <FormField form={form} set={set} colors={colors} label="Vendor name" k="vendorName" />
            <View style={st.row}>
              <FormField form={form} set={set} colors={colors} label="GSTIN" k="vendorGstin" mono upper placeholder="15-character GSTIN" half />
              <FormField form={form} set={set} colors={colors} label="Phone" k="vendorPhone" half />
            </View>
            <FormField form={form} set={set} colors={colors} label="Address" k="vendorAddress" multiline />
          </Section>

          {/* Bill */}
          <Section title="Bill" colors={colors}>
            <View style={st.row}>
              <FormField form={form} set={set} colors={colors} label="Bill / invoice no." k="invoiceNumber" mono half />
              <FormField form={form} set={set} colors={colors} label="Bill date" k="invoiceDate" placeholder="DD/MM/YYYY" half />
            </View>
            <FormField form={form} set={set} colors={colors} label="Category" k="category" placeholder="e.g. Hardware, Fuel" />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingBottom: 10 }} keyboardShouldPersistTaps="handled">
              {CATEGORIES.map((c) => {
                const on = form.category === c;
                return (
                  <TouchableOpacity key={c} onPress={() => set('category', on ? '' : c)} style={[st.chip, { borderColor: on ? colors.accent : colors.border, backgroundColor: on ? colors.accentGlow : colors.bgCard }]}>
                    <Text style={{ fontSize: 12.5, fontWeight: on ? '700' : '500', color: on ? colors.accentLight : colors.textSecondary }}>{c}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
            <FormField form={form} set={set} colors={colors} label="Payment mode" k="paymentMode" placeholder="Cash, UPI, Credit…" />
            <View style={st.row}>
              <FormField form={form} set={set} colors={colors} label="Billed to" k="buyerName" half />
              <FormField form={form} set={set} colors={colors} label="Buyer GSTIN" k="buyerGstin" mono upper half />
            </View>
          </Section>

          {/* Items */}
          <Section title={`Items · ${form.items.length}`} right={form.items.length ? `Sum ${fmtINR(itemsSum)}` : undefined} colors={colors}>
            {form.items.map((it, i) => (
              <View key={i} style={[st.item, { backgroundColor: colors.bgCard, borderColor: colors.border }]}>
                <View style={st.itemTop}>
                  <TextInput value={it.description} onChangeText={(v) => setItem(i, 'description', v)} placeholder="Item description" placeholderTextColor={colors.textMuted}
                    style={[st.itemDesc, { color: colors.textPrimary }]} multiline />
                  <TouchableOpacity onPress={() => removeItem(i)} hitSlop={10}><Feather name="trash-2" size={16} color={colors.textMuted} /></TouchableOpacity>
                </View>
                <View style={st.itemGrid}>
                  {([['hsn', 'HSN'], ['quantity', 'Qty'], ['rate', 'Rate'], ['gstPercent', 'GST %'], ['amount', 'Amount']] as [keyof Item, string][]).map(([k, l]) => (
                    <View key={k} style={k === 'amount' ? st.itemAmount : st.itemCell}>
                      <Text style={[st.itemLabel, { color: colors.textMuted }]}>{l}</Text>
                      <TextInput value={it[k]} onChangeText={(v) => setItem(i, k, v)} keyboardType={k === 'hsn' ? 'default' : 'decimal-pad'} placeholder="—" placeholderTextColor={colors.textMuted}
                        style={[st.itemInput, { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.bgSecondary }, k === 'amount' && { fontWeight: '700' }, k === 'hsn' && st.mono]} />
                    </View>
                  ))}
                </View>
              </View>
            ))}
            <TouchableOpacity onPress={addItem} style={[st.addLine, { borderColor: colors.borderLight }]}>
              <Feather name="plus" size={15} color={colors.accentLight} />
              <Text style={{ color: colors.accentLight, fontWeight: '700' }}>Add item</Text>
            </TouchableOpacity>
          </Section>

          {/* Amounts */}
          <Section title="Amounts" colors={colors}>
            <View style={st.row}><FormField form={form} set={set} colors={colors} label="Taxable value" k="subtotal" money half /><FormField form={form} set={set} colors={colors} label="Total GST" k="taxAmount" money half /></View>
            <View style={st.row}><FormField form={form} set={set} colors={colors} label="CGST" k="cgst" money half /><FormField form={form} set={set} colors={colors} label="SGST" k="sgst" money half /></View>
            <View style={st.row}><FormField form={form} set={set} colors={colors} label="IGST" k="igst" money half /><FormField form={form} set={set} colors={colors} label="Discount" k="discount" money half /></View>
            <View style={st.row}><FormField form={form} set={set} colors={colors} label="Other charges" k="otherCharges" money half /><FormField form={form} set={set} colors={colors} label="Round off" k="roundOff" money half /></View>
            <FormField form={form} set={set} colors={colors} label="Grand total" k="totalAmount" money strong />
            {mismatch && (
              <View style={st.mismatch}>
                <Feather name="alert-triangle" size={13} color={colors.yellow} />
                <Text style={[st.mismatchText, { color: colors.yellow }]}>Taxable value + GST + charges − discount = {fmtINR(computedTotal)}, which doesn't match the grand total. Check the figures.</Text>
              </View>
            )}
          </Section>

          <Section title="Notes" colors={colors}>
            <FormField form={form} set={set} colors={colors} label="" k="notes" multiline placeholder="Which business / project this was for, etc." />
          </Section>
        </ScrollView>

        {/* Action bar */}
        <View style={[st.footer, { backgroundColor: colors.bgCard, borderTopColor: colors.border, paddingBottom: 10 + insets.bottom }]}>
          {canDelete && (
            <TouchableOpacity onPress={remove} disabled={!!busy} style={[st.iconBtn, { borderColor: colors.border }]} hitSlop={4}>
              {busy === 'delete' ? <ActivityIndicator size="small" color={colors.red} /> : <Feather name="trash-2" size={18} color={colors.red} />}
            </TouchableOpacity>
          )}
          {!verified && !isDup && (
            <TouchableOpacity onPress={reread} disabled={!!busy || processing} style={[st.iconBtn, { borderColor: colors.border, opacity: processing ? 0.5 : 1 }]} hitSlop={4}>
              {busy === 'reread' ? <ActivityIndicator size="small" color={colors.textPrimary} /> : <Feather name="refresh-cw" size={17} color={colors.textPrimary} />}
            </TouchableOpacity>
          )}
          <View style={{ flex: 1 }} />
          <TouchableOpacity onPress={() => save()} disabled={!!busy || !dirty} style={[st.btn, { backgroundColor: colors.bgCard, borderColor: colors.border, opacity: dirty ? 1 : 0.5 }]}>
            {busy === 'save' ? <ActivityIndicator size="small" color={colors.textPrimary} /> : <Text style={{ color: colors.textPrimary, fontWeight: '700' }}>Save</Text>}
          </TouchableOpacity>
          {isDup ? (
            <PrimaryBtn label="Not a duplicate" icon="check" busy={busy === 'NEEDS_REVIEW'} disabled={!!busy} onPress={() => save('NEEDS_REVIEW')} color={colors.accent} />
          ) : verified ? (
            <TouchableOpacity onPress={() => save('NEEDS_REVIEW')} disabled={!!busy} style={[st.btn, { backgroundColor: colors.bgCard, borderColor: colors.border }]}>
              {busy === 'NEEDS_REVIEW' ? <ActivityIndicator size="small" color={colors.textPrimary} /> : <><Feather name="rotate-ccw" size={14} color={colors.textPrimary} /><Text style={{ color: colors.textPrimary, fontWeight: '700' }}>Reopen</Text></>}
            </TouchableOpacity>
          ) : (
            <PrimaryBtn label="Mark verified" icon="check-circle" busy={busy === 'VERIFIED'} disabled={!!busy || processing} onPress={() => save('VERIFIED')} color={colors.accent} />
          )}
        </View>
      </KeyboardAvoidingView>

      {/* Full-screen photo */}
      <Modal visible={viewer} animationType="fade" onRequestClose={() => setViewer(false)} statusBarTranslucent>
        <View style={st.fullRoot}>
          <ScrollView maximumZoomScale={5} minimumZoomScale={1} centerContent contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }} showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}>
            <Image source={{ uri: fileUrl(bill.id), headers }} style={{ width: Dimensions.get('window').width, height: Dimensions.get('window').height * 0.85 }} resizeMode="contain" />
          </ScrollView>
          <TouchableOpacity onPress={() => setViewer(false)} style={[st.fullClose, { top: insets.top + 10 }]} hitSlop={10}>
            <Feather name="x" size={22} color="#fff" />
          </TouchableOpacity>
          <TouchableOpacity onPress={share} style={[st.fullShare, { bottom: insets.bottom + 20 }]}>
            <Feather name="external-link" size={15} color="#fff" />
            <Text style={{ color: '#fff', fontWeight: '700' }}>{Platform.OS === 'ios' ? 'Share / zoom' : 'Open in gallery app'}</Text>
          </TouchableOpacity>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function FormField({ form, set, colors, label, k, mono, money, upper, multiline, placeholder, half, strong }: any) {
  return (
    <View style={[st.field, half && st.half]}>
      {!!label && <Text style={[st.label, { color: colors.textSecondary }]}>{label}</Text>}
      <TextInput
        value={form[k]}
        onChangeText={(v) => set(k, upper ? v.toUpperCase() : v)}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        keyboardType={money ? 'decimal-pad' : 'default'}
        autoCapitalize={upper ? 'characters' : 'sentences'}
        multiline={multiline}
        style={[st.input, { color: colors.textPrimary, backgroundColor: colors.bgCard, borderColor: colors.border },
          mono && st.mono, money && { textAlign: 'right' }, strong && { fontWeight: '800' }, multiline && { minHeight: 64, textAlignVertical: 'top', paddingTop: 10 }]}
      />
    </View>
  );
}

function TopBar({ colors, title, children }: { colors: any; title: string; children?: React.ReactNode }) {
  return (
    <View style={[st.header, { borderBottomColor: colors.border }]}>
      <TouchableOpacity onPress={() => router.back()} style={{ padding: 4 }} hitSlop={10}>
        <Feather name="arrow-left" size={20} color={colors.textPrimary} />
      </TouchableOpacity>
      <Text style={[st.title, { color: colors.textPrimary }]} numberOfLines={1}>{title}</Text>
      {children}
    </View>
  );
}

function Section({ title, right, colors, children }: { title: string; right?: string; colors: any; children: React.ReactNode }) {
  return (
    <View style={[st.section, { borderTopColor: colors.border }]}>
      {(title || right) ? (
        <View style={st.sectionHead}>
          {!!title && <Text style={[st.sectionTitle, { color: colors.textPrimary }]}>{title}</Text>}
          {!!right && <Text style={[st.sectionRight, { color: colors.textMuted }]}>{right}</Text>}
        </View>
      ) : null}
      {children}
    </View>
  );
}

function PrimaryBtn({ label, icon, busy, disabled, onPress, color }: any) {
  return (
    <TouchableOpacity onPress={onPress} disabled={disabled} style={[st.btn, { backgroundColor: color, borderColor: color, opacity: disabled && !busy ? 0.55 : 1 }]} activeOpacity={0.85}>
      {busy ? <ActivityIndicator size="small" color="#fff" /> : <><Feather name={icon} size={15} color="#fff" /><Text style={{ color: '#fff', fontWeight: '800' }}>{label}</Text></>}
    </TouchableOpacity>
  );
}

const st = StyleSheet.create({
  root: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  centerText: { fontSize: 14, textAlign: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: Spacing.lg, paddingVertical: Spacing.md, borderBottomWidth: 1 },
  title: { flex: 1, fontSize: 18, fontWeight: '800' },
  body: { padding: Spacing.lg, paddingBottom: 30 },
  sub: { fontSize: 12, marginBottom: 12 },
  mono: { fontFamily: 'monospace', fontSize: 13 },
  link: { fontWeight: '700', textDecorationLine: 'underline' },

  viewer: { borderWidth: 1, borderRadius: Radius.lg, overflow: 'hidden', marginBottom: 14 },
  viewerBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 12, paddingRight: 6, height: 40, borderBottomWidth: 1 },
  viewerLabel: { fontSize: 12.5, fontWeight: '600' },
  viewerBtn: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  zoomHint: { position: 'absolute', right: 10, bottom: 10, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: 9, paddingVertical: 5, borderRadius: 999 },
  zoomHintText: { color: '#fff', fontSize: 11, fontWeight: '600' },
  docCard: { alignItems: 'center', paddingVertical: 28, paddingHorizontal: 20 },
  docName: { fontSize: 14, fontWeight: '700', marginTop: 10, textAlign: 'center' },
  docHint: { fontSize: 12.5, marginTop: 4, textAlign: 'center' },

  noticeText: { fontSize: 13, lineHeight: 19 },
  noticeSub: { fontSize: 12, marginTop: 4, lineHeight: 17 },

  section: { borderTopWidth: 1, paddingTop: 14, marginTop: 6, marginBottom: 6 },
  sectionHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 10 },
  sectionTitle: { fontSize: 15, fontWeight: '800' },
  sectionRight: { fontSize: 12.5 },
  row: { flexDirection: 'row', gap: 10 },
  field: { marginBottom: 10 },
  half: { flex: 1 },
  label: { fontSize: 12, fontWeight: '600', marginBottom: 5 },
  input: { borderWidth: 1, borderRadius: Radius.md, paddingHorizontal: 12, minHeight: 44, fontSize: 15 },
  chip: { height: 30, paddingHorizontal: 12, borderRadius: 999, borderWidth: 1, justifyContent: 'center' },

  item: { borderWidth: 1, borderRadius: Radius.md, padding: 10, marginBottom: 8 },
  itemTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  itemDesc: { flex: 1, fontSize: 14.5, fontWeight: '600', paddingVertical: 2, minHeight: 24 },
  itemGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  itemCell: { width: '23%', flexGrow: 1 },
  itemAmount: { width: '100%' },
  itemLabel: { fontSize: 10.5, fontWeight: '600', marginBottom: 3 },
  itemInput: { borderWidth: 1, borderRadius: 8, height: 36, paddingHorizontal: 8, fontSize: 13.5, textAlign: 'right' },
  addLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, height: 42, borderWidth: 1, borderStyle: 'dashed', borderRadius: Radius.md },

  mismatch: { flexDirection: 'row', gap: 6, alignItems: 'flex-start', marginTop: 2 },
  mismatchText: { flex: 1, fontSize: 12, lineHeight: 17 },

  footer: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: Spacing.lg, paddingTop: 10, borderTopWidth: 1 },
  iconBtn: { width: 42, height: 42, borderRadius: Radius.md, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, height: 42, paddingHorizontal: 14, borderRadius: Radius.md, borderWidth: 1 },

  fullRoot: { flex: 1, backgroundColor: '#000' },
  fullClose: { position: 'absolute', right: 16, width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.15)', alignItems: 'center', justifyContent: 'center' },
  fullShare: { position: 'absolute', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: 'rgba(255,255,255,0.15)', paddingHorizontal: 16, height: 42, borderRadius: 21 },
});
