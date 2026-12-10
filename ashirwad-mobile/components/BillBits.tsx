import { View, Text, StyleSheet } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useTheme } from '../store/themeStore';
import { STATUS, BillStatus } from '../services/billService';

export function useTone() {
  const { colors } = useTheme();
  return (tone: string) => {
    switch (tone) {
      case 'yellow': return { fg: colors.yellow, bg: colors.yellowGlow };
      case 'green':  return { fg: colors.green, bg: colors.greenGlow };
      case 'red':    return { fg: colors.red, bg: colors.redGlow };
      case 'orange': return { fg: colors.orange, bg: 'rgba(249,115,22,0.13)' };
      case 'accent': return { fg: colors.accentLight, bg: colors.accentGlow };
      default:       return { fg: colors.textSecondary, bg: colors.bgSecondary };
    }
  };
}

export function StatusBadge({ status }: { status: BillStatus }) {
  const tone = useTone()(STATUS[status]?.tone || 'gray');
  return (
    <View style={[s.badge, { backgroundColor: tone.bg }]}>
      <View style={[s.dot, { backgroundColor: tone.fg }]} />
      <Text style={[s.badgeText, { color: tone.fg }]}>{STATUS[status]?.label || status}</Text>
    </View>
  );
}

/** Coloured notice box, like the web app's alerts. */
export function Notice({ tone, icon, children }: { tone: string; icon: any; children: React.ReactNode }) {
  const t = useTone()(tone);
  const { colors } = useTheme();
  return (
    <View style={[s.notice, { backgroundColor: t.bg, borderColor: t.fg + '55' }]}>
      <Feather name={icon} size={16} color={t.fg} style={{ marginTop: 1 }} />
      <View style={{ flex: 1 }}>
        {typeof children === 'string' ? <Text style={[s.noticeText, { color: colors.textPrimary }]}>{children}</Text> : children}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  badge: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, alignSelf: 'flex-start' },
  dot: { width: 6, height: 6, borderRadius: 3 },
  badgeText: { fontSize: 11, fontWeight: '700' },
  notice: { flexDirection: 'row', gap: 10, padding: 12, borderRadius: 12, borderWidth: 1, marginBottom: 10 },
  noticeText: { fontSize: 13, lineHeight: 19 },
});
