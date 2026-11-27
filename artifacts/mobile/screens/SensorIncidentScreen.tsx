import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useUserSession } from '@/context/UserSession';
import { usePoolMonitoringStatus } from '@/hooks/use-pool-monitoring-status';
import { AppScreen } from '@/components/AppScreen';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { SensorStateNotice, SensorStatusPill } from '@/components/SensorIncidentsPanel';
import { radius, sedad, spacing } from '@/constants/colors';
import {
  useSensorIncidentActions,
  useSensorIncidentDetails,
  useSensorIncidentHistory,
  type SensorIncidentScope,
} from '@/hooks/use-sensor-incidents';
import { formatSensorIncidentTime, severityLabel } from '@/utils/sensor-incidents';

type Props = { scope: SensorIncidentScope | null; incidentId: string | null };
type Action = 'acknowledge' | 'false-alarm';

const CONTROL_CHARS = /[\u0000-\u001F]/;

export function SensorIncidentScreen({ scope, incidentId }: Props) {
  const key = `${scope?.deviceId ?? ''}\u241F${scope?.ruleKey ?? ''}\u241F${incidentId ?? ''}`;
  return <SensorIncidentContent key={key} scope={scope} incidentId={incidentId} />;
}

function SensorIncidentContent({ scope, incidentId }: Props) {
  const session = useUserSession();
  const monitoring = usePoolMonitoringStatus(!!session);
  const details = useSensorIncidentDetails(scope, incidentId);
  const [cursor, setCursor] = useState<string | null>(null);
  const [prev, setPrev] = useState<Array<string | null>>([]);
  const history = useSensorIncidentHistory(scope, incidentId, cursor);
  const denied = details.state === 'unauthorized' || history.state === 'unauthorized';
  const actions = useSensorIncidentActions(scope, incidentId,
    denied ? { ...details, details: undefined, state: 'unauthorized' } : details);
  const [action, setAction] = useState<Action | null>(null);
  const [reason, setReason] = useState('');


  const incident = denied ? null : details.details?.incident ?? null;
  const status = incident?.status;
  const locked = actions.busy || actions.ambiguous || actions.blocked;
  const canAck = status === 'Active';
  const canFalse = status === 'Active' || status === 'Acknowledged';
  const trimmed = reason.trim();
  const hasControl = CONTROL_CHARS.test(reason);
  const historyLocked = history.isFetching || history.stale || !(history.state === 'ready' || history.state === 'empty');
  const canSubmit = !!action && !locked && !hasControl && trimmed.length > 0 && trimmed.length <= 1000
    && (action === 'acknowledge' ? canAck : canFalse);

  const submit = async () => {
    if (!action || !canSubmit) return;
    await actions.submit(action, trimmed);
  };

  return (
    <AppScreen backgroundColor={sedad.white}>
      <KeyboardAwareScrollViewCompat contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}
        bottomOffset={24}>
        <View style={styles.top}>
          <Pressable accessibilityRole="button" accessibilityLabel="Go back" testID="sensor-incident-back"
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
            style={({ pressed }) => [styles.back, pressed && styles.pressed]}>
            <Feather name="chevron-left" size={22} color={sedad.ink} />
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text style={styles.eyebrow}>SENSOR INCIDENT</Text>
            <Text style={styles.title}>Not a manual test alert</Text>
          </View>
        </View>

        <View style={styles.card} testID="sensor-incident-monitoring">
          <Text style={styles.cardTitle}>Pool assessment: {monitoring.assessment}</Text>
          <Text style={styles.meta}>{monitoring.message}</Text>
          {monitoring.info ? (
            <>
              <Text style={styles.meta}>Engine: {monitoring.info.engineState} · Scope: {monitoring.info.scope}</Text>
              {monitoring.info.reasons.map((r, i) => <Text key={`mreason-${i}`} style={styles.meta}>- {r}</Text>)}
            </>
          ) : null}
        </View>

        {!scope || !incidentId ? (
          <SensorStateNotice state="unconfigured" message="This incident link is missing its device, rule or incident." testID="sensor-incident-missing" />
        ) : (
          <>
            <SensorStateNotice state={details.state} message={details.message}
              onRetry={() => void details.refresh()} testID="sensor-incident-state" />
            {details.stale && details.state !== 'stale' ? (
              <Text style={styles.warn}>May be out of date. Updated {formatSensorIncidentTime(details.updatedAt || null)}.</Text>
            ) : null}

            {incident ? (
              <View style={styles.card} testID="sensor-incident-details">
                <View style={styles.row}>
                  <Text style={styles.cardTitle} numberOfLines={1}>{incident.ruleKey}</Text>
                  <SensorStatusPill status={incident.status} />
                </View>
                <Field label="Source" value={incident.source} />
                <Field label="Severity" value={severityLabel()} />
                <Field label="Device" value={incident.deviceId} />
                <Field label="Activated" value={formatSensorIncidentTime(incident.activatedAtMs)} />
                <Field label="Acknowledged" value={formatSensorIncidentTime(incident.acknowledgedAtMs)} />
                <Field label="Closed" value={formatSensorIncidentTime(incident.closedAtMs)} />
                <Field label="Last event" value={formatSensorIncidentTime(incident.lastEventAtMs)} />
                <Field label="Policy" value={`${incident.policyId} · rev ${incident.policyRevision}`} />
                <Field label="Version" value={`${incident.version}${details.details?.stateVersion == null ? ' · historical' : ''}`} />
                <View style={styles.row}>
                  <Pressable accessibilityRole="button" accessibilityLabel="Refresh incident" testID="sensor-incident-refresh"
                    disabled={details.isFetching} onPress={() => { void details.refresh(); void history.refresh(); }}
                    style={styles.linkBtn}>
                    {details.isFetching ? <ActivityIndicator size="small" color={sedad.blue} /> : <Text style={styles.link}>Refresh</Text>}
                  </Pressable>
                </View>
              </View>
            ) : null}

            {incident ? (
              <View style={styles.card} testID="sensor-incident-actions">
                <Text style={styles.section}>Respond</Text>
                <Text style={styles.meta}>The server checks action permission. Viewing an incident does not grant permission to respond.</Text>
                {actions.blocked ? <Text style={styles.warn}>Responses require fresh current details, connectivity and server authorization.</Text> : null}
                {!canFalse ? <Text style={styles.meta}>This incident is {incident.status}. No response is available.</Text> : (
                  <>
                    <View style={styles.row}>
                      {(['acknowledge', 'false-alarm'] as const).map(a => {
                        const allowed = a === 'acknowledge' ? canAck : canFalse;
                        const sel = action === a;
                        return (
                          <Pressable key={a} accessibilityRole="radio" accessibilityState={{ selected: sel, disabled: !allowed || locked }}
                            accessibilityLabel={a === 'acknowledge' ? 'Acknowledge' : 'Mark false alarm'}
                            disabled={!allowed || locked} onPress={() => setAction(a)} testID={`sensor-incident-choose-${a}`}
                            style={[styles.chip, sel && styles.chipSel, (!allowed || locked) && styles.disabled]}>
                            <Text style={[styles.chipText, sel && styles.chipTextSel]}>{a === 'acknowledge' ? 'Acknowledge' : 'False alarm'}</Text>
                          </Pressable>
                        );
                      })}
                    </View>
                    <TextInput value={reason} onChangeText={setReason} editable={!locked} multiline maxLength={1000} blurOnSubmit
                      placeholder="Reason (required)" placeholderTextColor={sedad.muted}
                      accessibilityLabel="Response reason" testID="sensor-incident-reason" style={styles.input} />
                    {hasControl ? (
                      <Text style={styles.warn} testID="sensor-incident-reason-invalid">
                        Reason cannot contain line breaks, tabs or other control characters.
                      </Text>
                    ) : null}
                    <Pressable accessibilityRole="button" accessibilityLabel="Submit response"
                      accessibilityState={{ disabled: !canSubmit, busy: actions.busy }} disabled={!canSubmit}
                      onPress={() => void submit()} testID="sensor-incident-submit"
                      style={({ pressed }) => [styles.primary, !canSubmit && styles.disabled, pressed && styles.pressed]}>
                      {actions.busy ? <ActivityIndicator size="small" color={sedad.white} /> : <Text style={styles.primaryText}>Submit</Text>}
                    </Pressable>
                  </>
                )}
                {actions.message ? <Text style={styles.warn} testID="sensor-incident-action-message">{actions.message}</Text> : null}
                {actions.ambiguous ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="Retry the same request" disabled={actions.busy}
                    onPress={() => void actions.retry()} testID="sensor-incident-retry-same" style={styles.linkBtn}>
                    <Text style={styles.link}>Retry same request</Text>
                  </Pressable>
                ) : null}
                {actions.conflict ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="Review latest incident" disabled={actions.busy}
                    onPress={() => void actions.reviewLatest()} testID="sensor-incident-review-latest" style={styles.linkBtn}>
                    <Text style={styles.link}>Review latest</Text>
                  </Pressable>
                ) : null}
                {actions.receipt ? (
                  <Text style={styles.meta} testID="sensor-incident-receipt">
                    Receipt: {actions.receipt.receipt.status} recorded {formatSensorIncidentTime(actions.receipt.receipt.atMs)}. Refresh to confirm current status.
                  </Text>
                ) : null}
              </View>
            ) : null}

            <View style={styles.card} testID="sensor-incident-history">
              <Text style={styles.section}>Transitions</Text>
              <SensorStateNotice state={history.state} message={history.message}
                onRetry={() => void history.refresh()} testID="sensor-incident-history-state" />
              {(denied ? [] : history.records).map(t => (
                <View key={t.id} style={styles.transition} testID={`sensor-transition-${t.id}`}>
                  <Text style={styles.cardTitle}>{t.fromStatus ? `${t.fromStatus} to ${t.status}` : t.status}</Text>
                  <Text style={styles.meta}>{formatSensorIncidentTime(t.atMs)} · v{t.incidentVersion}</Text>
                  <Text style={styles.body}>{t.reason}</Text>
                </View>
              ))}
              {(prev.length > 0 || history.nextCursor) ? (
                <View style={styles.row}>
                  <Pressable accessibilityRole="button" accessibilityLabel="Previous transitions" disabled={prev.length === 0 || historyLocked}
                    onPress={() => { if (historyLocked) return; const s = [...prev]; const p = s.pop() ?? null; setPrev(s); setCursor(p); }}
                    testID="sensor-history-prev" style={[styles.linkBtn, (prev.length === 0 || historyLocked) && styles.disabled]}>
                    <Text style={styles.link}>Previous</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityLabel="Next transitions" disabled={!history.nextCursor || historyLocked}
                    onPress={() => { if (!history.nextCursor || historyLocked) return; setPrev([...prev, cursor]); setCursor(history.nextCursor); }}
                    testID="sensor-history-next" style={[styles.linkBtn, (!history.nextCursor || historyLocked) && styles.disabled]}>
                    <Text style={styles.link}>Next</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          </>
        )}
      </KeyboardAwareScrollViewCompat>
    </AppScreen>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.field}>
      <Text style={styles.meta}>{label}</Text>
      <Text style={styles.value} numberOfLines={2}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: spacing[5], paddingTop: spacing[2], paddingBottom: spacing[6], gap: spacing[2] },
  top: { flexDirection: 'row', alignItems: 'center', gap: spacing[2], minHeight: 56 },
  back: { height: 44, width: 36, justifyContent: 'center' },
  eyebrow: { color: sedad.danger, fontSize: 8, fontWeight: '600', letterSpacing: 1.4 },
  title: { color: sedad.ink, fontSize: 20, fontWeight: '500', letterSpacing: -0.5 },
  card: { borderWidth: 1, borderColor: sedad.line, borderRadius: radius.control, padding: spacing[3], gap: spacing[2] },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing[2] },
  cardTitle: { flex: 1, color: sedad.ink, fontSize: 12, fontWeight: '600' },
  section: { color: sedad.ink, fontSize: 14, fontWeight: '600' },
  field: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing[3] },
  value: { flexShrink: 1, color: sedad.ink, fontSize: 11, textAlign: 'right' },
  meta: { color: sedad.muted, fontSize: 10 },
  body: { color: sedad.ink, fontSize: 11 },
  warn: { color: sedad.warning, fontSize: 10 },
  chip: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 9, backgroundColor: sedad.wash },
  chipSel: { backgroundColor: sedad.blue },
  chipText: { color: sedad.ink, fontSize: 11 },
  chipTextSel: { color: sedad.white, fontWeight: '600' },
  input: { minHeight: 72, borderWidth: 1, borderColor: sedad.line, borderRadius: 9, padding: spacing[3], color: sedad.ink, fontSize: 12, textAlignVertical: 'top' },
  primary: { minHeight: 44, borderRadius: 9, backgroundColor: sedad.blue, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: sedad.white, fontSize: 12, fontWeight: '600' },
  transition: { borderTopWidth: 1, borderTopColor: sedad.line, paddingTop: spacing[2], gap: 2 },
  linkBtn: { minHeight: 36, justifyContent: 'center', paddingHorizontal: spacing[1] },
  link: { color: sedad.blue, fontSize: 11, fontWeight: '600' },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.65 },
});
