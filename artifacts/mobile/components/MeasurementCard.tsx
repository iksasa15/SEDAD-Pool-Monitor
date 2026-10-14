import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import { radius, sedad, spacing } from '@/constants/colors';

type MeasurementCardProps = {
  label: string;
  value: string;
  unit?: string;
  icon: ComponentProps<typeof Feather>['name'];
  state?: 'safe' | 'warning' | 'danger';
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  testID?: string;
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
  onPress,
  accessibilityLabel,
  accessibilityHint,
  testID,
}: MeasurementCardProps) {
  const palette = states[state];
  const cardStyle = [
    styles.card,
    { backgroundColor: palette.background, borderColor: palette.border },
  ];
  const cardContent = (
    <>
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
    </>
  );

  if (onPress) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? `${label}: ${value}`}
        accessibilityHint={accessibilityHint}
        onPress={onPress}
        testID={testID}
        style={({ pressed }) => [cardStyle, pressed && styles.pressed]}
      >
        {cardContent}
      </Pressable>
    );
  }

  return <View style={cardStyle}>{cardContent}</View>;
}

const styles = StyleSheet.create({
  card: {
    flex: 1,
    minHeight: 100,
    padding: spacing[2],
    borderWidth: 1,
    borderRadius: radius.control,
  },
  pressed: {
    opacity: 0.7,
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
