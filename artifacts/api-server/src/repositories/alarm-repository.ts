/** Injected contracts ONLY. No Drizzle imports, constructors, default store or connection. */
import type {
  ApprovalAuthorizer, ExpectedVersions, PolicyReference, RuleContext, StoredApprovedPolicy,
  StoredDraftPolicy, StoredIncident, StoredPolicy, StoredRuleState, StoredTransition, VerifiedActorProvenance,
} from "../services/alarms/persistence-types";

export interface PageRequest { readonly limit: number; readonly cursor: string | null }
export interface Page<T> { readonly records: readonly T[]; readonly nextCursor: string | null }

export interface PolicyApprovalCommand {
  readonly actor: VerifiedActorProvenance;
  readonly expectedRowVersion: number;
  readonly approvalReference: string;
  readonly reviewedContentDigest: string;
}

export interface AlarmPolicyTransaction {
  readonly context: RuleContext;
  getPolicy(reference: PolicyReference): Promise<StoredPolicy | null>;
  insertDraft(policy: StoredDraftPolicy, actor: VerifiedActorProvenance): Promise<void>;
  /**
   * Future implementation must consult the injected authorizer, derive actor/time,
   * bind approval to the reviewed content and freeze it. Current default DENIES.
   * Neither a decoded actor nor a caller-supplied approved envelope is sufficient.
   */
  approveDraft(reference: PolicyReference, command: PolicyApprovalCommand): Promise<StoredApprovedPolicy>;
}

export interface AtomicRuleWrite {
  readonly state: StoredRuleState;
  readonly incident: StoredIncident | null;
  readonly transition: StoredTransition | null;
}
export interface AlarmRuleTransaction {
  readonly context: RuleContext;
  loadState(): Promise<StoredRuleState | null>;
  getPolicy(reference: PolicyReference): Promise<StoredPolicy | null>;
  getIncident(id: string): Promise<StoredIncident | null>;
  findActionTransition(incidentId: string, idempotencyKey: string): Promise<StoredTransition | null>;
  /**
   * Validate same-context identity, expected versions and ordering; persist ALL
   * three parts atomically. No independent incident/history update is exposed.
   * Preserve a previous closed incident when it remains the ordering watermark.
   */
  writeAtomically(change: AtomicRuleWrite): Promise<void>;
}

export interface AlarmRepository {
  getPolicy(context: RuleContext, reference: PolicyReference): Promise<StoredPolicy | null>;
  getIncident(context: RuleContext, id: string): Promise<StoredIncident | null>;
  listIncidents(context: RuleContext, page: PageRequest): Promise<Page<StoredIncident>>;
  listTransitions(context: RuleContext, incidentId: string, page: PageRequest): Promise<Page<StoredTransition>>;
  /** Stable rule lock first; same transaction/connection throughout; rollback on error. */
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
