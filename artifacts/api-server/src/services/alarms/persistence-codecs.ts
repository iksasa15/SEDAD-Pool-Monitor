/** Pure storage DTO codecs. No SQL, I/O, clock reads, auth verification or initialization. */
import { policyErrors } from "./policy-validation";
import { ruleIdentity } from "./types";
import type { AlarmPolicy, Incident, RuleState, Transition } from "./types";
import { ALARM_POOL_SCOPE } from "./persistence-types";
import type {
  ActorProvenance, ApprovalActorSnapshot, CalibrationProposal, CalibrationSnapshot, CodecIssue,
  DecodeResult, DraftPolicyConfiguration, EvaluationEligibility, PolicyApproval,
  PolicyConfiguration, RuleContext, StoredApprovedPolicy, StoredDraftPolicy, StoredIncident,
  StoredRuleState, StoredTransition, DeepReadonly,
} from "./persistence-types";

type ObjectData = Record<string, unknown>;
class Invalid extends Error {
  constructor(readonly issue: CodecIssue) { super(issue.message); }
}
function reject(path: string, kind: CodecIssue["kind"], message: string): never {
  throw new Invalid({ path, kind, message });
}
function freeze<T>(value: T): DeepReadonly<T> {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value as DeepReadonly<T>;
}
function decode<T>(operation: () => T): DecodeResult<T> {
  try { return Object.freeze({ ok: true as const, value: freeze(operation()) }); }
  catch (error) {
    const issues: CodecIssue[] = [error instanceof Invalid ? error.issue :
      { path: "$", kind: "shape", message: "Unsupported stored data shape." }];
    return Object.freeze({ ok: false as const, issues: freeze(issues) });
  }
}
function object(value: unknown, path: string, required: readonly string[], optional: readonly string[] = []): ObjectData {
  if (value === null || typeof value !== "object" ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    reject(path, "shape", "Expected a plain object.");
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).some(key => typeof key !== "string" ||
      ![...required, ...optional].includes(key)) ||
      Object.values(descriptors).some(d => !("value" in d)))
    reject(path, "shape", "Unknown fields or accessors are not allowed.");
  for (const key of required) if (!Object.hasOwn(value, key))
    reject(`${path}.${key}`, "shape", "Required field is missing.");
  return value as ObjectData;
}
function text(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.length || value.trim() !== value || /[\u0000-\u001f]/.test(value))
    reject(path, "shape", "Expected a nonempty, unpadded string.");
  return value;
}
function choice<T extends string>(value: unknown, choices: readonly T[], path: string): T {
  if (typeof value !== "string" || !choices.includes(value as T))
    reject(path, "shape", "Unsupported value.");
  return value as T;
}
function finite(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    reject(path, "range", "Expected a finite number.");
  return value;
}
function integer(value: unknown, path: string, min = 0): number {
  const n = finite(value, path);
  if (!Number.isSafeInteger(n) || n < min) reject(path, "range", "Integer is outside the supported range.");
  return n;
}
function list(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || Reflect.ownKeys(value).length !== value.length + 1 ||
      Object.values(Object.getOwnPropertyDescriptors(value)).some(d => !("value" in d)))
    reject(path, "shape", "Expected a dense string array.");
  const result = Array.from(value, (v, i) => text(v, `${path}[${i}]`));
  if (new Set(result).size !== result.length) reject(path, "invariant", "Duplicate entries are not allowed.");
  return result;
}
function version(value: unknown, path: string): 1 {
  if (value !== 1) reject(path, "version", "Unsupported storage schema version.");
  return 1;
}
function digest(value: unknown, path: string): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value))
    reject(path, "shape", "Expected a lowercase SHA-256 digest.");
  return value;
}

/** PostgreSQL bigint strings/bigints must not be rounded through Number first. */
export function decodePostgresBigint(value: unknown, minimum = 0): DecodeResult<number> {
  return decode(() => {
    integer(minimum, "$.minimum", -Number.MAX_SAFE_INTEGER);
    let n: bigint;
    if (typeof value === "bigint") n = value;
    else if (typeof value === "number") n = BigInt(integer(value, "$", minimum));
    else if (typeof value === "string" && value.length <= 17 && /^-?(0|[1-9][0-9]*)$/.test(value)) {
      n = BigInt(value);
      if (n.toString() !== value) reject("$", "shape", "Noncanonical integer text.");
    } else reject("$", "shape", "Expected a canonical integer.");
    if (n < BigInt(minimum) || n > BigInt(Number.MAX_SAFE_INTEGER))
      reject("$", "range", "Integer cannot be represented safely.");
    return Number(n);
  });
}

