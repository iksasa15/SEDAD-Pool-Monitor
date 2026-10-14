import { Pressable, StyleSheet, Text, View } from 'react-native';
import { sedad, spacing } from '@/constants/colors';

type ScreenHeaderProps = {
  title: string;
  subtitle: string;
  initials: string;
  onAvatarPress: () => void;
};

export function ScreenHeader({
  title,
  subtitle,
  initials,
  onAvatarPress,
}: ScreenHeaderProps) {
  return (
    <View style={styles.row}>
      <View style={styles.copy}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.subtitle}>{subtitle}</Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Account settings"
        onPress={onAvatarPress}
        testID="account-settings"
        style={({ pressed }) => [styles.avatar, pressed && styles.pressed]}
      >
        <Text style={styles.initials}>{initials}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 72,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing[2],
  },
  copy: {
    flex: 1,
  },
  title: {
    color: sedad.ink,
    fontSize: 25,
    fontWeight: '500',
    letterSpacing: -0.6,
  },
  subtitle: {
    color: sedad.muted,
    fontSize: 11,
    marginTop: spacing[1],
  },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: sedad.wash,
    alignItems: 'center',
    justifyContent: 'center',
  },
  initials: {
    color: sedad.ink,
    fontSize: 11,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.7,
  },
});
