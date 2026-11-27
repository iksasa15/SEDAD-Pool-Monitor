import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { router } from 'expo-router';
import type { PoolMonitoringStatus, SensorIncident } from '@workspace/api-client-react';
import { useAppData } from '@/context/AppContext';
import { useUserSession } from '@/context/UserSession';
import { radius, sedad, spacing } from '@/constants/colors';
import {
  useSensorIncidents,
  type SensorIncidentScope,
  type SensorQueryState,
} from '@/hooks/use-sensor-incidents';
import { formatSensorIncidentTime, severityLabel, validSensorSelector } from '@/utils/sensor-incidents';
import { usePoolMonitoringStatus } from '@/hooks/use-pool-monitoring-status';

type Props = {
  monitoringInfo?: PoolMonitoringStatus | null;
  testIDPrefix?: string;
};

const stateCopy: Record<SensorQueryState, string> = {
  unconfigured: 'Choose a device and enter a configured rule key to load sensor incidents.',
  loading: 'Loading sensor incidents…',
  ready: '',
  empty: 'No sensor incidents recorded for this device and rule.',
  stale: 'Showing saved incidents. They may be out of date.',
  offline: 'Offline. Sensor incidents cannot be refreshed.',
  unauthorized: 'You do not have access to these sensor incidents.',
  unavailable: 'Sensor incident service is unavailable. This does not mean there are no incidents.',
  error: 'Sensor incidents could not be loaded.',
};

