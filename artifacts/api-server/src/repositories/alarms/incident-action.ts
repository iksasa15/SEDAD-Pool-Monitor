/** Storage-only action boundary. No session, database, environment or runtime wiring. */
import { createHash } from "node:crypto";
import type {
  ActorProvenance, DeepReadonly, RuleContext, StoredRuleState, StoredTransition,
  VerifiedActorProvenance,
} from "../../services/alarms/persistence-types";
import { actOnIncident, IncidentConflict } from "../../services/alarms/lifecycle";
import type { AtomicRuleWrite } from "../alarm-repository";
import { invalid, integer, text } from "./postgres-alarm-validation";

export interface IncidentActionRequest {
  readonly incidentId: string;
  readonly action: "acknowledge" | "false-alarm";
  readonly reason: string;
  readonly idempotencyKey: string;
  readonly expected: {
    readonly state: { readonly kind: "existing"; readonly rowVersion: number };
    readonly incidentVersion: number;
  };
}
/**
 * The append-only committed transition IS the immutable action receipt.
 * Never substitute a current incident snapshot or a regenerated response.
 */
export type IncidentActionReceipt = DeepReadonly<StoredTransition>;
/**
 * Trusted server injection only. Resolve the CURRENT verified session and pool/
 * device/action authorization on EVERY invocation, including receipt replays.
 * Authorize access/permission, not current lifecycle or expected versions:
 * those checks belong after receipt lookup on the non-replay path only.
 * Never construct the result from request JSON or stored actor snapshots.
 * Missing/denied/failed authorization cannot acquire a database connection.
 */
export type IncidentActionAuthorizer = (
  context: RuleContext, request: IncidentActionRequest,
) => Promise<VerifiedActorProvenance | null>;
export class AlarmIncidentActionError extends Error {
  constructor(readonly code: "ACTION_DENIED" | "ACTION_AUTH_UNAVAILABLE" |
    "IDEMPOTENCY_CONFLICT" | "ACTION_CONFLICT") {
    super({
      ACTION_DENIED: "This incident action is not authorized.",
      ACTION_AUTH_UNAVAILABLE: "Incident action authorization is unavailable.",
      IDEMPOTENCY_CONFLICT: "This action key belongs to a different request.",
      ACTION_CONFLICT: "The incident cannot accept this action.",
    }[code]);
    this.name = "AlarmIncidentActionError";
  }
}
function shape(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== "object" || Object.getPrototypeOf(input) !== Object.prototype ||
      Reflect.ownKeys(input).length !== keys.length ||
      keys.some(key => {
        const d = Object.getOwnPropertyDescriptor(input, key);
        return !d || !("value" in d);
      })) invalid();
  return input as Record<string, unknown>;
}
export function actionRequest(input: unknown): IncidentActionRequest {
  const r = shape(input, ["incidentId", "action", "reason", "idempotencyKey", "expected"]);
  const e = shape(r.expected, ["state", "incidentVersion"]);
  const s = shape(e.state, ["kind", "rowVersion"]);
  if (s.kind !== "existing" || !["acknowledge", "false-alarm"].includes(r.action as string)) invalid();
  text(r.incidentId); text(r.reason); text(r.idempotencyKey);
  integer(s.rowVersion); integer(e.incidentVersion, 1);
  if (r.reason.length > 1000) invalid();
  return Object.freeze({
    incidentId: r.incidentId, action: r.action as IncidentActionRequest["action"],
    reason: r.reason, idempotencyKey: r.idempotencyKey,
    expected: Object.freeze({ state: Object.freeze({ kind: "existing" as const,
      rowVersion: s.rowVersion }), incidentVersion: e.incidentVersion }),
  });
}
export type ActionActor = ActorProvenance & { readonly role: string };
/** Copy only whitelisted verified fields; do not retain mutable auth/session data. */
export function actionActor(input: VerifiedActorProvenance | null, c: RuleContext): ActionActor {
  try {
    if (!input || typeof input !== "object") invalid();
    const actor = Object.fromEntries(
      ["environment", "issuer", "subject", "internalUserId", "role"].map(key => {
        const d = Object.getOwnPropertyDescriptor(input, key);
        if (!d || !("value" in d)) invalid();
        return [key, d.value];
      }),
    );
    if (actor.environment !== c.environment) invalid();
    text(actor.issuer); text(actor.subject); text(actor.internalUserId); text(actor.role);
    const issuer = new URL(actor.issuer);
    if (issuer.protocol !== "https:" || issuer.origin !== actor.issuer ||
        issuer.username || issuer.password) invalid();
    return Object.freeze({ environment: c.environment, issuer: actor.issuer,
      subject: actor.subject, internalUserId: actor.internalUserId, role: actor.role });
  } catch { throw new AlarmIncidentActionError("ACTION_DENIED"); }
}
export function actionFingerprint(c: RuleContext, r: IncidentActionRequest, a: ActionActor): string {
  // Fixed, versioned field order. No client actor, timestamps, credentials or IDs
  // generated while executing the request are permitted in this canonical input.
  return createHash("sha256").update(JSON.stringify([
    "sedad.incident-action", 1, c.environment, c.poolScope, c.deviceId, c.ruleKey,
    r.incidentId, r.idempotencyKey, r.action, r.reason,
    r.expected.state.kind, r.expected.state.rowVersion, r.expected.incidentVersion,
    a.environment, a.issuer, a.subject, a.internalUserId, a.role,
  ])).digest("hex");
}
export function actionWrite(
  c: RuleContext, r: IncidentActionRequest, a: ActionActor,
  prior: DeepReadonly<StoredRuleState>, at: number, id: string, fingerprint: string,
): AtomicRuleWrite & { readonly kind: "incident-transition" } {
  const previous = prior.latestIncident!;
  let result: ReturnType<typeof actOnIncident>;
  try {
    result = actOnIncident({ ...previous.incident }, {
      type: r.action, actorId: a.internalUserId, at,
      expectedVersion: r.expected.incidentVersion, reason: r.reason,
    });
  } catch (error) {
    if (error instanceof IncidentConflict) throw new AlarmIncidentActionError("ACTION_CONFLICT");
    invalid();
  }
  // A distinct key cannot fabricate a self-transition/receipt for an existing ack.
  if (!result.transition) throw new AlarmIncidentActionError("ACTION_CONFLICT");
  const snapshot = { environment: a.environment, issuer: a.issuer,
    subject: a.subject, internalUserId: a.internalUserId };
  const incident = { ...previous, incident: result.incident, updatedAt: at,
    acknowledgedActor: r.action === "acknowledge" ? snapshot : previous.acknowledgedActor };
  const transition: StoredTransition = {
    schemaVersion: 1, context: c, id, resultingVersion: result.incident.version,
    transition: result.transition, actor: snapshot, recordedAt: at,
    idempotency: { key: r.idempotencyKey, requestFingerprint: fingerprint },
  };
  return { kind: "incident-transition", incident, transition,
    state: { ...prior, rowVersion: prior.rowVersion + 1, updatedAt: at, latestIncident: incident } };
}
