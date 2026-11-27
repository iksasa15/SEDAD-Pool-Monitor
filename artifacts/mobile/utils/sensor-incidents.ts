import type {
  SensorIncident, SensorIncidentActionInput, SensorIncidentActionReceipt,
  SensorIncidentDetails, SensorIncidentHistoryPage, SensorIncidentPage,
  SensorIncidentTransition,
} from '@workspace/api-client-react';

export type SensorIncidentScope = { deviceId: string; ruleKey: string };
export type SensorQueryState = 'unconfigured' | 'loading' | 'ready' | 'empty'
  | 'stale' | 'offline' | 'unauthorized' | 'unavailable' | 'error';

export class InvalidSensorIncidentResponse extends Error {
  constructor() { super('The sensor-incident response is invalid.'); }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new InvalidSensorIncidentResponse();
  return value as Record<string, unknown>;
}
function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new InvalidSensorIncidentResponse();
}
const integer = (value: unknown, min: number) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
const time = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value)
  && value >= Date.parse('0001-01-01T00:00:00Z')
  && value <= Date.parse('9999-12-31T23:59:59.999Z');
const statuses = ['Active', 'Acknowledged', 'Resolved', 'False alarm'];
function validText(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.trim() !== value
    || /[\u0000-\u001f]/u.test(value)) return false;
  try { encodeURIComponent(value); return true; } catch { return false; }
}

/** These are selectors, not authorization. The backend must validate every scope. */
export function validSensorSelector(value: unknown): value is string {
  return validText(value) && value.length <= 256 && !/[/\\?#]/u.test(value);
}
export function validSensorScope(scope: SensorIncidentScope | null): scope is SensorIncidentScope {
  return !!scope && validSensorSelector(scope.deviceId) && validSensorSelector(scope.ruleKey);
}

function incident(input: unknown, scope: SensorIncidentScope): SensorIncident {
  const v = record(input);
  requireValid(v.source === 'sensor-incident' && validSensorSelector(v.id)
    && v.deviceId === scope.deviceId && v.ruleKey === scope.ruleKey
    && statuses.includes(v.status as string) && integer(v.version, 1)
    && validText(v.policyId) && integer(v.policyRevision, 1)
    && time(v.activatedAtMs) && time(v.lastEventAtMs)
    && (v.lastEventAtMs as number) >= (v.activatedAtMs as number));
  const ack = v.acknowledgedAtMs;
  const closed = v.closedAtMs;
  requireValid((ack === null || (time(ack) && (ack as number) >= (v.activatedAtMs as number)
    && (ack as number) <= (v.lastEventAtMs as number)))
    && (closed === null || (time(closed) && (closed as number) >= ((ack ?? v.activatedAtMs) as number)
      && (closed as number) <= (v.lastEventAtMs as number))));
  requireValid(v.status === 'Active' ? ack === null && closed === null
    : v.status === 'Acknowledged' ? ack !== null && closed === null : closed !== null);
  return input as SensorIncident;
}
function cursor(value: unknown): asserts value is string | null {
  requireValid(value === null || validSensorSelector(value));
}
export function decodeSensorIncidentPage(input: unknown, scope: SensorIncidentScope): SensorIncidentPage {
  const v = record(input);
  requireValid(Array.isArray(v.records));
  const records = v.records.map(row => incident(row, scope));
  requireValid(new Set(records.map(row => row.id)).size === records.length);
  cursor(v.nextCursor);
  return { records, nextCursor: v.nextCursor };
}
export function decodeSensorIncidentDetails(
  input: unknown, scope: SensorIncidentScope, id: string,
): SensorIncidentDetails {
  const v = record(input);
  const row = incident(v.incident, scope);
  requireValid(row.id === id && (v.stateVersion === null || integer(v.stateVersion, 0)));
  return { incident: row, stateVersion: v.stateVersion as number | null };
}
function transition(input: unknown, id: string): SensorIncidentTransition {
  const v = record(input);
  const edge = `${String(v.fromStatus)}>${String(v.status)}`;
  requireValid(v.source === 'sensor-incident' && v.incidentId === id
    && validSensorSelector(v.id) && time(v.atMs) && integer(v.incidentVersion, 1)
    && typeof v.reason === 'string' && v.reason.trim().length > 0
    && v.reason.length <= 1000 && !/[\u0000-\u001f\u007f]/u.test(v.reason)
    && ['null>Active', 'Active>Acknowledged', 'Active>Resolved', 'Active>False alarm',
      'Acknowledged>Resolved', 'Acknowledged>False alarm'].includes(edge)
    && (v.fromStatus === null ? v.incidentVersion === 1 : (v.incidentVersion as number) > 1));
  return input as SensorIncidentTransition;
}
export function decodeSensorIncidentHistory(input: unknown, id: string): SensorIncidentHistoryPage {
  const v = record(input);
  requireValid(Array.isArray(v.records));
  const records = v.records.map(row => transition(row, id));
  requireValid(new Set(records.map(row => row.id)).size === records.length);
  cursor(v.nextCursor);
  return { records, nextCursor: v.nextCursor };
}
export function decodeSensorActionReceipt(
  input: unknown, id: string, request: SensorIncidentActionInput,
): SensorIncidentActionReceipt {
  const v = record(input);
  const receipt = transition(v.receipt, id);
  requireValid(v.idempotencyKey === request.idempotencyKey
    && receipt.incidentVersion === request.expectedIncidentVersion + 1
    && receipt.reason === request.reason
    && receipt.status === (request.action === 'acknowledge' ? 'Acknowledged' : 'False alarm'));
  return { receipt, idempotencyKey: request.idempotencyKey };
}

export function sensorError(error: unknown): { state: SensorQueryState; message: string; status: number } {
  const value = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  const status = typeof value.status === 'number' ? value.status : 0;
  const body = value.data && typeof value.data === 'object'
    ? value.data as Record<string, unknown> : {};
  if (status === 401) return { status, state: 'unauthorized', message: 'Sign in to view sensor incidents.' };
  if (status === 403) return { status, state: 'unauthorized', message: 'Sensor-incident access is not authorized.' };
  if (status === 503) return {
    status, state: 'unavailable',
    message: body.code === 'ALARM_STORAGE_NOT_CONFIGURED'
      ? 'Sensor incidents unavailable · ALARM_STORAGE_NOT_CONFIGURED. Alarm storage is not configured.'
      : 'Sensor incidents are temporarily unavailable (503).',
  };
  if (status === 404) return { status, state: 'unavailable', message: 'This device, configured rule or incident is not available in your authorized pool.' };
  if (status === 409) return { status, state: 'error', message: 'Conflict (409). Review the latest incident before making another request.' };
  if (error instanceof InvalidSensorIncidentResponse)
    return { status, state: 'error', message: 'Sensor-incident data could not be verified. Refresh before continuing.' };
  return { status, state: status ? 'error' : 'offline', message: status
    ? 'The sensor-incident request was rejected.' : 'Offline or unreachable. Sensor incidents could not be refreshed.' };
}

export function formatSensorIncidentTime(ms: number | null): string {
  if (!time(ms)) return 'Time unavailable';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Riyadh', year: 'numeric', month: 'short', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(new Date(ms!)) + ' · Asia/Riyadh';
}
/** No severity is supplied by the current DTO; never derive one from lifecycle or rule names. */
export function severityLabel(): string { return 'Unavailable · not supplied by API'; }
