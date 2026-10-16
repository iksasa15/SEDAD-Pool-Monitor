import { useEffect, useRef } from 'react';
import {
  Animated,
  Platform,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppData } from '@/context/AppContext';
import { radius, sedad, spacing } from '@/constants/colors';

export function InAppNotificationBanner() {
  const { notificationBanner } = useAppData();
  const insets = useSafeAreaInsets();
  const pulse = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (!notificationBanner) return;

    const flashing = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 0.55,
          duration: 420,
          useNativeDriver: Platform.OS !== 'web',
        }),
        Animated.timing(pulse, {
          toValue: 1,
          duration: 420,
          useNativeDriver: Platform.OS !== 'web',
        }),
      ]),
    );
    flashing.start();
    return () => {
      flashing.stop();
      pulse.setValue(1);
    };
  }, [notificationBanner?.id, pulse]);

  if (!notificationBanner) return null;

  const top =
    (Platform.OS === 'web' ? 67 : insets.top) + spacing[2];

  return (
    <View pointerEvents="box-none" style={[styles.host, { top }]}>
      <Animated.View
        accessibilityRole="alert"
        accessibilityLiveRegion="assertive"
        accessibilityLabel={`${notificationBanner.title}. ${notificationBanner.message}. Respond to the alert or report a false alarm to stop the alarm.`}
        pointerEvents="none"
        style={[styles.banner, { opacity: pulse }]}
        testID="in-app-notification-banner"
      >
        <View style={styles.icon}>
          <Feather name="alert-triangle" size={22} color={sedad.white} />
        </View>
        <View style={styles.copy}>
          <Text style={styles.title}>{notificationBanner.title}</Text>
          <Text style={styles.message}>{notificationBanner.message}</Text>
          <Text style={styles.instruction}>Respond or report false alarm to stop</Text>
        </View>
        <Feather name="chevron-right" size={20} color={sedad.white} />
      </Animated.View>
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
    minHeight: 82,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    borderWidth: 2,
    borderColor: sedad.dangerSoft,
    borderRadius: radius.control,
    backgroundColor: sedad.danger,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[3],
    shadowColor: '#000000',
    shadowOpacity: 0.28,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 18,
  },
  icon: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 16,
    backgroundColor: sedad.dangerSoft,
  },
  copy: {
    flex: 1,
    gap: 2,
  },
  title: {
    color: sedad.white,
    fontSize: 14,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  message: {
    color: sedad.white,
    fontSize: 12,
    fontWeight: '600',
  },
  instruction: {
    color: '#ffe0e5',
    fontSize: 10,
    marginTop: 2,
  },
});
