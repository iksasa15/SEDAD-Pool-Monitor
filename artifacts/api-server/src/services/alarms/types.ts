/** Pure foundation types. No database, environment, hardware or notification I/O. */
export type Quality = "Valid" | "Fault" | "Unknown" | "Stale" | "Missing";
export type Condition = "breach" | "recovered" | "hold" | "unknown";
export type IncidentStatus = "Active" | "Acknowledged" | "Resolved" | "False alarm";
export type Metric = "temperature" | "tds" | "water-level";
export type RuleKind = "threshold" | "sensor-fault" | "stale" | "missing";

export interface Calibration {
  id: string;
  deviceId: string;
  installationId: string;
  inputField: "distance" | "water_depth";
  inputUnit: "cm" | "m";
  outputUnit: "m";
  /** Approved affine mapping only: level metres = raw * scale + offset. */
  scale: number;
  offset: number;
  inputMin: number;
  inputMax: number;
  uncertaintyMetres: number;
  approvedBy: string;
  approvedAt: number;
  expiresAt: number;
}

export interface AlarmPolicy {
  id: string;
  revision: number;
  poolScope: string;
  deviceId: string;
  ruleKey: string;
  state: "Draft" | "Approved";
  approvedBy: string | null;
  approvedAt: number | null;
  metric: Metric;
  kind: RuleKind;
  severity: "Warning" | "Danger";
  unit: "°C" | "ppm" | "m";
  direction: "high" | "low" | null;
  /** Trip and recovery boundaries are inclusive. No default values. */
  trip: number | null;
  recover: number | null;
  triggerDurationMs: number;
  triggerSamples: number;
  recoveryDurationMs: number;
  recoverySamples: number;
  maxSampleGapMs: number;
  validDiagnostics: string[];
  faultDiagnostics: string[];
  calibration: Calibration | null;
}

export interface Observation {
  id: string;
  /** Server observation order; must be monotonic per device when persisted. */
  sequence: number;
  at: number;
  quality: Quality;
  value: number | null;
  unavailableReason?: "invalid-policy";
}

export interface Incident {
  id: string;
  status: IncidentStatus;
  activatedAt: number;
  acknowledgedAt: number | null;
  acknowledgedBy: string | null;
  closedAt: number | null;
  policyId: string;
  policyRevision: number;
  version: number;
  /** Latest accepted observation or lifecycle action; timestamps cannot move backwards. */
  lastEventAt: number;
}

export interface RuleState {
  /** Stable scope/device/rule key: policy revisions are NOT part of this key. */
  key: string;
  policyId: string;
  policyRevision: number;
  /** Replacement is one-way. Returning to a retired ID requires separate reconciliation. */
  retiredPolicyIds: string[];
  lastSequence: number;
  lastObservedAt: number | null;
  breachSince: number | null;
  breachSamples: number;
  recoverySince: number | null;
  recoverySamples: number;
  incident: Incident | null;
  condition: Condition;
}

export interface Transition {
  incidentId: string;
  from: IncidentStatus | null;
  to: IncidentStatus;
  at: number;
  actorId: string | null;
  reason: string;
  observationId: string | null;
}

export interface Evaluation {
  state: RuleState;
  transition: Transition | null;
  ignored: boolean;
  unavailableReason: "invalid-policy" | "policy-rollback" | "retired-policy" | "state-unavailable" | null;
  errors?: string[];
}

export function ruleIdentity(policy: Pick<AlarmPolicy, "poolScope" | "deviceId" | "ruleKey">): string {
  return JSON.stringify([policy.poolScope, policy.deviceId, policy.ruleKey]);
}

export function initialRuleState(policy: AlarmPolicy): RuleState {
  return {
    key: ruleIdentity(policy), policyId: policy.id, policyRevision: policy.revision,
    retiredPolicyIds: [],
    lastSequence: -1, lastObservedAt: null,
    breachSince: null, breachSamples: 0,
    recoverySince: null, recoverySamples: 0,
    incident: null, condition: "unknown",
  };
}

export function isOpen(incident: Incident | null): boolean {
  return incident?.status === "Active" || incident?.status === "Acknowledged";
}
