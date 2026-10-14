import { StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import { radius, sedad, spacing } from '@/constants/colors';

type MeasurementCardProps = {
  label: string;
  value: string;
  unit?: string;
  icon: ComponentProps<typeof Feather>['name'];
  state?: 'safe' | 'warning' | 'danger';
};

const states = {
  safe: { background: sedad.safeBg, border: '#c9ded1', icon: sedad.safe },
  warning: { background: sedad.warningBg, border: '#eadbbd', icon: sedad.warning },
  danger: { background: sedad.dangerBg, border: '#ebcbd2', icon: sedad.danger },
};

export function MeasurementCard({
  label,
  value,
  unit,
  icon,
  state = 'safe',
}: MeasurementCardProps) {
  const palette = states[state];

  return (
    <View style={[styles.card, { backgroundColor: palette.background, borderColor: palette.border }]}>
      <Feather name={icon} size={17} color={palette.icon} style={styles.icon} />
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value}>
        {value}
        {unit ? <Text style={styles.unit}> {unit}</Text> : null}
      </Text>
      {label.toLowerCase().includes('salinity') ? (
        <View style={styles.levelBar}>
          <View style={styles.levelOn} />
          <View style={styles.levelOff} />
          <View style={styles.levelOff} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flex: 1,
    minHeight: 100,
    padding: spacing[2],
    borderWidth: 1,
    borderRadius: radius.control,
  },
  icon: {
    marginBottom: spacing[1],
  },
  label: {
    minHeight: 24,
    color: sedad.muted,
    fontSize: 9,
    lineHeight: 13,
  },
  value: {
    color: sedad.ink,
    fontSize: 18,
    fontWeight: '500',
    lineHeight: 23,
  },
  unit: {
    fontSize: 12,
    fontWeight: '400',
  },
  levelBar: {
    flexDirection: 'row',
    gap: 3,
    marginTop: spacing[1],
  },
  levelOn: {
    flex: 1,
    height: 3,
    borderRadius: 3,
    backgroundColor: sedad.blue,
  },
  levelOff: {
    flex: 1,
    height: 3,
    borderRadius: 3,
    backgroundColor: sedad.line,
  },
});
