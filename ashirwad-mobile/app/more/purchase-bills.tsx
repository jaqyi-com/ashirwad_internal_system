import { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, FlatList, RefreshControl, ActivityIndicator,
  TouchableOpacity, ScrollView, Alert, Modal, Pressable,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import SearchBar from '../../components/SearchBar';
import { StatusBadge, useTone } from '../../components/BillBits';
import { useTheme } from '../../store/themeStore';
import { Spacing, Radius } from '../../constants/Colors';
import {
  Bill, BillSummary, PickedFile, UploadResult, STATUS, DOCX_MIME,
  listBills, uploadBill, fmtINR, fmtDate, fmtPhone, fileKind, errMsg,
} from '../../services/billService';

const TABS = ['', 'NEEDS_REVIEW', 'VERIFIED', 'FAILED', 'DUPLICATE'] as const;
const PAGE = 30;

export default function PurchaseBillsScreen() {
  const { colors } = useTheme();
  const tone = useTone();
  const insets = useSafeAreaInsets();

  const [bills, setBills] = useState<Bill[]>([]);
  const [summary, setSummary] = useState<BillSummary | null>(null);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<string>('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const reqId = useRef(0);

  const load = useCallback(async (p = 1, mode: 'initial' | 'refresh' | 'more' | 'silent' = 'initial') => {
    const id = ++reqId.current;
    if (mode === 'initial') setLoading(true);
    if (mode === 'refresh') setRefreshing(true);
    if (mode === 'more') setLoadingMore(true);
    try {
      const data = await listBills({ status, search: search.trim(), page: p, limit: PAGE });
      if (id !== reqId.current) return;
      setBills((prev) => (p === 1 ? data.bills : [...prev, ...data.bills]));
      setTotal(data.total);
      setSummary(data.summary);
      setPage(p);
      setError(null);
    } catch (e) {
      if (id === reqId.current && mode !== 'silent') setError(errMsg(e, 'Could not load bills'));
    } finally {
      if (id === reqId.current) { setLoading(false); setRefreshing(false); setLoadingMore(false); }
    }
  }, [status, search]);

  // Debounced reload on filter/search change
  useEffect(() => {
    const t = setTimeout(() => load(1), search ? 350 : 0);
    return () => clearTimeout(t);
  }, [load]);

  // Refresh when coming back from a bill (it may have been edited / deleted)
  const first = useRef(true);
  useFocusEffect(useCallback(() => {
    if (first.current) { first.current = false; return; }
    load(1, 'silent');
  }, [load]));

  // Keep refreshing while any bill is still being read by the AI
  const anyProcessing = bills.some((b) => b.status === 'PROCESSING');
  useEffect(() => {
    if (!anyProcessing) return;
    const t = setInterval(() => load(1, 'silent'), 5000);
    return () => clearInterval(t);
  }, [anyProcessing, load]);

  // ─── Upload ────────────────────────────────────────────────────────
  const runUploads = async (files: PickedFile[]) => {
    if (!files.length) return;
    setProgress({ done: 0, total: files.length });
    const results: UploadResult[] = [];
    let i = 0;
    const worker = async () => {
      while (i < files.length) {
        const f = files[i++];
        results.push(await uploadBill(f));
        setProgress((p) => (p ? { ...p, done: p.done + 1 } : p));
      }
    };
    await Promise.all([worker(), worker()]);
    setProgress(null);
    await load(1, 'silent');
    report(results);
  };

  const report = (results: UploadResult[]) => {
    const bills = results.flatMap((r) => (r.ok ? r.bills : []));
    const dupBills = bills.filter((b) => b.status === 'DUPLICATE');
    const unreadable = bills.filter((b) => b.status === 'FAILED');
    const sameFile = results.filter((r) => !r.ok && r.duplicateOf) as Extract<UploadResult, { ok: false }>[];
    const failed = results.filter((r) => !r.ok && !r.duplicateOf) as Extract<UploadResult, { ok: false }>[];
    const split = results.filter((r) => r.ok && r.bills.length > 1);

    if (bills.length === 1 && results.length === 1 && !dupBills.length && !unreadable.length) {
      router.push({ pathname: '/more/bill/[id]', params: { id: bills[0].id } });
      return;
    }
    const lines: string[] = [];
    const fresh = bills.length - dupBills.length;
    if (fresh) lines.push(`✅ ${fresh} new bill${fresh === 1 ? '' : 's'} captured`);
    if (split.length) lines.push(`📄 ${split.length} file${split.length === 1 ? '' : 's'} had several bills — split into separate bills`);
    if (dupBills.length) lines.push(`⚠️ ${dupBills.length} duplicate${dupBills.length === 1 ? '' : 's'} of earlier bills — not counted`);
    sameFile.forEach((r) => lines.push(`⚠️ ${r.file.name}: already uploaded as ${(r.duplicateOf || []).map((b) => b.refNumber).join(', ')} — not saved again`));
    if (unreadable.length) lines.push(`❌ ${unreadable.length} couldn't be read — open to fill in by hand`);
    failed.forEach((r) => lines.push(`❌ ${r.file.name}: ${r.error}`));
    Alert.alert(fresh ? 'Bills uploaded' : 'Nothing new saved', lines.join('\n\n'));
  };

  const takePhoto = async () => {
    setSheet(false);
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) { Alert.alert('Camera access needed', 'Allow camera access in Settings to photograph bills.'); return; }
    const r = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.9 });
    if (r.canceled || !r.assets?.length) return;
    const a = r.assets[0];
    runUploads([{ uri: a.uri, name: a.fileName || `bill-${Date.now()}.jpg`, mimeType: a.mimeType || 'image/jpeg', width: a.width, isImage: true }]);
  };

  const pickPhotos = async () => {
    setSheet(false);
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) { Alert.alert('Photo access needed', 'Allow photo access in Settings to upload bills.'); return; }
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: 20, quality: 0.9 });
    if (r.canceled || !r.assets?.length) return;
    runUploads(r.assets.map((a, i) => ({ uri: a.uri, name: a.fileName || `bill-${Date.now()}-${i}.jpg`, mimeType: a.mimeType || 'image/jpeg', width: a.width, isImage: true })));
  };

  const pickFiles = async () => {
    setSheet(false);
    const r = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', DOCX_MIME, 'image/*'], multiple: true, copyToCacheDirectory: true });
    if (r.canceled || !r.assets?.length) return;
    const files: PickedFile[] = r.assets.map((a) => {
      const lower = a.name.toLowerCase();
      const mime = a.mimeType && a.mimeType !== 'application/octet-stream' ? a.mimeType
        : lower.endsWith('.pdf') ? 'application/pdf' : lower.endsWith('.docx') ? DOCX_MIME : lower.match(/\.(jpe?g)$/) ? 'image/jpeg' : lower.endsWith('.png') ? 'image/png' : a.mimeType || 'application/octet-stream';
      return { uri: a.uri, name: a.name, mimeType: mime, size: a.size, isImage: mime.startsWith('image/') };
    });
    const bad = files.filter((f) => !(f.isImage || f.mimeType === 'application/pdf' || f.mimeType === DOCX_MIME));
    if (bad.length) Alert.alert('Some files skipped', `${bad.map((f) => f.name).join(', ')} — only photos, PDF and Word (.docx) files can be read.`);
    runUploads(files.filter((f) => !bad.includes(f)));
  };

  // ─── UI ────────────────────────────────────────────────────────────
  const counts = summary?.counts || {};
  const allCount = Object.values(counts).reduce((a, n) => a + (n || 0), 0);
  const counted = allCount - (counts.FAILED || 0) - (counts.DUPLICATE || 0);

  const Stat = ({ label, value, sub, color }: { label: string; value: string; sub: string; color?: string }) => (
    <View style={[st.stat, { backgroundColor: colors.bgCard, borderColor: colors.border }]}>
      <Text style={[st.statLabel, { color: colors.textSecondary }]}>{label}</Text>
      <Text style={[st.statValue, { color: color || colors.textPrimary }]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      <Text style={[st.statSub, { color: colors.textMuted }]} numberOfLines={2}>{sub}</Text>
    </View>
  );

  const header = (
    <View>
      <View style={st.stats}>
        <Stat label="This month" value={fmtINR(summary?.monthSpend ?? 0)} sub={`${summary?.monthCount ?? 0} bills`} />
        <Stat label="Total captured" value={fmtINR(summary?.totalSpend ?? 0)} sub={`${counted} bills${counts.DUPLICATE ? ` · ${counts.DUPLICATE} duplicate${counts.DUPLICATE === 1 ? '' : 's'} not counted` : ''}`} />
        <Stat label="Needs review" value={String(counts.NEEDS_REVIEW || 0)} sub="Check the AI's reading" color={counts.NEEDS_REVIEW ? colors.yellow : undefined} />
        <Stat label="Unreadable" value={String(counts.FAILED || 0)} sub="Fill in by hand or re-read" color={counts.FAILED ? colors.red : undefined} />
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.tabs}>
        {TABS.map((t) => {
          const active = status === t;
          const n = t ? counts[t as keyof typeof counts] || 0 : allCount;
          return (
            <TouchableOpacity key={t || 'all'} onPress={() => setStatus(t)} activeOpacity={0.8}
              style={[st.tab, { backgroundColor: active ? colors.accent : colors.bgCard, borderColor: active ? colors.accent : colors.border }]}>
              <Text style={[st.tabText, { color: active ? '#fff' : colors.textSecondary }]}>{t ? STATUS[t].label : 'All'}</Text>
              <View style={[st.tabCount, { backgroundColor: active ? 'rgba(255,255,255,0.22)' : colors.bgSecondary }]}>
                <Text style={[st.tabCountText, { color: active ? '#fff' : colors.textMuted }]}>{n}</Text>
              </View>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      <SearchBar value={search} onChangeText={setSearch} placeholder="Vendor, GSTIN, bill no., sender…" />

      {progress && (
        <View style={[st.progress, { backgroundColor: colors.accentGlow, borderColor: colors.accent + '55' }]}>
          <ActivityIndicator color={colors.accentLight} />
          <Text style={[st.progressText, { color: colors.textPrimary }]}>
            Reading {progress.total === 1 ? 'your bill' : `bills… ${progress.done} of ${progress.total} done`}
          </Text>
        </View>
      )}
      {error && (
        <TouchableOpacity onPress={() => load(1)} style={[st.progress, { backgroundColor: colors.redGlow, borderColor: colors.red + '55' }]}>
          <Feather name="wifi-off" size={16} color={colors.red} />
          <Text style={[st.progressText, { color: colors.textPrimary }]}>{error} · Tap to retry</Text>
        </TouchableOpacity>
      )}
    </View>
  );

  const renderItem = ({ item: b }: { item: Bill }) => {
    const isDup = b.status === 'DUPLICATE';
    const kind = fileKind(b.file?.mimeType);
    const ic = b.status === 'FAILED' ? tone('red') : isDup ? tone('orange') : tone('accent');
    return (
      <TouchableOpacity
        activeOpacity={0.75}
        onPress={() => router.push({ pathname: '/more/bill/[id]', params: { id: b.id } })}
        style={[st.card, { backgroundColor: colors.bgCard, borderColor: colors.border, opacity: isDup ? 0.78 : 1 }]}
      >
        <View style={[st.icon, { backgroundColor: ic.bg }]}>
          {b.status === 'PROCESSING' ? <ActivityIndicator size="small" color={ic.fg} />
            : <Feather name={isDup ? 'copy' : kind === 'image' ? 'image' : 'file-text'} size={18} color={ic.fg} />}
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={st.rowTop}>
            <Text style={[st.vendor, { color: b.vendorName ? colors.textPrimary : colors.textMuted }]} numberOfLines={1}>
              {b.vendorName || (b.status === 'PROCESSING' ? 'Reading bill…' : 'Unknown vendor')}
            </Text>
            <Text style={[st.amount, { color: isDup ? colors.textMuted : colors.textPrimary, textDecorationLine: isDup ? 'line-through' : 'none' }]}>
              {b.totalAmount !== null && b.totalAmount !== undefined ? fmtINR(b.totalAmount) : '—'}
            </Text>
          </View>
          <Text style={[st.meta, { color: colors.textMuted }]} numberOfLines={1}>
            <Text style={st.mono}>{b.refNumber}</Text>{b.invoiceNumber ? `  ·  #${b.invoiceNumber}` : ''}
          </Text>
          {b.duplicateOf && (
            <Text style={[st.dupOf, { color: colors.orange }]} numberOfLines={1}>Duplicate of {b.duplicateOf.refNumber}</Text>
          )}
          <View style={st.rowBottom}>
            <View style={st.from}>
              <Feather name={b.source === 'WHATSAPP' ? 'message-circle' : 'globe'} size={12} color={colors.textMuted} />
              <Text style={[st.fromText, { color: colors.textSecondary }]} numberOfLines={1}>
                {b.senderName || fmtPhone(b.senderWaNumber) || 'Upload'} · {fmtDate(b.invoiceDate || b.createdAt)}
              </Text>
            </View>
            <StatusBadge status={b.status} />
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={[st.root, { backgroundColor: colors.bgPrimary }]} edges={['top']}>
      <View style={[st.header, { borderBottomColor: colors.border }]}>
        <TouchableOpacity onPress={() => router.back()} style={st.backBtn} hitSlop={10}>
          <Feather name="arrow-left" size={20} color={colors.textPrimary} />
        </TouchableOpacity>
        <View style={{ flex: 1, paddingLeft: 12 }}>
          <Text style={[st.title, { color: colors.textPrimary }]}>Purchase Bills</Text>
          <Text style={[st.count, { color: colors.textSecondary }]}>From WhatsApp & uploads · {total} {status ? STATUS[status as keyof typeof STATUS].label.toLowerCase() : 'total'}</Text>
        </View>
        <TouchableOpacity onPress={() => setSheet(true)} disabled={!!progress} style={[st.uploadBtn, { backgroundColor: colors.accent, opacity: progress ? 0.6 : 1 }]} activeOpacity={0.85}>
          <Feather name="upload" size={15} color="#fff" />
          <Text style={st.uploadText}>Upload</Text>
        </TouchableOpacity>
      </View>

      <FlatList
        data={bills}
        keyExtractor={(b) => b.id}
        renderItem={renderItem}
        ListHeaderComponent={header}
        contentContainerStyle={[st.list, { paddingBottom: 40 + insets.bottom }]}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(1, 'refresh')} tintColor={colors.textPrimary} />}
        onEndReached={() => { if (!loadingMore && !loading && bills.length < total) load(page + 1, 'more'); }}
        onEndReachedThreshold={0.4}
        ListFooterComponent={loadingMore ? <ActivityIndicator style={{ margin: 20 }} color={colors.accent} /> : null}
        ListEmptyComponent={loading ? <ActivityIndicator style={{ marginTop: 40 }} color={colors.accent} size="large" /> : (
          <View style={st.empty}>
            <View style={[st.emptyIcon, { backgroundColor: colors.accentGlow }]}><Feather name="file-text" size={28} color={colors.accentLight} /></View>
            <Text style={[st.emptyTitle, { color: colors.textPrimary }]}>{search || status ? 'No bills match' : 'No bills yet'}</Text>
            <Text style={[st.emptyText, { color: colors.textMuted }]}>
              {search || status ? 'Try a different search or tab.' : 'Send a bill photo, PDF or Word file to the WhatsApp number, or tap Upload.'}
            </Text>
          </View>
        )}
      />

      {/* Upload options sheet */}
      <Modal visible={sheet} transparent animationType="fade" onRequestClose={() => setSheet(false)}>
        <Pressable style={st.backdrop} onPress={() => setSheet(false)}>
          <Pressable style={[st.sheet, { backgroundColor: colors.bgCard, paddingBottom: 16 + insets.bottom }]}>
            <View style={[st.grabber, { backgroundColor: colors.borderLight }]} />
            <Text style={[st.sheetTitle, { color: colors.textPrimary }]}>Add purchase bills</Text>
            <Text style={[st.sheetSub, { color: colors.textMuted }]}>The AI reads each bill. A file with several bills is split automatically.</Text>
            {[
              { icon: 'camera', label: 'Take a photo', sub: 'Photograph a paper bill', on: takePhoto },
              { icon: 'image', label: 'Choose photos', sub: 'Pick one or many from the gallery', on: pickPhotos },
              { icon: 'file', label: 'Choose PDF or Word files', sub: 'PDF and .docx, up to 4 MB each', on: pickFiles },
            ].map((o) => (
              <TouchableOpacity key={o.label} onPress={o.on} style={[st.option, { borderColor: colors.border }]} activeOpacity={0.75}>
                <View style={[st.optionIcon, { backgroundColor: colors.accentGlow }]}><Feather name={o.icon as any} size={18} color={colors.accentLight} /></View>
                <View style={{ flex: 1 }}>
                  <Text style={[st.optionLabel, { color: colors.textPrimary }]}>{o.label}</Text>
                  <Text style={[st.optionSub, { color: colors.textMuted }]}>{o.sub}</Text>
                </View>
                <Feather name="chevron-right" size={16} color={colors.textMuted} />
              </TouchableOpacity>
            ))}
          </Pressable>
        </Pressable>
      </Modal>
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
  root: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.lg, paddingVertical: Spacing.md, borderBottomWidth: 1 },
  backBtn: { padding: 4 },
  title: { fontSize: 20, fontWeight: '800' },
  count: { fontSize: 12, marginTop: 2 },
  uploadBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, height: 36, borderRadius: Radius.md },
  uploadText: { color: '#fff', fontWeight: '700', fontSize: 13.5 },
  list: { padding: Spacing.lg },

  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 14 },
  stat: { width: '48.5%', flexGrow: 1, borderWidth: 1, borderRadius: Radius.lg, padding: 12, minHeight: 92 },
  statLabel: { fontSize: 12, fontWeight: '600' },
  statValue: { fontSize: 20, fontWeight: '800', marginTop: 4, letterSpacing: -0.3 },
  statSub: { fontSize: 11, marginTop: 3 },

  tabs: { gap: 8, paddingBottom: 12 },
  tab: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingLeft: 12, paddingRight: 6, borderRadius: 999, borderWidth: 1 },
  tabText: { fontSize: 13, fontWeight: '600' },
  tabCount: { minWidth: 22, height: 22, paddingHorizontal: 6, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  tabCountText: { fontSize: 11, fontWeight: '700' },

  progress: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: Radius.md, borderWidth: 1, marginBottom: 12 },
  progressText: { flex: 1, fontSize: 13, fontWeight: '600' },

  card: { flexDirection: 'row', gap: 12, padding: 14, borderRadius: Radius.lg, borderWidth: 1, marginBottom: 10 },
  icon: { width: 40, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  vendor: { flex: 1, fontSize: 15, fontWeight: '700' },
  amount: { fontSize: 15, fontWeight: '800', fontVariant: ['tabular-nums'] },
  meta: { fontSize: 12, marginTop: 2 },
  mono: { fontFamily: 'monospace', fontSize: 11.5 },
  dupOf: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  rowBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 8 },
  from: { flexDirection: 'row', alignItems: 'center', gap: 5, flex: 1, minWidth: 0 },
  fromText: { fontSize: 12, flexShrink: 1 },

  empty: { alignItems: 'center', paddingVertical: 48, paddingHorizontal: 24 },
  emptyIcon: { width: 60, height: 60, borderRadius: 18, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  emptyTitle: { fontSize: 16, fontWeight: '700' },
  emptyText: { fontSize: 13, textAlign: 'center', marginTop: 6, lineHeight: 19 },

  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 18, paddingTop: 10 },
  grabber: { width: 40, height: 4, borderRadius: 2, alignSelf: 'center', marginBottom: 14 },
  sheetTitle: { fontSize: 17, fontWeight: '800' },
  sheetSub: { fontSize: 12.5, marginTop: 4, marginBottom: 12 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderTopWidth: 1 },
  optionIcon: { width: 38, height: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  optionLabel: { fontSize: 14.5, fontWeight: '700' },
  optionSub: { fontSize: 12, marginTop: 1 },
});
