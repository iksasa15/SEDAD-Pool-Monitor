import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { router } from 'expo-router';
import { AppButton } from '@/components/AppButton';
import { AppScreen } from '@/components/AppScreen';
import { PoolScene } from '@/components/PoolScene';
import { useAppData } from '@/context/AppContext';
import { radius, sedad, spacing } from '@/constants/colors';
import { showSaveError } from '@/utils/showSaveError';

export function EmergencyScreen() {
  const {
    currentAlert,
    alertsLoading,
    alertsError,
    refreshAlerts,
    responded,
    safetyNetDeviceStatus,
    respondToAlert,
    reportFalseAlarm,
  } = useAppData();

  const callEmergency = () => {
    Alert.alert(
      'Emergency services',
      'This preview does not place calls. Connect an emergency number before using this action in production.',
      [{ text: 'OK' }],
    );
  };

  const handleResponse = async () => {
    try {
      await respondToAlert();
      Alert.alert('Response recorded', `${currentAlert?.response ?? 'Sara'} is on the way.`);
    } catch {
      showSaveError(
        'Response was not saved',
        'The API could not save your response. Check your connection and try again.',
      );
    }
  };

  const handleFalseAlarm = async () => {
    try {
      await reportFalseAlarm();
      router.replace('/(tabs)');
    } catch {
      showSaveError(
        'Alert was not updated',
        'The API could not save this change. Check your connection and try again.',
      );
    }
  };

  if (!currentAlert) {
    return (
      <AppScreen backgroundColor={sedad.white}>
        <View style={styles.dataState}>
          {alertsLoading ? (
            <>
              <ActivityIndicator color={sedad.blue} />
              <Text style={styles.dataStateText}>Loading alert…</Text>
            </>
          ) : (
            <>
              <Text style={styles.dataStateText}>
                {alertsError ? 'Alert data is unavailable.' : 'There is no active alert.'}
              </Text>
              {alertsError ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void refreshAlerts()}
                  style={({ pressed }) => [styles.stateButton, pressed && styles.pressed]}
                >
                  <Text style={styles.homeButtonText}>Retry</Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                onPress={() => router.replace('/(tabs)')}
                style={({ pressed }) => [styles.stateButton, pressed && styles.pressed]}
              >
                <Text style={styles.homeButtonText}>Home</Text>
              </Pressable>
            </>
          )}
        </View>
      </AppScreen>
    );
  }

  const timeSeparator = currentAlert.time.lastIndexOf(' · ');
  const displayTime =
    timeSeparator >= 0 ? currentAlert.time.slice(timeSeparator + 3) : currentAlert.time;

  return (
    <AppScreen backgroundColor={sedad.white}>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.topline}>
          <View style={styles.toplineLeft}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Return to Home dashboard"
              hitSlop={8}
              onPress={() => router.replace('/(tabs)')}
              testID="emergency-home"
              style={({ pressed }) => [styles.homeButton, pressed && styles.pressed]}
            >
              <Feather name="arrow-left" size={14} color={sedad.blue} />
              <Text style={styles.homeButtonText}>Home</Text>
            </Pressable>
            <Text style={styles.eyebrow}>FAMILY POOL</Text>
          </View>
          <Text style={styles.toplineCaption}>Emergency alert</Text>
        </View>

        <View style={styles.heading}>
          <View style={styles.alertIcon}>
            <Feather name="alert-triangle" size={24} color={sedad.danger} />
          </View>
          <Text style={styles.title}>{currentAlert.alertType}</Text>
          <Text style={styles.subtitle}>Take immediate action</Text>
        </View>

        <View style={styles.dataRow}>
          <View style={styles.dataCard}>
            <Text style={styles.dataLabel}>Risk Score</Text>
            <Text style={styles.score}>
              {currentAlert.riskScore} <Text style={styles.scoreOutOf}>/ 100</Text>
            </Text>
          </View>
          <View style={styles.dataCard}>
            <Text style={styles.dataLabel}>Alert time</Text>
            <Text style={styles.alertTime}>{displayTime}</Text>
          </View>
        </View>

        <PoolScene
          status="Danger"
          onExpand={() =>
            Alert.alert(
              'Camera preview',
              'This is a local mock camera view. No camera or Raspberry Pi is connected.',
            )
          }
          style={styles.scene}
        />

        <View style={styles.safetyNet}>
          <View style={styles.netIcon}>
            <Feather name="grid" size={26} color={sedad.blue} />
            <Feather
              name={
                safetyNetDeviceStatus === 'Lowered'
                  ? 'arrow-down'
                  : safetyNetDeviceStatus === 'Raised'
                    ? 'arrow-up'
                    : 'alert-circle'
              }
              size={14}
              color={sedad.blue}
            />
          </View>
          <View style={styles.netInfo}>
            <View style={styles.netRow}>
              <Text style={styles.netTitle}>
                {safetyNetDeviceStatus === 'Lowered'
                  ? 'Safety net lowered'
                  : safetyNetDeviceStatus === 'Raised'
                    ? 'Safety net raised'
                    : `Safety net ${safetyNetDeviceStatus.toLowerCase()}`}
              </Text>
              <Text style={styles.netPercent}>100%</Text>
            </View>
            <View style={styles.netTrack}>
              <View style={styles.netFill} />
            </View>
          </View>
        </View>

        <View style={styles.actions}>
          <AppButton
            onPress={callEmergency}
            variant="danger"
            testID="call-emergency-services"
            icon={<Feather name="phone" size={17} color={sedad.white} />}
            style={styles.callButton}
          >
            Call emergency services
          </AppButton>
          <AppButton
            onPress={() => { void handleResponse(); }}
            variant="secondary"
            testID="respond-to-alert"
            icon={<Feather name="check" size={17} color={sedad.safe} />}
            style={styles.respondButton}
          >
            {responded ? `${currentAlert.response ?? 'Sara'} is on the way` : "I'm on my way"}
          </AppButton>
          <AppButton
            onPress={() => { void handleFalseAlarm(); }}
            variant="secondary"
            testID="report-false-alarm"
            icon={<Feather name="x" size={18} color={sedad.ink} />}
            style={styles.falseButton}
          >
            <View>
              <Text style={styles.falseTitle}>False alarm</Text>
              <Text style={styles.falseSubtitle}>This will lower the safety net</Text>
            </View>
          </AppButton>
        </View>
      </ScrollView>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  content: {
    flexGrow: 1,
    paddingHorizontal: spacing[5],
    paddingTop: spacing[2],
    paddingBottom: spacing[4],
    gap: spacing[2],
  },
  dataState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[3],
    paddingHorizontal: spacing[5],
  },
  dataStateText: {
    color: sedad.muted,
    fontSize: 12,
    textAlign: 'center',
  },
  stateButton: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: spacing[4],
  },
  topline: {
    minHeight: 28,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  toplineLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
  },
  homeButton: {
    minHeight: 28,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1],
    paddingHorizontal: spacing[1],
  },
  homeButtonText: {
    color: sedad.blue,
    fontSize: 10,
    fontWeight: '600',
  },
  eyebrow: {
    color: sedad.ink,
    fontSize: 9,
    letterSpacing: 1.4,
    fontWeight: '600',
  },
  toplineCaption: {
    color: sedad.muted,
    fontSize: 10,
  },
  heading: {
    flex: 1,
    minHeight: 110,
    alignItems: 'center',
    justifyContent: 'center',
    textAlign: 'center',
  },
  alertIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: sedad.dangerBg,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing[2],
  },
  title: {
    color: sedad.danger,
    fontSize: 25,
    fontWeight: '500',
    letterSpacing: -0.6,
    textAlign: 'center',
    lineHeight: 30,
  },
  subtitle: {
    color: sedad.muted,
    fontSize: 12,
    marginTop: spacing[2],
  },
  dataRow: {
    flexDirection: 'row',
    gap: spacing[2],
  },
  dataCard: {
    flex: 1,
    paddingVertical: spacing[2],
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: sedad.line,
    borderRadius: radius.control,
    backgroundColor: sedad.paper,
  },
  dataLabel: {
    color: sedad.muted,
    fontSize: 10,
    marginBottom: spacing[1],
  },
  score: {
    color: sedad.danger,
    fontSize: 20,
    fontWeight: '500',
  },
  scoreOutOf: {
    color: sedad.muted,
    fontSize: 12,
  },
  alertTime: {
    color: sedad.ink,
    fontSize: 20,
    fontWeight: '500',
  },
  scene: {
    height: 154,
    borderRadius: radius.control,
  },
  safetyNet: {
    minHeight: 62,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    padding: spacing[3],
    borderWidth: 1,
    borderColor: sedad.line,
    borderRadius: radius.control,
    backgroundColor: sedad.paper,
  },
  netIcon: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  netInfo: {
    flex: 1,
  },
  netRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  netTitle: {
    color: sedad.ink,
    fontSize: 12,
    fontWeight: '600',
  },
  netPercent: {
    color: sedad.muted,
    fontSize: 10,
  },
  netTrack: {
    height: 5,
    marginTop: spacing[2],
    borderRadius: 5,
    backgroundColor: sedad.line,
    overflow: 'hidden',
  },
  netFill: {
    width: '100%',
    height: '100%',
    backgroundColor: sedad.blue,
  },
  actions: {
    gap: spacing[2],
  },
  callButton: {
    minHeight: 56,
  },
  respondButton: {
    backgroundColor: sedad.safeBg,
    borderColor: sedad.safe,
    minHeight: 48,
  },
  falseButton: {
    minHeight: 62,
    justifyContent: 'flex-start',
  },
  falseTitle: {
    color: sedad.ink,
    fontSize: 12,
    fontWeight: '600',
  },
  falseSubtitle: {
    color: sedad.muted,
    fontSize: 10,
    marginTop: spacing[1],
  },
  pressed: {
    opacity: 0.65,
  },
});
