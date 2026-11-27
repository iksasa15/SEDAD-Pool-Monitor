import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  View,
  Pressable,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { AppScreen } from '@/components/AppScreen';
import { ScreenHeader } from '@/components/ScreenHeader';
import { ApiDataNotice } from '@/components/ApiDataNotice';
import { SensorIncidentsPanel } from '@/components/SensorIncidentsPanel';
import { useAppData } from '@/context/AppContext';
import { radius, sedad, spacing } from '@/constants/colors';
import { formatHistoryTimestamp } from '@/utils/formatHistoryTimestamp';

const filters: Array<'All' | 'Real' | 'False alarm'> = ['All', 'Real', 'False alarm'];

export function HistoryScreen() {
  const {
    alerts, alertsLoading, alertsError, refreshAlerts, filter, setFilter,
    safetyNetActivity, safetyNetActivityLoading, safetyNetActivityError, refreshSafetyNetActivity,
  } = useAppData();
  useFocusEffect(useCallback(() => {
    void refreshAlerts();
    void refreshSafetyNetActivity();
  }, [refreshAlerts, refreshSafetyNetActivity]));
  const shownAlerts = alerts.filter(
    (alert) =>
      filter === 'All' ||
      (filter === 'False alarm'
        ? alert.status === 'False alarm'
        : alert.status !== 'False alarm'),
  );
  const shownEvents = [
    ...shownAlerts.map((alert) => ({ kind: 'alert' as const, record: alert })),
    ...(filter === 'All'
      ? safetyNetActivity.map((activity) => ({ kind: 'manual' as const, record: activity }))
      : []),
  ].sort((a, b) => new Date(b.record.occurredAt).getTime() - new Date(a.record.occurredAt).getTime());

  return (
    <AppScreen backgroundColor={sedad.white}>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <ScreenHeader
          title="History"
          subtitle="Family pool · Recent events"
          initials="SA"
          onAvatarPress={() => router.push('/(tabs)/settings')}
        />
        <View style={styles.segmented}>
          {filters.map((item) => {
            const active = filter === item;
            return (
              <Pressable
                key={item}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => setFilter(item)}
                testID={`history-filter-${item.toLowerCase().replace(' ', '-')}`}
                style={({ pressed }) => [
                  styles.filter,
                  active && styles.filterSelected,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.filterText, active && styles.filterTextSelected]}>
                  {item}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {filter === 'All' && (
          <ApiDataNotice
            resource="Safety Net activity"
            loading={safetyNetActivityLoading}
            saving={false}
            error={safetyNetActivityError}
            hasData={safetyNetActivity.length > 0}
            usingMock={false}
            onRetry={() => void refreshSafetyNetActivity()}
          />
        )}
        {alertsLoading && shownEvents.length === 0 ? (
          <View style={styles.dataState}>
            <ActivityIndicator color={sedad.blue} />
            <Text style={styles.dataStateText}>Loading alert history…</Text>
          </View>
        ) : alertsError && alerts.length === 0 && shownEvents.length === 0 ? (
          <View style={styles.dataState}>
            <Text style={styles.dataStateText}>Alert history is unavailable.</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => void refreshAlerts()}
              style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}
            >
              <Text style={styles.retryText}>Retry</Text>
            </Pressable>
          </View>
        ) : shownEvents.length > 0 ? (
          <>
            <View style={styles.events}>
              {shownEvents.map((event) => {
                if (event.kind === 'manual') {
                  const activity = event.record;
                  return (
                    <View key={`manual-${activity.id}`} style={styles.event}
                      testID={`safety-net-activity-${activity.id}`}>
                      <View style={styles.eventTop}>
                        <Text style={styles.eventTitle}>Safety Net {activity.status.toLowerCase()}</Text>
                        <View style={[styles.pill, styles.safePill]}>
                          <Text style={[styles.pillText, styles.safePillText]}>{activity.status}</Text>
                        </View>
                      </View>
                      <Text style={styles.date}>{formatHistoryTimestamp(activity.occurredAt, 'manual')}</Text>
                      <View style={styles.eventFoot}>
                        <Text style={styles.who}>{activity.responder}</Text>
                        <Text style={styles.risk}>Safety Net · Manual control</Text>
                      </View>
                    </View>
                  );
                }
                const alert = event.record;
                const falseAlarm = alert.status === 'False alarm';
                return (
                  <View key={alert.id} testID={`history-alert-${alert.id}`} style={styles.event}>
                    <View style={styles.eventTop}>
                      <Text style={styles.eventTitle}>{alert.alertType}</Text>
                      <View
                        style={[
                          styles.pill,
                          falseAlarm ? styles.falsePill : styles.safePill,
                        ]}
                      >
                        <Text
                          style={[
                            styles.pillText,
                            falseAlarm ? styles.falsePillText : styles.safePillText,
                          ]}
                        >
                          {alert.status}
                        </Text>
                      </View>
                    </View>
                    <Text style={styles.date}>{formatHistoryTimestamp(alert.occurredAt, 'alert')}</Text>
                    <View style={styles.eventFoot}>
                      <Text style={styles.who}>
                        {alert.response ? `${alert.response} · Responded` : 'Awaiting response'}
                      </Text>
                      <Text style={styles.risk}>
                        Risk Score <Text style={styles.riskNumber}>{alert.riskScore}</Text>
                      </Text>
                    </View>
                  </View>
                );
              })}
            </View>
            <View style={styles.notice}>
              <Feather name="clock" size={16} color={sedad.muted} />
              <Text style={styles.noticeText}>
                Showing the {shownEvents.length} most recent {filter === 'All' ? 'events' : `${filter.toLowerCase()} events`}.
              </Text>
            </View>
          </>
        ) : (
          <View style={styles.empty}>
            <Feather name="check-circle" size={42} color={sedad.safe} />
            <Text style={styles.emptyTitle}>No events, the pool is safe</Text>
            <Text style={styles.emptyDescription}>New activity will appear here.</Text>
          </View>
        )}
        <SensorIncidentsPanel testIDPrefix="history-sensor-incidents" />
      </ScrollView>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  content: {
    flexGrow: 1,
    paddingHorizontal: spacing[5],
    paddingTop: spacing[2],
    paddingBottom: spacing[3],
    gap: spacing[2],
  },
  dataState: {
    flex: 1,
    minHeight: 180,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[2],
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
  segmented: {
    minHeight: 48,
    flexDirection: 'row',
    gap: spacing[1],
    padding: spacing[1],
    backgroundColor: sedad.wash,
    borderRadius: radius.control,
  },
  filter: {
    flex: 1,
    minHeight: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 9,
    paddingHorizontal: spacing[1],
  },
  filterSelected: {
    backgroundColor: sedad.white,
  },
  filterText: {
    color: sedad.ink,
    fontSize: 11,
  },
  filterTextSelected: {
    fontWeight: '600',
  },
  events: {
    flex: 1,
    gap: spacing[2],
  },
  event: {
    minHeight: 106,
    borderWidth: 1,
    borderColor: sedad.line,
    borderRadius: radius.control,
    padding: spacing[3],
    justifyContent: 'space-between',
  },
  eventTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing[2],
  },
  eventTitle: {
    flex: 1,
    color: sedad.ink,
    fontSize: 13,
    fontWeight: '600',
  },
  pill: {
    paddingHorizontal: spacing[2],
    paddingVertical: 5,
    borderRadius: 20,
  },
  falsePill: {
    backgroundColor: sedad.dangerBg,
  },
  safePill: {
    backgroundColor: sedad.safeBg,
  },
  pillText: {
    fontSize: 9,
    fontWeight: '600',
  },
  falsePillText: {
    color: sedad.danger,
  },
  safePillText: {
    color: sedad.safe,
  },
  date: {
    color: sedad.muted,
    fontSize: 10,
    marginTop: spacing[1],
  },
  eventFoot: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: spacing[2],
    paddingTop: spacing[2],
    borderTopWidth: 1,
    borderTopColor: sedad.line,
  },
  who: {
    color: sedad.ink,
    fontSize: 10,
  },
  risk: {
    color: sedad.muted,
    fontSize: 10,
  },
  riskNumber: {
    color: sedad.ink,
    fontWeight: '600',
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
  },
  noticeText: {
    color: sedad.muted,
    fontSize: 10,
  },
  empty: {
    flex: 1,
    minHeight: 280,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[2],
  },
  emptyTitle: {
    color: sedad.ink,
    fontSize: 14,
    fontWeight: '600',
  },
  emptyDescription: {
    color: sedad.muted,
    fontSize: 12,
  },
  pressed: {
    opacity: 0.7,
  },
});