export function SensorStateNotice({ state, message, onRetry, testID }: {
  state: SensorQueryState; message: string; onRetry?: () => void; testID: string;
}) {
  if (state === 'ready') return null;
  const warn = state === 'unavailable' || state === 'error' || state === 'offline' || state === 'unauthorized' || state === 'stale';
  return (
    <View style={[styles.notice, warn && styles.noticeWarn]} testID={testID} accessibilityRole="text">
      {state === 'loading'
        ? <ActivityIndicator size="small" color={sedad.blue} />
        : <Feather name={warn ? 'alert-circle' : 'info'} size={14} color={warn ? sedad.warning : sedad.muted} />}
      <Text style={[styles.noticeText, warn && styles.noticeTextWarn]}>
        {message || stateCopy[state]}
      </Text>
      {onRetry && state !== 'loading' && state !== 'unconfigured' && state !== 'empty' ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Retry loading sensor data"
          onPress={onRetry} testID={`${testID}-retry`} hitSlop={8}>
          <Text style={styles.link}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function SensorStatusPill({ status }: { status: string }) {
  const active = status === 'Active';
  const ack = status === 'Acknowledged';
  return (
    <View style={[styles.pill, active ? styles.pillDanger : ack ? styles.pillWarn : styles.pillNeutral]}>
      <Text style={[styles.pillText, { color: active ? sedad.danger : ack ? sedad.warning : sedad.ink }]}>{status}</Text>
    </View>
  );
}

export function SensorIncidentsPanel({ monitoringInfo, testIDPrefix = 'sensor-incidents' }: Props) {
  const session = useUserSession();
  const monitoring = usePoolMonitoringStatus(!!session);
  const info = monitoringInfo !== undefined ? monitoringInfo : monitoring.info;
  const { poolDevices, poolDevicesUsingMock } = useAppData();
  const realDevices = useMemo(
    () => (poolDevicesUsingMock === false ? (poolDevices ?? []).filter(d => d.type === 'Raspberry Pi') : []),
    [poolDevices, poolDevicesUsingMock],
  );
  const piDevices = realDevices;
  const soleDeviceId = piDevices.length === 1 ? piDevices[0].id : null;

  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [ruleDraft, setRuleDraft] = useState('');
  const [scope, setScope] = useState<SensorIncidentScope | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [prevCursors, setPrevCursors] = useState<Array<string | null>>([]);
  const accountRef = useRef<string | null>(session?.userId ?? null);

  const resetScope = () => { setScope(null); setCursor(null); setPrevCursors([]); };

  // Clear everything on sign-out, account change or mock devices.
  useEffect(() => {
    const uid = session?.userId ?? null;
    if (uid !== accountRef.current || !uid || poolDevicesUsingMock !== false) {
      accountRef.current = uid;
      setDeviceId(null); setRuleDraft(''); resetScope();
    }
  }, [session?.userId, poolDevicesUsingMock]);

  // Removed device clears selection; sole actual Raspberry Pi auto-selects.
  useEffect(() => {
    if (deviceId && !realDevices.some(d => d.id === deviceId)) {
      setDeviceId(null); resetScope();
    } else if (!deviceId && soleDeviceId) {
      setDeviceId(soleDeviceId);
    }
  }, [deviceId, realDevices, soleDeviceId]);

  const committed = session && accountRef.current === session.userId && scope
    && realDevices.some(d => d.id === scope.deviceId) ? scope : null;
  const list = useSensorIncidents(committed, cursor);

  const trimmed = ruleDraft.trim();
  const ruleValid = validSensorSelector(trimmed);
  const ruleInvalid = trimmed.length > 0 && !ruleValid;
  const canLoad = !!session && !!deviceId && ruleValid;
  const pageLocked = list.isFetching || list.stale || !(list.state === 'ready' || list.state === 'empty');
  const load = () => {
    if (!canLoad || !deviceId) return;
    setScope({ deviceId, ruleKey: trimmed });
    setCursor(null); setPrevCursors([]);
  };

  const open = (incident: SensorIncident) => {
    router.push({
      pathname: '/emergency',
      params: { source: 'sensor-incident', deviceId: incident.deviceId, ruleKey: incident.ruleKey, incidentId: incident.id },
    });
  };

  return (
    <View style={styles.card} testID={testIDPrefix}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.eyebrow}>SENSOR INCIDENTS</Text>
          <Text style={styles.title}>Recorded by sensor rules</Text>
        </View>
        {committed ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Refresh sensor incidents"
            onPress={() => void list.refresh()} disabled={list.isFetching}
            testID={`${testIDPrefix}-refresh`} style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}>
            {list.isFetching ? <ActivityIndicator size="small" color={sedad.blue} />
              : <Feather name="rotate-cw" size={14} color={sedad.ink} />}
          </Pressable>
        ) : null}
      </View>
      <Text style={styles.caption}>Separate from manual test alerts. Pool safety is not verified.</Text>

      {info ? (
        <View style={styles.engine} testID={`${testIDPrefix}-engine`}>
          <Text style={styles.meta}>Engine: {info.engineState} · Assessment: {info.assessment}</Text>
          {info.reasons.map((r, i) => (
            <Text key={`reason-${i}`} style={styles.meta}>- {r}</Text>
          ))}
        </View>
      ) : null}

      {!session ? (
        <Text style={styles.meta}>Sign in to view sensor incidents.</Text>
      ) : poolDevicesUsingMock !== false ? (
        <Text style={styles.meta} testID={`${testIDPrefix}-mock`}>
          Sensor incidents need real devices. Devices are showing demo data.
        </Text>
      ) : realDevices.length === 0 ? (
        <Text style={styles.meta}>No Raspberry Pi devices are registered.</Text>
      ) : (
        <View style={styles.form}>
          {!soleDeviceId ? (
            <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel="Choose device">
              {realDevices.map(d => {
                const sel = d.id === deviceId;
                return (
                  <Pressable key={d.id} accessibilityRole="radio" accessibilityState={{ selected: sel }}
                    accessibilityLabel={`Device ${d.name}, ${d.type}`}
                    onPress={() => { setDeviceId(d.id); resetScope(); }}
                    testID={`${testIDPrefix}-device-${d.id}`}
                    style={({ pressed }) => [styles.chip, sel && styles.chipSel, pressed && styles.pressed]}>
                    <Text style={[styles.chipText, sel && styles.chipTextSel]} numberOfLines={1}>{d.name}</Text>
                  </Pressable>
                );
              })}
            </View>
          ) : (
            <Text style={styles.meta}>Device: {piDevices[0].name}</Text>
          )}
          <View style={styles.inputRow}>
            <TextInput
              value={ruleDraft}
              onChangeText={setRuleDraft}
              placeholder="Configured rule key"
              placeholderTextColor={sedad.muted}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="go"
              onSubmitEditing={load}
              accessibilityLabel="Configured sensor rule key"
              testID={`${testIDPrefix}-rule-input`}
              style={styles.input}
            />
            <Pressable accessibilityRole="button" accessibilityLabel="Load sensor incidents"
              accessibilityState={{ disabled: !canLoad }} disabled={!canLoad} onPress={load}
              testID={`${testIDPrefix}-load`}
              style={({ pressed }) => [styles.loadBtn, !canLoad && styles.disabled, pressed && styles.pressed]}>
              <Text style={styles.loadText}>Load</Text>
            </Pressable>
          </View>
          {!deviceId ? <Text style={styles.meta}>Choose a Raspberry Pi device.</Text> : null}
          {ruleInvalid ? <Text style={styles.metaWarn} testID={`${testIDPrefix}-rule-invalid`}>This rule key is not valid. Check the configured key.</Text> : null}
          {committed ? <Text style={styles.meta}>Showing rule: {committed.ruleKey}</Text> : null}
        </View>
      )}

      {committed ? (
        <>
          <SensorStateNotice state={list.state} message={list.message}
            onRetry={() => void list.refresh()} testID={`${testIDPrefix}-state`} />
          {list.stale && list.state !== 'stale' ? (
            <Text style={styles.metaWarn}>Data may be out of date. Last updated {formatSensorIncidentTime(list.updatedAt || null)}.</Text>
          ) : null}
          {list.records.map(inc => (
            <Pressable key={inc.id} accessibilityRole="button"
              accessibilityLabel={`Sensor incident ${inc.status}, activated ${formatSensorIncidentTime(inc.activatedAtMs)}. Open details.`}
              onPress={() => open(inc)} testID={`${testIDPrefix}-item-${inc.id}`}
              style={({ pressed }) => [styles.item, pressed && styles.pressed]}>
              <View style={styles.itemTop}>
                <Text style={styles.itemTitle} numberOfLines={1}>Sensor incident · {inc.ruleKey}</Text>
                <SensorStatusPill status={inc.status} />
              </View>
              <Text style={styles.meta}>Activated {formatSensorIncidentTime(inc.activatedAtMs)}</Text>
              <Text style={styles.meta}>Last event {formatSensorIncidentTime(inc.lastEventAtMs)}</Text>
              <Text style={styles.meta}>Source: {inc.source} · Severity: {severityLabel()}</Text>
            </Pressable>
          ))}
          {(prevCursors.length > 0 || list.nextCursor) ? (
            <View style={styles.pager}>
              <Pressable accessibilityRole="button" accessibilityLabel="Previous page of sensor incidents"
                disabled={prevCursors.length === 0 || pageLocked}
                onPress={() => { if (pageLocked) return; const s = [...prevCursors]; const p = s.pop() ?? null; setPrevCursors(s); setCursor(p); }}
                testID={`${testIDPrefix}-prev`} style={[styles.pageBtn, (prevCursors.length === 0 || pageLocked) && styles.disabled]}>
                <Text style={styles.link}>Previous</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="Next page of sensor incidents"
                disabled={!list.nextCursor || pageLocked}
                onPress={() => { if (!list.nextCursor || pageLocked) return; setPrevCursors([...prevCursors, cursor]); setCursor(list.nextCursor); }}
                testID={`${testIDPrefix}-next`} style={[styles.pageBtn, (!list.nextCursor || pageLocked) && styles.disabled]}>
                <Text style={styles.link}>Next</Text>
              </Pressable>
            </View>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderColor: sedad.line, borderRadius: radius.control, padding: spacing[3], gap: spacing[2], backgroundColor: sedad.white },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  eyebrow: { color: sedad.blue, fontSize: 8, fontWeight: '600', letterSpacing: 1.4 },
  title: { color: sedad.ink, fontSize: 14, fontWeight: '600' },
  caption: { color: sedad.muted, fontSize: 10 },
  engine: { backgroundColor: sedad.wash, borderRadius: 9, padding: spacing[2], gap: 2 },
  meta: { color: sedad.muted, fontSize: 10 },
  metaWarn: { color: sedad.warning, fontSize: 10 },
  form: { gap: spacing[2] },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[1] },
  chip: { minHeight: 34, paddingHorizontal: spacing[3], justifyContent: 'center', borderRadius: 17, backgroundColor: sedad.wash, maxWidth: '100%' },
  chipSel: { backgroundColor: sedad.blue },
  chipText: { color: sedad.ink, fontSize: 11 },
  chipTextSel: { color: sedad.white, fontWeight: '600' },
  inputRow: { flexDirection: 'row', gap: spacing[2] },
  input: { flex: 1, minHeight: 40, borderWidth: 1, borderColor: sedad.line, borderRadius: 9, paddingHorizontal: spacing[3], color: sedad.ink, fontSize: 12 },
  loadBtn: { minHeight: 40, paddingHorizontal: spacing[4], borderRadius: 9, backgroundColor: sedad.blue, justifyContent: 'center' },
  loadText: { color: sedad.white, fontSize: 12, fontWeight: '600' },
  notice: { flexDirection: 'row', alignItems: 'center', gap: spacing[2], padding: spacing[2], borderRadius: 9, backgroundColor: sedad.wash },
  noticeWarn: { backgroundColor: sedad.warningBg },
  noticeText: { flex: 1, color: sedad.muted, fontSize: 10 },
  noticeTextWarn: { color: sedad.warning },
  link: { color: sedad.blue, fontSize: 11, fontWeight: '600' },
  iconBtn: { height: 36, width: 36, alignItems: 'center', justifyContent: 'center' },
  item: { borderTopWidth: 1, borderTopColor: sedad.line, paddingTop: spacing[2], gap: 2 },
  itemTop: { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  itemTitle: { flex: 1, color: sedad.ink, fontSize: 12, fontWeight: '600' },
  pill: { paddingHorizontal: spacing[2], paddingVertical: 4, borderRadius: 20 },
  pillDanger: { backgroundColor: sedad.dangerBg },
  pillWarn: { backgroundColor: sedad.warningBg },
  pillNeutral: { backgroundColor: sedad.wash },
  pillText: { fontSize: 9, fontWeight: '600' },
  pager: { flexDirection: 'row', justifyContent: 'space-between' },
  pageBtn: { minHeight: 36, justifyContent: 'center', paddingHorizontal: spacing[2] },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.65 },
});