// Shared technical domain, not a sensor policy: Gregorian AD 0001..9999 in UTC.
// All accepted forms must round-trip through a four-digit ISO UTC string.
const MIN_TIMESTAMP_MS = Date.parse("0001-01-01T00:00:00.000Z");
const MAX_TIMESTAMP_MS = Date.parse("9999-12-31T23:59:59.999Z");
function timestamp(value: unknown, path: string): number {
  let n: number;
  if (value instanceof Date) n = Date.prototype.getTime.call(value);
  else if (typeof value === "number") n = value;
  else if (typeof value === "string") {
    // PG text or ISO, explicit timezone only. Never truncate sub-millisecond evidence.
    const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(value);
    if (!m) reject(path, "shape", "Timestamp requires an explicit timezone.");
    const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > days[month - 1] ||
        hour > 23 || minute > 59 || second > 59)
      reject(path, "range", "Invalid calendar timestamp.");
    const fraction = (m[7] ?? "").padEnd(6, "0");
    if (fraction.slice(3) !== "000") reject(path, "range", "Sub-millisecond precision is unsupported.");
    let zone = m[8];
    if (zone !== "Z") {
      const digits = zone.slice(1).replace(":", "").padEnd(4, "0");
      if (Number(digits.slice(0, 2)) > 23 || Number(digits.slice(2)) > 59)
        reject(path, "range", "Invalid timezone offset.");
      zone = `${zone[0]}${digits.slice(0, 2)}:${digits.slice(2)}`;
    }
    n = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${fraction.slice(0, 3)}${zone}`);
  } else reject(path, "shape", "Expected an epoch millisecond, Date or zoned timestamp.");
  if (!Number.isSafeInteger(n) || n < MIN_TIMESTAMP_MS || n > MAX_TIMESTAMP_MS)
    reject(path, "range", "Timestamp is outside the supported millisecond range.");
  return n;
}
export function decodePostgresTimestamp(value: unknown): DecodeResult<number> {
  return decode(() => timestamp(value, "$"));
}
/**
 * Immutable canonical UTC text; accepts the SAME validated forms as the decoder.
 * Future adapters MUST preserve source precision (e.g. SQL text / millisecond
 * columns) before constructing a JS Date. A Date cannot reveal discarded micros.
 */
export function encodePostgresTimestamp(value: unknown): DecodeResult<string> {
  return decode(() => new Date(timestamp(value, "$")).toISOString());
}
function nullableTime(value: unknown, path: string): number | null {
  return value === null ? null : timestamp(value, path);
}
function context(value: unknown, path: string): RuleContext {
  const o = object(value, path, ["environment", "poolScope", "deviceId", "ruleKey"]);
  if (o.poolScope !== ALARM_POOL_SCOPE) reject(path, "scope", "Unsupported pool scope.");
  return { environment: choice(o.environment, ["development", "production"], path),
    poolScope: ALARM_POOL_SCOPE, deviceId: text(o.deviceId, path), ruleKey: text(o.ruleKey, path) };
}
function boundContext(value: unknown, expected: RuleContext, path = "$.context"): RuleContext {
  const result = context(value, path), trusted = context(expected, "$.expectedContext");
  if (Object.keys(result).some(key => result[key as keyof RuleContext] !== trusted[key as keyof RuleContext]))
    reject(path, "scope", "Record does not match the expected rule context.");
  return result;
}
function actor(value: unknown, environment: RuleContext["environment"], path: string, approval = false): ActorProvenance {
  const keys = ["environment", "issuer", "subject", "internalUserId"];
  const o = object(value, path, approval ? [...keys, "roleAtApproval"] : keys);
  if (o.environment !== environment) reject(path, "scope", "Actor environment does not match.");
  const issuer = text(o.issuer, `${path}.issuer`);
  const url = new URL(issuer);
  if (url.protocol !== "https:" || url.origin !== issuer || url.username || url.password)
    reject(path, "shape", "Issuer must be a credential-free HTTPS origin.");
  return { environment, issuer, subject: text(o.subject, path), internalUserId: text(o.internalUserId, path),
    ...(approval ? { roleAtApproval: text(o.roleAtApproval, path) } : {}) };
}

const proposalKeys = ["id", "deviceId", "installationId", "inputField", "inputUnit", "outputUnit",
  "scale", "offset", "inputMin", "inputMax", "uncertaintyMetres", "expiresAt"] as const;
function proposal(value: unknown, ctx: RuleContext, complete: boolean, path: string): ObjectData {
  const o = object(value, path, complete ? proposalKeys : [], complete ? [] : proposalKeys);
  const out: ObjectData = {};
  for (const key of proposalKeys) {
    if (!Object.hasOwn(o, key)) continue;
    const v = o[key], p = `${path}.${key}`;
    if (["id", "deviceId", "installationId"].includes(key)) out[key] = text(v, p);
    else if (key === "inputField") out[key] = choice(v, ["distance", "water_depth"], p);
    else if (key === "inputUnit") out[key] = choice(v, ["cm", "m"], p);
    else if (key === "outputUnit") out[key] = choice(v, ["m"], p);
    else if (key === "expiresAt") out[key] = timestamp(v, p);
    else out[key] = finite(v, p);
  }
  if (Object.hasOwn(out, "deviceId") && out.deviceId !== ctx.deviceId)
    reject(path, "scope", "Calibration belongs to another device.");
  if (out.scale === 0 || (typeof out.uncertaintyMetres === "number" && out.uncertaintyMetres < 0))
    reject(path, "range", "Invalid calibration scale or uncertainty.");
  if (typeof out.inputMin === "number" && typeof out.inputMax === "number" && out.inputMin >= out.inputMax)
    reject(path, "invariant", "Calibration input range is reversed or empty.");
  return out;
}
const configKeys = ["metric", "kind", "severity", "unit", "direction", "trip", "recover",
  "triggerDurationMs", "triggerSamples", "recoveryDurationMs", "recoverySamples",
  "maxSampleGapMs", "validDiagnostics", "faultDiagnostics", "calibrationProposal"] as const;
function configuration(value: unknown, ctx: RuleContext, complete: boolean): ObjectData {
  const o = object(value, "$.config", complete ? configKeys : [], complete ? [] : configKeys);
  const out: ObjectData = {};
  for (const key of configKeys) {
    if (!Object.hasOwn(o, key)) continue;
    const v = o[key], p = `$.config.${key}`;
    switch (key) {
      case "metric": out[key] = choice(v, ["temperature", "tds", "water-level"], p); break;
      case "kind": out[key] = choice(v, ["threshold", "sensor-fault", "stale", "missing"], p); break;
      case "severity": out[key] = choice(v, ["Warning", "Danger"], p); break;
      case "unit": out[key] = choice(v, ["°C", "ppm", "m"], p); break;
      case "direction": out[key] = v === null ? null : choice(v, ["high", "low"], p); break;
      case "trip": case "recover": out[key] = v === null ? null : finite(v, p); break;
      case "validDiagnostics": case "faultDiagnostics": out[key] = list(v, p); break;
      case "calibrationProposal": out[key] = v === null ? null : proposal(v, ctx, complete, p); break;
      default: out[key] = integer(v, p, ["triggerSamples", "recoverySamples", "maxSampleGapMs"].includes(key) ? 1 : 0);
    }
  }
  return out;
}
const policyKeys = ["schemaVersion", "context", "policyId", "revision", "rowVersion", "createdAt",
  "createdActor", "approvalState", "config", "calibrationSnapshot", "approval"] as const;
function policyBase(input: unknown, expected: RuleContext) {
  const o = object(input, "$", policyKeys);
  const ctx = boundContext(o.context, expected);
  return { o, base: { schemaVersion: version(o.schemaVersion, "$.schemaVersion"), context: ctx,
    policyId: text(o.policyId, "$.policyId"), revision: integer(o.revision, "$.revision", 1),
    rowVersion: integer(o.rowVersion, "$.rowVersion", 1), createdAt: timestamp(o.createdAt, "$.createdAt"),
    createdActor: actor(o.createdActor, ctx.environment, "$.createdActor") } };
}
export function decodeDraftPolicy(input: unknown, expected: RuleContext): DecodeResult<StoredDraftPolicy> {
  return decode(() => {
    const { o, base } = policyBase(input, expected);
    if (o.approvalState !== "Draft" || o.approval !== null || o.calibrationSnapshot !== null)
      reject("$", "invariant", "Draft cannot contain final approval or calibration approval.");
    return { ...base, approvalState: "Draft", config: configuration(o.config, base.context, false) as DraftPolicyConfiguration,
      calibrationSnapshot: null, approval: null };
  });
}
function approval(value: unknown, ctx: RuleContext): PolicyApproval {
  const o = object(value, "$.approval", ["actor", "approvedAt", "reference", "contentDigest"]);
  return { actor: actor(o.actor, ctx.environment, "$.approval.actor", true) as ApprovalActorSnapshot,
    approvedAt: timestamp(o.approvedAt, "$.approval.approvedAt"),
    reference: text(o.reference, "$.approval.reference"), contentDigest: digest(o.contentDigest, "$.approval.contentDigest") };
}
function snapshot(value: unknown, config: PolicyConfiguration, ctx: RuleContext, approved: PolicyApproval): CalibrationSnapshot | null {
  if (config.calibrationProposal === null) {
    if (value !== null) reject("$.calibrationSnapshot", "invariant", "Unexpected calibration snapshot.");
    return null;
  }
  const o = object(value, "$.calibrationSnapshot",
    [...proposalKeys, "schemaVersion", "approvedBy", "approvedAt", "approvalActor", "approvalReference"]);
  version(o.schemaVersion, "$.calibrationSnapshot.schemaVersion");
  const raw = Object.fromEntries(proposalKeys.map(key => [key, o[key]]));
  const proposed = proposal(raw, ctx, true, "$.calibrationSnapshot") as unknown as CalibrationProposal;
  if (proposalKeys.some(key => proposed[key] !== config.calibrationProposal![key]))
    reject("$.calibrationSnapshot", "invariant", "Snapshot differs from the reviewed proposal.");
  const a = actor(o.approvalActor, ctx.environment, "$.calibrationSnapshot.approvalActor", true) as ApprovalActorSnapshot;
  if (Object.keys(a).some(key => a[key as keyof ApprovalActorSnapshot] !== approved.actor[key as keyof ApprovalActorSnapshot]) ||
      o.approvedBy !== a.internalUserId || timestamp(o.approvedAt, "$.calibrationSnapshot.approvedAt") !== approved.approvedAt ||
      o.approvalReference !== approved.reference)
    reject("$.calibrationSnapshot", "invariant", "Joint calibration approval provenance does not match.");
  return { ...proposed, schemaVersion: 1, approvedBy: a.internalUserId, approvedAt: approved.approvedAt,
    approvalActor: a, approvalReference: approved.reference };
}
function domainPolicy(stored: DeepReadonly<StoredApprovedPolicy>): AlarmPolicy {
  const { calibrationProposal: _proposal, ...config } = stored.config;
  return { ...config, validDiagnostics: [...config.validDiagnostics], faultDiagnostics: [...config.faultDiagnostics],
    id: stored.policyId, revision: stored.revision,
    poolScope: stored.context.poolScope, deviceId: stored.context.deviceId, ruleKey: stored.context.ruleKey,
    state: "Approved", approvedBy: stored.approval.actor.internalUserId,
    approvedAt: stored.approval.approvedAt,
    calibration: stored.calibrationSnapshot === null ? null : { ...stored.calibrationSnapshot } };
}
/**
 * Frozen storage-v1 invariants. Not the evolving policyErrors/current eligibility
 * validator. Changes to current operational rules must NOT invalidate v1 history.
 * New storage semantics require an explicit versioned decoder, not silent repair.
 */
function historicalPolicyV1Invariants(policy: StoredApprovedPolicy): void {
  const c = policy.config, calibration = policy.calibrationSnapshot;
  const units = { temperature: "°C", tds: "ppm", "water-level": "m" } as const;
  if (c.unit !== units[c.metric] || c.validDiagnostics.length === 0 ||
      c.validDiagnostics.some(value => c.faultDiagnostics.includes(value)))
    reject("$.config", "invariant", "Invalid v1 units or diagnostic mappings.");
  if (calibration && calibration.expiresAt <= policy.approval.approvedAt)
    reject("$.calibrationSnapshot", "invariant", "Calibration was expired at recorded approval.");
  if (c.kind === "threshold") {
    if (c.trip === null || c.recover === null || c.direction === null ||
        (c.direction === "high" ? c.recover >= c.trip : c.recover <= c.trip))
      reject("$.config", "invariant", "Invalid v1 threshold boundaries or hysteresis.");
    if (c.metric === "water-level" && calibration === null)
      reject("$.calibrationSnapshot", "invariant", "Water-level thresholds require an approved calibration.");
  }
}
function historicalPolicy(input: unknown, expected: RuleContext): StoredApprovedPolicy {
  const { o, base } = policyBase(input, expected);
  if (o.approvalState !== "Approved") reject("$", "invariant", "Expected an approved historical policy.");
  const approved = approval(o.approval, base.context);
  if (approved.approvedAt < base.createdAt) reject("$.approval", "invariant", "Approval predates creation.");
  const config = configuration(o.config, base.context, true) as unknown as PolicyConfiguration;
  const result: StoredApprovedPolicy = { ...base, approvalState: "Approved", config, approval: approved,
    calibrationSnapshot: snapshot(o.calibrationSnapshot, config, base.context, approved) };
  historicalPolicyV1Invariants(result);
  return result;
}
export function decodeHistoricalPolicy(input: unknown, expected: RuleContext): DecodeResult<StoredApprovedPolicy> {
  return decode(() => historicalPolicy(input, expected));
}
/** Reports eligibility only. It neither authorizes approval nor enables the foundation. */
export function checkCurrentEvaluationEligibility(input: unknown, expected: RuleContext, now: unknown): EvaluationEligibility {
  const stored = decodeHistoricalPolicy(input, expected);
  if (!stored.ok) return { eligible: false, reason: "invalid-storage", issues: stored.issues };
  const clock = decodePostgresTimestamp(now);
  if (!clock.ok) return { eligible: false, reason: "not-currently-eligible", issues: clock.issues };
  const policy = domainPolicy(stored.value);
  if (policyErrors(policy, clock.value).length)
    return { eligible: false, reason: "not-currently-eligible",
      issues: [{ path: "$", kind: "eligibility", message: "Policy is not eligible at the supplied time." }] };
  return { eligible: true, policy: freeze(policy) };
}

function incidentRecord(input: unknown, expected: RuleContext): StoredIncident {
  const o = object(input, "$", ["schemaVersion", "context", "incident", "acknowledgedActor", "createdAt", "updatedAt"]);
  const ctx = boundContext(o.context, expected);
  const i = object(o.incident, "$.incident", ["id", "status", "activatedAt", "acknowledgedAt",
    "acknowledgedBy", "closedAt", "policyId", "policyRevision", "version", "lastEventAt"]);
  const incident: Incident = {
    id: text(i.id, "$.incident.id"),
    status: choice(i.status, ["Active", "Acknowledged", "Resolved", "False alarm"], "$.incident.status"),
    activatedAt: timestamp(i.activatedAt, "$.incident.activatedAt"),
    acknowledgedAt: nullableTime(i.acknowledgedAt, "$.incident.acknowledgedAt"),
    acknowledgedBy: i.acknowledgedBy === null ? null : text(i.acknowledgedBy, "$.incident.acknowledgedBy"),
    closedAt: nullableTime(i.closedAt, "$.incident.closedAt"),
    policyId: text(i.policyId, "$.incident.policyId"), policyRevision: integer(i.policyRevision, "$.incident.policyRevision", 1),
    version: integer(i.version, "$.incident.version", 1), lastEventAt: timestamp(i.lastEventAt, "$.incident.lastEventAt"),
  };
  const acknowledgedActor = o.acknowledgedActor === null ? null : actor(o.acknowledgedActor, ctx.environment, "$.acknowledgedActor");
  const open = incident.status === "Active" || incident.status === "Acknowledged";
  if ((incident.acknowledgedAt === null) !== (incident.acknowledgedBy === null) ||
      (incident.acknowledgedAt === null) !== (acknowledgedActor === null) ||
      (acknowledgedActor && acknowledgedActor.internalUserId !== incident.acknowledgedBy) ||
      (incident.status === "Acknowledged" && incident.acknowledgedAt === null) ||
      (incident.status === "Active" && incident.acknowledgedAt !== null) ||
      incident.version !== (incident.status === "Active" ? 1 :
        incident.status === "Acknowledged" || incident.acknowledgedAt === null ? 2 : 3) ||
      open !== (incident.closedAt === null) ||
      (incident.acknowledgedAt !== null && incident.acknowledgedAt < incident.activatedAt) ||
      (incident.closedAt !== null && incident.closedAt < (incident.acknowledgedAt ?? incident.activatedAt)) ||
      incident.lastEventAt < Math.max(incident.activatedAt, incident.acknowledgedAt ?? -Infinity, incident.closedAt ?? -Infinity))
    reject("$.incident", "invariant", "Inconsistent incident lifecycle metadata.");
  const createdAt = timestamp(o.createdAt, "$.createdAt"), updatedAt = timestamp(o.updatedAt, "$.updatedAt");
  if (createdAt < incident.activatedAt || updatedAt < Math.max(createdAt, incident.lastEventAt))
    reject("$", "invariant", "Inconsistent incident storage timestamps.");
  return { schemaVersion: version(o.schemaVersion, "$.schemaVersion"), context: ctx, incident,
    acknowledgedActor, createdAt, updatedAt };
}
export function decodeIncident(input: unknown, expected: RuleContext): DecodeResult<StoredIncident> {
  return decode(() => incidentRecord(input, expected));
}
export function decodeRuleState(input: unknown, expected: RuleContext): DecodeResult<StoredRuleState> {
  return decode(() => {
    const o = object(input, "$", ["schemaVersion", "context", "rowVersion", "updatedAt", "state", "latestIncidentId", "latestIncident"]);
    const ctx = boundContext(o.context, expected);
    const s = object(o.state, "$.state", ["key", "policyId", "policyRevision", "retiredPolicyIds",
      "lastSequence", "lastObservedAt", "breachSince", "breachSamples", "recoverySince", "recoverySamples", "condition"]);
    const state: Omit<RuleState, "incident"> = {
      key: text(s.key, "$.state.key"), policyId: text(s.policyId, "$.state.policyId"),
      policyRevision: integer(s.policyRevision, "$.state.policyRevision", 1),
      retiredPolicyIds: list(s.retiredPolicyIds, "$.state.retiredPolicyIds"),
      lastSequence: integer(s.lastSequence, "$.state.lastSequence", -1),
      lastObservedAt: nullableTime(s.lastObservedAt, "$.state.lastObservedAt"),
      breachSince: nullableTime(s.breachSince, "$.state.breachSince"),
      breachSamples: integer(s.breachSamples, "$.state.breachSamples"),
      recoverySince: nullableTime(s.recoverySince, "$.state.recoverySince"),
      recoverySamples: integer(s.recoverySamples, "$.state.recoverySamples"),
      condition: choice(s.condition, ["breach", "recovered", "hold", "unknown"], "$.state.condition"),
    };
    if (state.key !== ruleIdentity(ctx) || state.retiredPolicyIds.includes(state.policyId) ||
        (state.lastSequence === -1) !== (state.lastObservedAt === null))
      reject("$.state", "invariant", "Invalid rule identity, retired IDs or observation cursor.");
    for (const [since, count] of [[state.breachSince, state.breachSamples], [state.recoverySince, state.recoverySamples]]) {
      if ((since === null) !== (count === 0) ||
          (since !== null && (state.lastObservedAt === null || since > state.lastObservedAt)))
        reject("$.state", "invariant", "Invalid persistence window.");
    }
    if ((state.condition !== "breach" && state.breachSamples !== 0) ||
        (state.condition !== "recovered" && state.recoverySamples !== 0) ||
        (state.condition === "breach" && state.breachSamples === 0) ||
        (state.condition === "recovered" && state.recoverySamples === 0))
      reject("$.state", "invariant", "Counters contradict the stored condition.");
    const latestIncident = o.latestIncident === null ? null : incidentRecord(o.latestIncident, ctx);
    const latestIncidentId = o.latestIncidentId === null ? null : text(o.latestIncidentId, "$.latestIncidentId");
    if (latestIncidentId !== (latestIncident?.incident.id ?? null))
      reject("$.latestIncidentId", "invariant", "Latest incident reference is missing or mismatched.");
    if (latestIncident && (state.lastObservedAt === null ||
        state.lastObservedAt < latestIncident.incident.activatedAt))
      reject("$.state", "invariant", "Incident has no corresponding observation history.");
    if (latestIncident) {
      const origin = latestIncident.incident;
      if (origin.policyId === state.policyId ? origin.policyRevision > state.policyRevision
        : !state.retiredPolicyIds.includes(origin.policyId))
        reject("$.state", "invariant", "Incident policy lineage contradicts current policy history.");
      if (origin.lastEventAt < state.lastObservedAt!)
        reject("$.state", "invariant", "Incident event watermark precedes the latest observation.");
    }
    const updatedAt = timestamp(o.updatedAt, "$.updatedAt");
    if (updatedAt < Math.max(state.lastObservedAt ?? -Infinity, latestIncident?.updatedAt ?? -Infinity))
      reject("$.updatedAt", "invariant", "State timestamp precedes its evidence.");
    return { schemaVersion: version(o.schemaVersion, "$.schemaVersion"), context: ctx,
      rowVersion: integer(o.rowVersion, "$.rowVersion"), updatedAt, state, latestIncidentId, latestIncident };
  });
}
export function decodeTransition(input: unknown, expected: RuleContext): DecodeResult<StoredTransition> {
  return decode(() => {
    const o = object(input, "$", ["schemaVersion", "context", "id", "resultingVersion",
      "transition", "actor", "recordedAt", "idempotency"]);
    const ctx = boundContext(o.context, expected);
    const t = object(o.transition, "$.transition", ["incidentId", "from", "to", "at", "actorId", "reason", "observationId"]);
    const statuses = ["Active", "Acknowledged", "Resolved", "False alarm"] as const;
    const transition: Transition = {
      incidentId: text(t.incidentId, "$.transition.incidentId"),
      from: t.from === null ? null : choice(t.from, statuses, "$.transition.from"),
      to: choice(t.to, statuses, "$.transition.to"), at: timestamp(t.at, "$.transition.at"),
      actorId: t.actorId === null ? null : text(t.actorId, "$.transition.actorId"),
      reason: text(t.reason, "$.transition.reason"),
      observationId: t.observationId === null ? null : text(t.observationId, "$.transition.observationId"),
    };
    const allowed = transition.from === null ? transition.to === "Active"
      : transition.from === "Active" ? ["Acknowledged", "Resolved", "False alarm"].includes(transition.to)
        : transition.from === "Acknowledged" && ["Resolved", "False alarm"].includes(transition.to);
    const userAction = transition.to === "Acknowledged" || transition.to === "False alarm";
    const storedActor = o.actor === null ? null : actor(o.actor, ctx.environment, "$.actor");
    const resultingVersion = integer(o.resultingVersion, "$.resultingVersion", 1);
    const recordedAt = timestamp(o.recordedAt, "$.recordedAt");
    // V1 graph: null -> Active(1); Active -> Ack/closure(2); Ack -> closure(3).
    // No reopen, self-transition, or lifecycle-version bump for ordinary observations.
    if (!allowed || resultingVersion !== (transition.from === null ? 1 : transition.from === "Active" ? 2 : 3) ||
        transition.reason.length > 1000 || recordedAt < transition.at ||
        (userAction ? (!storedActor || transition.actorId !== storedActor.internalUserId || transition.observationId !== null)
          : (storedActor !== null || transition.actorId !== null || transition.observationId === null)))
      reject("$.transition", "invariant", "Invalid transition, provenance or timestamp.");
    let idempotency: StoredTransition["idempotency"] = null;
    if (o.idempotency !== null) {
      const key = object(o.idempotency, "$.idempotency", ["key", "requestFingerprint"]);
      if (!userAction) reject("$.idempotency", "invariant", "Unexpected system action key.");
      idempotency = { key: text(key.key, "$.idempotency.key"), requestFingerprint: digest(key.requestFingerprint, "$.idempotency.requestFingerprint") };
    }
    return { schemaVersion: version(o.schemaVersion, "$.schemaVersion"), context: ctx,
      id: text(o.id, "$.id"), resultingVersion, transition, actor: storedActor, recordedAt, idempotency };
  });
}
