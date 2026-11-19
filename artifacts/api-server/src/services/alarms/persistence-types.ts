/** Storage contracts only. No database, environment access or runtime wiring. */
import type { AlarmPolicy, Calibration, Incident, RuleState, Transition } from "./types";

export const PERSISTENCE_SCHEMA_VERSION = 1 as const;
export const ALARM_POOL_SCOPE = "sedad-existing-pool" as const;
export type AlarmEnvironment = "development" | "production";

export interface RuleContext {
  readonly environment: AlarmEnvironment;
  readonly poolScope: typeof ALARM_POOL_SCOPE;
  readonly deviceId: string;
  readonly ruleKey: string;
}

/** A stored identity snapshot is NOT evidence that a current request is authorized. */
export interface ActorProvenance {
  readonly environment: AlarmEnvironment;
  readonly issuer: string;
  readonly subject: string;
  readonly internalUserId: string;
}

declare const verifiedActor: unique symbol;
/** Only a future trusted auth adapter may construct this brand. No decoder does. */
export interface VerifiedActorProvenance extends ActorProvenance {
  readonly role: string;
  readonly [verifiedActor]: true;
}

export interface ApprovalActorSnapshot extends ActorProvenance {
  readonly roleAtApproval: string;
}

export const DEFAULT_APPROVAL_CAPABILITY = Object.freeze({
  allowed: false as const,
  reason: "approval-capability-not-configured" as const,
});
export type ApprovalCapability = typeof DEFAULT_APPROVAL_CAPABILITY;
export type ApprovalAuthorizer = (
  actor: VerifiedActorProvenance, context: RuleContext,
) => Promise<ApprovalCapability>;
/** No role, including Owner, is assigned a new safety-approval capability here. */
export const denyApproval: ApprovalAuthorizer = async () => DEFAULT_APPROVAL_CAPABILITY;

export type CalibrationProposal = Omit<Calibration, "approvedBy" | "approvedAt">;
export interface CalibrationSnapshot extends Calibration {
  readonly schemaVersion: 1;
  readonly approvalActor: ApprovalActorSnapshot;
  readonly approvalReference: string;
}

export type PolicyConfiguration = Pick<AlarmPolicy,
  "metric" | "kind" | "severity" | "unit" | "direction" | "trip" | "recover" |
  "triggerDurationMs" | "triggerSamples" | "recoveryDurationMs" | "recoverySamples" |
  "maxSampleGapMs" | "validDiagnostics" | "faultDiagnostics"
> & { calibrationProposal: CalibrationProposal | null };
export type DraftPolicyConfiguration = Partial<Omit<PolicyConfiguration, "calibrationProposal">> & {
  calibrationProposal?: Partial<CalibrationProposal> | null;
};

export interface PolicyApproval {
  readonly actor: ApprovalActorSnapshot;
  readonly approvedAt: number;
  readonly reference: string;
  /** Canonical SHA-256 format only. Computing/verifying content binding is Phase 2. */
  readonly contentDigest: string;
}

interface PolicyEnvelope {
  readonly schemaVersion: 1;
  readonly context: RuleContext;
  readonly policyId: string;
  readonly revision: number;
  readonly rowVersion: number;
  readonly createdAt: number;
  readonly createdActor: ActorProvenance;
}
export interface StoredDraftPolicy extends PolicyEnvelope {
  readonly approvalState: "Draft";
  readonly config: DraftPolicyConfiguration;
  readonly calibrationSnapshot: null;
  readonly approval: null;
}
export interface StoredApprovedPolicy extends PolicyEnvelope {
  readonly approvalState: "Approved";
  readonly config: PolicyConfiguration;
  readonly calibrationSnapshot: CalibrationSnapshot | null;
  readonly approval: PolicyApproval;
}
export type StoredPolicy = StoredDraftPolicy | StoredApprovedPolicy;

export interface StoredIncident {
  readonly schemaVersion: 1;
  readonly context: RuleContext;
  /** V1 lifecycle: Active=1, Acknowledged=2, direct closure=2, acknowledged closure=3.
   * Ordinary observations do not increment this lifecycle version. No reopen/self-loop.
   */
  readonly incident: Incident;
  readonly acknowledgedActor: ActorProvenance | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}
/** Hydrated read DTO: the future adapter joins latestIncident in the SAME context. */
export interface StoredRuleState {
  readonly schemaVersion: 1;
  readonly context: RuleContext;
  readonly rowVersion: number;
  readonly updatedAt: number;
  readonly state: Omit<RuleState, "incident">;
  readonly latestIncidentId: string | null;
  readonly latestIncident: StoredIncident | null;
}
export interface StoredTransition {
  readonly schemaVersion: 1;
  readonly context: RuleContext;
  readonly id: string;
  readonly resultingVersion: number;
  readonly transition: Transition;
  readonly actor: ActorProvenance | null;
  readonly recordedAt: number;
  readonly idempotency: { readonly key: string; readonly requestFingerprint: string } | null;
}

export interface ExpectedVersions {
  /** Explicit bootstrap intent is different from malformed/missing existing state. */
  readonly state: { readonly kind: "new" } | { readonly kind: "existing"; readonly rowVersion: number };
  readonly incidentVersion: number | null;
}
export interface PolicyReference { readonly policyId: string; readonly revision: number }

/** Decoded data is deeply immutable; the Stored* DTOs remain usable as write candidates. */
export type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;

export type PersistenceErrorCode =
  "INVALID_STORAGE_DATA" | "VERSION_CONFLICT" | "SCOPE_MISMATCH" | "APPROVAL_DENIED" | "NOT_FOUND" |
  "TRANSACTION_CLOSED";
const errorMessages: Record<PersistenceErrorCode, string> = {
  INVALID_STORAGE_DATA: "Stored alarm data is invalid or unavailable.",
  VERSION_CONFLICT: "Alarm data changed; reload before retrying.",
  SCOPE_MISMATCH: "Alarm context does not match the authorized context.",
  APPROVAL_DENIED: "Safety approval capability is not configured.",
  NOT_FOUND: "The scoped alarm record was not found.",
  TRANSACTION_CLOSED: "The alarm transaction is no longer active.",
};
export class AlarmPersistenceError extends Error {
  constructor(readonly code: PersistenceErrorCode) {
    super(errorMessages[code]);
    this.name = "AlarmPersistenceError";
  }
}
export class AlarmVersionConflict extends AlarmPersistenceError {
  constructor(readonly expected: ExpectedVersions) {
    super("VERSION_CONFLICT");
    this.name = "AlarmVersionConflict";
  }
}

export interface CodecIssue {
  readonly path: string;
  readonly kind: "shape" | "range" | "scope" | "version" | "invariant" | "eligibility";
  /** Never contains the offending value or arbitrary exception text. */
  readonly message: string;
}
export type DecodeResult<T> =
  { readonly ok: true; readonly value: DeepReadonly<T> } |
  { readonly ok: false; readonly issues: readonly CodecIssue[] };
export type EvaluationEligibility =
  { readonly eligible: true; readonly policy: DeepReadonly<AlarmPolicy> } |
  { readonly eligible: false; readonly reason: "invalid-storage" | "not-currently-eligible";
    readonly issues: readonly CodecIssue[] };
