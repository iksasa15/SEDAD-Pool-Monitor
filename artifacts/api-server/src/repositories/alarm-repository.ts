/** Injected contracts ONLY. No Drizzle imports, constructors, default store or connection. */
import type {
  ApprovalAuthorizer, ExpectedVersions, PolicyReference, RuleContext, StoredApprovedPolicy,
  StoredDraftPolicy, StoredIncident, StoredPolicy, StoredRuleState, StoredTransition, VerifiedActorProvenance,
  DeepReadonly,
} from "../services/alarms/persistence-types";

export interface PageRequest { readonly limit: number; readonly cursor: string | null }
export interface Page<T> { readonly records: readonly DeepReadonly<T>[]; readonly nextCursor: string | null }

export interface PolicyApprovalCommand {
  readonly actor: VerifiedActorProvenance;
  readonly expectedRowVersion: number;
  readonly approvalReference: string;
  readonly reviewedContentDigest: string;
}

export interface AlarmPolicyTransaction {
  readonly context: RuleContext;
  /** null means genuinely absent; corrupt existing data throws INVALID_STORAGE_DATA. */
  getPolicy(reference: PolicyReference): Promise<DeepReadonly<StoredPolicy> | null>;
  /** Bind context/verified actor; derive creation provenance/time, never trust DTO claims. */
  insertDraft(policy: DeepReadonly<StoredDraftPolicy>, actor: VerifiedActorProvenance): Promise<void>;
  /**
   * Future implementation must consult the injected authorizer, derive actor/time,
   * bind approval to the reviewed content and freeze it. Current default DENIES.
   * Use an injected TRUSTED authorizer on every approval; deny if absent/denied.
   * Bind verified request identity to this context. Role names and decoded actor
   * snapshots are not identity verification or safety-approval permissions.
   */
  approveDraft(reference: PolicyReference, command: PolicyApprovalCommand): Promise<DeepReadonly<StoredApprovedPolicy>>;
}

/**
 * Candidate input, not proof of validation/atomicity. A future adapter MUST:
 * - decode every part in the locked context; enforce expected row/lifecycle versions;
 * - require incident = state.latestIncident (full snapshot and ID), when supplied;
 * - require transition.incidentId = incident.id, to = incident.status,
 *   resultingVersion = incident.version, at = incident.lastEventAt;
 * - compare from/version/time with locked prior data, never merely with the candidate;
 * - preserve policy lineage, retired IDs and monotonic observation/action watermarks;
 * - reject contradictory input without normalization; roll back ALL writes.
 *
 * state-only: no incident may be introduced, dropped or altered relative to the
 * locked prior snapshot; a genuinely new state has no latest incident.
 * incident-update: no lifecycle status/version change or new incident without a
 * transition. Ordinary observations may advance the incident event watermark.
 * incident-transition: append exactly one graph-consistent transition with the
 * next lifecycle version (activation 1, acknowledgment 2, direct closure 2,
 * closure after acknowledgment 3). Validate action idempotency/fingerprint
 * against committed history; no duplicate successful transition.
 */
export type AtomicRuleWrite = { readonly state: DeepReadonly<StoredRuleState> } & (
  { readonly kind: "state-only"; readonly incident: null; readonly transition: null } |
  { readonly kind: "incident-update"; readonly incident: DeepReadonly<StoredIncident>; readonly transition: null } |
  { readonly kind: "incident-transition"; readonly incident: DeepReadonly<StoredIncident>;
    readonly transition: DeepReadonly<StoredTransition> }
);
export type RuleStateLoad =
  { readonly kind: "missing" } |
  { readonly kind: "present"; readonly state: DeepReadonly<StoredRuleState> };

/**
 * Handles are scoped to ONE active callback/connection. Future implementations must
 * invalidate them on commit/rollback and reject escaped operations afterwards with
 * TRANSACTION_CLOSED. Await every operation; no nested/root-repository calls from a
 * callback and no async work allowed to outlive it. Interfaces do NOT enforce this.
 */
export interface AlarmRuleTransaction {
  readonly context: RuleContext;
  /**
   * missing is genuine absence ONLY, never a decode failure or database failure.
   * Corrupt data throws AlarmPersistenceError(INVALID_STORAGE_DATA), never null or
   * missing. A failed existence/version expectation throws AlarmVersionConflict
   * (VERSION_CONFLICT); it never bootstraps or repairs the existing record.
   */
  loadState(): Promise<RuleStateLoad>;
  getPolicy(reference: PolicyReference): Promise<DeepReadonly<StoredPolicy> | null>;
  getIncident(id: string): Promise<DeepReadonly<StoredIncident> | null>;
  findActionTransition(incidentId: string, idempotencyKey: string): Promise<DeepReadonly<StoredTransition> | null>;
  /**
   * Validate same-context identity, expected versions and ordering; persist ALL
   * three parts atomically. No independent incident/history update is exposed.
   * Preserve a previous closed incident when it remains the ordering watermark.
   */
  writeAtomically(change: AtomicRuleWrite): Promise<void>;
}

export interface AlarmRepository {
  /** All nullable reads reserve null for absence; invalid existing rows throw. */
  getPolicy(context: RuleContext, reference: PolicyReference): Promise<DeepReadonly<StoredPolicy> | null>;
  getIncident(context: RuleContext, id: string): Promise<DeepReadonly<StoredIncident> | null>;
  listIncidents(context: RuleContext, page: PageRequest): Promise<Page<StoredIncident>>;
  listTransitions(context: RuleContext, incidentId: string, page: PageRequest): Promise<Page<StoredTransition>>;
  /**
   * Stable rule lock first; same connection throughout; rollback on error. Check
   * expected existence/version against locked rows before work and at commit.
   * All transaction handles obey the lifetime rules above, including policy handles.
   * Atomicity, locking, uniqueness and CAS require implementation + database tests;
   * these signatures alone prove NONE of them.
   */
  withRuleTransaction<T>(context: RuleContext, expected: ExpectedVersions,
    work: (tx: AlarmRuleTransaction) => Promise<T>): Promise<T>;
  /** Policy approval never activates monitoring or changes rule state. */
  withPolicyTransaction<T>(context: RuleContext,
    work: (tx: AlarmPolicyTransaction) => Promise<T>): Promise<T>;
}

/** Mandatory future injection. This file does not instantiate any dependency. */
export interface AlarmRepositoryDependencies {
  readonly approvalAuthorizer: ApprovalAuthorizer;
  readonly now: () => number;
}
