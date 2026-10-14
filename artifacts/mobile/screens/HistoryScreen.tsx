import { ScrollView, StyleSheet, Text, View, Pressable } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { router } from 'expo-router';
import { AppScreen } from '@/components/AppScreen';
import { ScreenHeader } from '@/components/ScreenHeader';
import { useAppData } from '@/context/AppContext';
import type { EventKind } from '@/data/events';
import { radius, sedad, spacing } from '@/constants/colors';

const filters: Array<'All' | EventKind> = ['All', 'Real', 'False alarm'];

export function HistoryScreen() {
  const { events, filter, setFilter } = useAppData();
  const shownEvents = events.filter(
    (event) => filter === 'All' || event.kind === filter,
  );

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

        {shownEvents.length > 0 ? (
          <>
            <View style={styles.events}>
              {shownEvents.map((event) => {
                const falseAlarm = event.status === 'False alarm';
                return (
                  <View key={event.id} style={styles.event}>
                    <View style={styles.eventTop}>
                      <Text style={styles.eventTitle}>{event.type}</Text>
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
                          {event.status}
                        </Text>
                      </View>
                    </View>
                    <Text style={styles.date}>{event.date}</Text>
                    <View style={styles.eventFoot}>
                      <Text style={styles.who}>
                        {event.who === '—' ? 'Awaiting response' : `${event.who} · Responded`}
                      </Text>
                      <Text style={styles.risk}>
                        Risk Score <Text style={styles.riskNumber}>{event.score}</Text>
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
