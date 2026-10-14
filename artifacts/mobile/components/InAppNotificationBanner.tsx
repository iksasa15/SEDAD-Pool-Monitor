import { useEffect } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppData } from '@/context/AppContext';
import { radius, sedad, spacing } from '@/constants/colors';

const BANNER_DURATION_MS = 5_000;

export function InAppNotificationBanner() {
  const { notificationBanner, dismissNotificationBanner } = useAppData();
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (!notificationBanner) return;

    const timeout = setTimeout(
      dismissNotificationBanner,
      BANNER_DURATION_MS,
    );
    return () => clearTimeout(timeout);
  }, [notificationBanner?.id, dismissNotificationBanner]);

  if (!notificationBanner) return null;

  const top =
    (Platform.OS === 'web' ? 67 : insets.top) + spacing[2];

  return (
    <View pointerEvents="box-none" style={[styles.host, { top }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Dismiss notification: ${notificationBanner.title}. ${notificationBanner.message}`}
        onPress={dismissNotificationBanner}
        style={({ pressed }) => [
          styles.banner,
          pressed && styles.pressed,
        ]}
        testID="in-app-notification-banner"
      >
        <View style={styles.icon}>
          <Feather name="alert-triangle" size={17} color={sedad.danger} />
        </View>
        <View style={styles.copy}>
          <Text style={styles.title}>{notificationBanner.title}</Text>
          <Text style={styles.message}>{notificationBanner.message}</Text>
        </View>
        <Feather name="x" size={15} color={sedad.muted} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  host: {
    position: 'absolute',
    left: spacing[3],
    right: spacing[3],
    zIndex: 1000,
    elevation: 12,
  },
  banner: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    borderWidth: 1,
    borderLeftWidth: 3,
    borderColor: sedad.line,
    borderLeftColor: sedad.danger,
    borderRadius: radius.control,
    backgroundColor: sedad.white,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    shadowColor: sedad.ink,
    shadowOpacity: 0.12,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  icon: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 16,
    backgroundColor: sedad.dangerBg,
  },
  copy: {
    flex: 1,
    gap: 2,
  },
  title: {
    color: sedad.ink,
    fontSize: 12,
    fontWeight: '600',
  },
  message: {
    color: sedad.muted,
    fontSize: 10,
  },
  pressed: {
    opacity: 0.75,
  },
});
