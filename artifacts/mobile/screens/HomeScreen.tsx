import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { AppScreen } from '@/components/AppScreen';
import { MeasurementCard } from '@/components/MeasurementCard';
import { PoolScene } from '@/components/PoolScene';
import { PoolImageViewer } from '@/components/PoolImageViewer';
import { PoolDataNotice } from '@/components/PoolDataNotice';
import { SafetyNetControlModal } from '@/components/SafetyNetControlModal';
import { useAppData } from '@/context/AppContext';
import { useUserSession } from '@/context/UserSession';
import { sedad, spacing } from '@/constants/colors';
import { showSaveError } from '@/utils/showSaveError';
import { useEsp32Telemetry } from '@/hooks/use-esp32-telemetry';
import { Esp32TelemetryNotice } from '@/components/Esp32TelemetryNotice';
import { usePoolMonitoringStatus } from '@/hooks/use-pool-monitoring-status';
import { useVisionStatus } from '@/hooks/use-vision-status';
import { SensorIncidentsPanel } from '@/components/SensorIncidentsPanel';

function getTimeGreeting(date = new Date()) {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export function HomeScreen() {
  const session = useUserSession();
  const monitoring = usePoolMonitoringStatus(!!session);
  const vision = useVisionStatus(!!session);
  const visionColor = vision.assessment === 'Safe' ? sedad.safe
    : vision.assessment === 'Warning' ? sedad.warning
    : vision.assessment === 'Danger' ? sedad.danger
    : sedad.muted;
  const visionBg = vision.assessment === 'Safe' ? sedad.safeBg
    : vision.assessment === 'Warning' ? sedad.warningBg
    : vision.assessment === 'Danger' ? sedad.dangerBg
    : sedad.wash;
  const {
    poolStatus,
    poolDataSource,
    poolFreshness,
    deviceFreshness,
    poolLoading,
    poolError,
    refreshPoolStatus,
    triggerEmergencyAlert,
    safetyNetDeviceStatus,
    safetyNetUsingMock,
    raiseSafetyNet,
    lowerSafetyNet,
    poolDevices,
    poolDevicesUsingMock,
  } = useAppData();
  const telemetry = useEsp32Telemetry({
    devices: poolDevices, devicesUsingMock: poolDevicesUsingMock, enabled: !!session,
  });
  const refreshTelemetry = telemetry.refetch;
  // TEMPORARY PREVIEW: ESP32 temperature and salinity warnings
  const SHOW_TELEMETRY_WARNING_PREVIEW = true;

  const telemetryPreview = {
    ...telemetry,
    row: {
      ...telemetry.row,
      temperature: 31,
      tds: 130,
      voltage: 0.1,
      distance: null,
      water_depth: null,
      temperature_status: 'HIGH',
      tds_status: 'HIGH',
    },
    stale: false,
    demo: false,
    denied: false,
    title: 'TEST PREVIEW · ESP32 Warning',
    recordedAt: new Date().toLocaleString(),
  } as typeof telemetry;
  const telemetryDeviceId = !poolDevicesUsingMock
    && poolDevices.filter(device => device.type === 'Raspberry Pi').length === 1
    ? poolDevices.find(device => device.type === 'Raspberry Pi')!.id : null;
  const [greeting, setGreeting] = useState(() => getTimeGreeting());
  const [poolViewerOpen, setPoolViewerOpen] = useState(false);
  const [safetyNetControlsOpen, setSafetyNetControlsOpen] = useState(false);
  useFocusEffect(useCallback(() => {
    void refreshPoolStatus();
    // Do not imperatively fetch while device identity is unknown.
    if (session && telemetryDeviceId)
      void refreshTelemetry();
  }, [refreshPoolStatus, refreshTelemetry, telemetryDeviceId, session]));

  useEffect(() => {
    const refreshGreeting = () => setGreeting(getTimeGreeting());
    const interval = setInterval(refreshGreeting, 30_000);
    const appStateSubscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshGreeting();
    });

    return () => {
      clearInterval(interval);
      appStateSubscription.remove();
    };
  }, []);

  const refresh = async () => {
    await Promise.all([
      refreshPoolStatus(),
      monitoring.refetch(),
      vision.refetch(),
      session && telemetryDeviceId
        ? refreshTelemetry() : Promise.resolve(),
    ]);
  };

  const openEmergency = async () => {
    try {
      await triggerEmergencyAlert();
      router.push('/emergency');
    } catch {
      showSaveError(
        'Test alert was not saved',
        'The API could not save the test alert. Check your connection and try again.',
      );
    }
  };

  if (!poolStatus) {
    return (
      <AppScreen backgroundColor={sedad.white}>
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.dataState}>
          {poolLoading ? (
            <>
              <ActivityIndicator color={sedad.blue} />
              <Text style={styles.dataStateText}>Loading pool status…</Text>
            </>
          ) : (
            <>
              <Text style={styles.dataStateText}>
                {poolError ? 'Pool data is unavailable.' : 'No pool data is available.'}
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => void refreshPoolStatus()}
                style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}
              >
                <Text style={styles.retryText}>Retry</Text>
              </Pressable>
            </>
          )}
        </View>
        <SensorIncidentsPanel monitoringInfo={monitoring.info} testIDPrefix="home-sensor-incidents" />
        </ScrollView>
      </AppScreen>
    );
  }

  const reading = poolStatus.sensorReading;
  const measurementRows = [
    [
      { label: telemetry.demo ? 'Water temperature · Demo' : 'Water temperature', value: telemetry.temperature, unit: telemetry.temperature === '—' ? undefined : '°C', icon: 'thermometer' },
      { label: telemetry.row ? 'Pool depth · Unavailable' : 'Pool depth · Demo', value: telemetry.row ? '—' : String(reading.depth), unit: telemetry.row ? undefined : 'm', icon: 'arrow-down' },
      { label: 'Water salinity', value: reading.salinity, icon: 'droplet' },
    ],
    [
      { label: 'Camera status', value: reading.cameraStatus, icon: 'camera' },
      { label: 'Safety net status', value: safetyNetDeviceStatus, icon: 'shield' },
      { label: telemetry.demo ? 'TDS · Demo unavailable' : 'TDS', value: telemetry.tds, unit: telemetry.tds === '—' ? undefined : 'ppm', icon: 'droplet' },
    ],
  ] as const;

  return (
    <AppScreen backgroundColor={sedad.white}>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.greeting}>
          <View style={styles.greetingCopy}>
              <Text style={styles.greetingTitle}>{greeting}, {session?.name.split(' ')[0] ?? 'there'}</Text>
            <View style={styles.poolLabel}>
              <View style={[styles.statusDot, { backgroundColor: visionColor }]} />
              <Text style={styles.poolLabelText}>Family pool</Text>
            </View>
          </View>
          <View style={styles.accountActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="View alert history"
              onPress={() => router.push('/(tabs)/history')}
              testID="home-notifications"
              style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
            >
              <Feather name="bell" size={21} color={sedad.ink} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open account settings"
              onPress={() => router.push('/(tabs)/settings')}
              testID="home-account"
              style={({ pressed }) => [styles.avatar, pressed && styles.pressed]}
            >
              <Text style={styles.initials}>SA</Text>
            </Pressable>
          </View>
        </View>

        <PoolScene
          status={vision.assessment}
          dataLabel={poolDataSource === 'api' ? 'API' : 'DEMO'}
          onExpand={() => setPoolViewerOpen(true)}
          style={styles.poolScene}
        />

        <View style={[styles.statusCard, { backgroundColor: visionBg }]}>
          <View style={styles.statusTop}>
            <View>
              <Text style={[styles.eyebrow, { color: visionColor }]}>CAMERA ASSESSMENT</Text>
              <Text style={[styles.statusTitle, { color: visionColor }]} testID="pool-monitoring-assessment">{vision.assessment}</Text>
            </View>
            <View style={styles.risk}>
              <Text style={[styles.riskNumber, { color: visionColor }]}>
                {vision.riskScore}<Text style={styles.riskLimit}> /100</Text>
              </Text>
              <Text style={styles.riskLabel}>Risk Score</Text>
              <View style={styles.riskTrack}>
                <View style={[styles.riskFill, { width: `${vision.score ?? 0}%` as `${number}%`, backgroundColor: visionColor }]} />
              </View>
            </View>
          </View>
          <Text style={styles.statusCopy} testID="pool-monitoring-message">{vision.message}</Text>
          <PoolDataNotice
            source={poolDataSource}
            safetyNetUsingMock={safetyNetUsingMock}
            poolFreshness={poolFreshness}
            deviceFreshness={deviceFreshness}
          />
          <View style={styles.updateRow}>
            <Text style={styles.updated} testID="pool-receipt-time">
              {vision.updatedLabel}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={refresh}
              testID="refresh-pool-status"
              style={({ pressed }) => [styles.refreshButton, pressed && styles.pressed]}
            >
              <Feather name="rotate-cw" size={13} color={sedad.ink} />
              <Text style={styles.refreshText}>Refresh</Text>
            </Pressable>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Test Emergency Alert"
            onPress={openEmergency}
            testID="open-emergency-alert"
            style={({ pressed }) => [styles.emergencyLink, pressed && styles.pressed]}
          >
            <Feather name="alert-triangle" size={14} color={sedad.danger} />
            <Text style={styles.emergencyLinkText}>Test Emergency Alert</Text>
          </Pressable>
        </View>

        <View style={styles.measurements}>
          <Esp32TelemetryNotice
            telemetry={
              SHOW_TELEMETRY_WARNING_PREVIEW
                ? telemetryPreview
                : telemetry
            }
          />
          <View style={styles.measurementHeader}>
            <Text style={styles.sectionTitle}>Measurements</Text>
            <Text style={styles.familyPool}>Family pool</Text>
          </View>
          <View style={styles.measurementGrid}>
            {measurementRows.map((row, rowIndex) => (
              <View key={`measurement-row-${rowIndex}`} style={styles.measurementRow}>
                {row.map((measurement) => {
                  const isSafetyNetCard = measurement.label === 'Safety net status';

                  return (
                    <MeasurementCard
                      key={measurement.label}
                      {...measurement}
                      onPress={
                        isSafetyNetCard
                          ? () => setSafetyNetControlsOpen(true)
                          : undefined
                      }
                      accessibilityLabel={
                        isSafetyNetCard
                          ? `Safety net status ${safetyNetDeviceStatus}. Open Safety Net controls.`
                          : undefined
                      }
                      accessibilityHint={
                        isSafetyNetCard
                          ? 'Opens controls to raise or lower the Safety Net'
                          : undefined
                      }
                      testID={isSafetyNetCard ? 'home-safety-net-card' : undefined}
                    />
                  );
                })}
                {row.length < 3 ? <View style={styles.measurementSpacer} /> : null}
              </View>
            ))}
          </View>
        </View>
        <SensorIncidentsPanel monitoringInfo={monitoring.info} testIDPrefix="home-sensor-incidents" />
      </ScrollView>
      {poolViewerOpen ? (
        <PoolImageViewer
          status={vision.assessment}
          dataLabel={poolDataSource === 'api' ? 'API' : 'DEMO'}
          onClose={() => setPoolViewerOpen(false)}
        />
      ) : null}
      <SafetyNetControlModal
        visible={safetyNetControlsOpen}
        status={safetyNetDeviceStatus}
        onRaise={raiseSafetyNet}
        onLower={lowerSafetyNet}
        onClose={() => setSafetyNetControlsOpen(false)}
      />
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: spacing[5],
    paddingTop: spacing[2],
    paddingBottom: spacing[4],
    gap: spacing[2],
  },
  dataState: {
    minHeight: 220,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[3],
  },
  dataStateText: {
    color: sedad.muted,
    fontSize: 12,
    textAlign: 'center',
  },
  retryButton: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: spacing[4],
  },
  retryText: {
    color: sedad.blue,
    fontSize: 12,
    fontWeight: '600',
  },
  greeting: {
    minHeight: 72,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing[2],
  },
  greetingCopy: {
    flex: 1,
    minWidth: 0,
  },
  greetingTitle: {
    color: sedad.ink,
    fontSize: 22,
    fontWeight: '500',
    letterSpacing: -0.6,
  },
  poolLabel: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: spacing[1],
  },
  poolLabelText: {
    color: sedad.muted,
    fontSize: 11,
  },
  statusDot: {
    height: 6,
    width: 6,
    borderRadius: 3,
    backgroundColor: sedad.safe,
  },
  accountActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1],
  },
  iconButton: {
    height: 48,
    width: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatar: {
    height: 48,
    width: 48,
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
  poolScene: {
    height: 260,
    flexShrink: 0,
  },
  statusCard: {
    paddingHorizontal: spacing[4],
    paddingVertical: spacing[3],
    borderRadius: spacing[5],
    backgroundColor: sedad.safeBg,
    gap: spacing[1],
  },
  statusTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  eyebrow: {
    color: sedad.safe,
    fontSize: 8,
    fontWeight: '600',
    letterSpacing: 1.4,
  },
  statusTitle: {
    color: sedad.safe,
    fontSize: 25,
    fontWeight: '500',
    letterSpacing: -0.6,
    lineHeight: 31,
  },
  risk: {
    width: 90,
    alignItems: 'flex-end',
  },
  riskNumber: {
    color: sedad.safe,
    fontSize: 26,
    fontWeight: '500',
    lineHeight: 29,
  },
  riskLimit: {
    fontSize: 10,
  },
  riskLabel: {
    color: sedad.ink,
    fontSize: 9,
    marginTop: spacing[1],
  },
  riskTrack: {
    width: '100%',
    height: 3,
    marginTop: spacing[1],
    borderRadius: 3,
    backgroundColor: '#d4e4d9',
  },
  riskFill: {
    width: '12%',
    height: '100%',
    borderRadius: 3,
    backgroundColor: sedad.safe,
  },
  statusCopy: {
    color: sedad.ink,
    fontSize: 11,
  },
  updateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: '#d4e4d9',
    paddingTop: spacing[2],
    marginTop: spacing[1],
  },
  updated: {
    color: sedad.ink,
    fontSize: 10,
    flex: 1,
    paddingRight: spacing[1],
  },
  refreshButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: spacing[2],
    paddingVertical: spacing[1],
  },
  refreshText: {
    color: sedad.ink,
    fontSize: 10,
  },
  emergencyLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1],
    alignSelf: 'flex-start',
    minHeight: 34,
    paddingRight: spacing[2],
  },
  emergencyLinkText: {
    color: sedad.danger,
    fontSize: 11,
    fontWeight: '600',
  },
  measurements: {
    gap: spacing[2],
  },
  measurementHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionTitle: {
    color: sedad.ink,
    fontSize: 15,
    fontWeight: '600',
  },
  familyPool: {
    color: sedad.muted,
    fontSize: 10,
  },
  measurementGrid: {
    gap: spacing[2],
  },
  measurementRow: {
    flexDirection: 'row',
    gap: spacing[2],
  },
  measurementSpacer: {
    flex: 1,
  },
  pressed: {
    opacity: 0.65,
  },
});
