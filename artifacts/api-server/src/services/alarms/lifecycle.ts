import { isOpen } from "./types";
import type { Incident, Transition } from "./types";

export class IncidentConflict extends Error {}

/** Authorization belongs to the caller; actor must be the verified server principal. */
export function actOnIncident(
  incident: Incident,
  action: { type: "acknowledge" | "false-alarm"; actorId: string; at: number;
    expectedVersion: number; reason: string },
): { incident: Incident; transition: Transition | null } {
  if (!["acknowledge", "false-alarm"].includes(action.type) ||
      !action.actorId.trim() || !action.reason.trim() || action.reason.length > 1000 ||
      !Number.isFinite(incident.lastEventAt) || !Number.isFinite(action.at) || action.at < Math.max(
        incident.lastEventAt, incident.activatedAt, incident.acknowledgedAt ?? incident.activatedAt,
      ))
    throw new Error("A verified actor, bounded reason and valid timestamp are required.");
  if (incident.version !== action.expectedVersion) throw new IncidentConflict("Incident version changed.");
  if (action.type === "acknowledge" && incident.status === "Acknowledged")
    return { incident, transition: null };
  if (!isOpen(incident)) throw new IncidentConflict("Incident is already closed.");
  const next = action.type === "acknowledge" ? "Acknowledged" : "False alarm";
  return {
    incident: { ...incident, status: next, version: incident.version + 1, lastEventAt: action.at,
      ...(next === "Acknowledged"
        ? { acknowledgedAt: action.at, acknowledgedBy: action.actorId }
        : { closedAt: action.at }) },
    transition: { incidentId: incident.id, from: incident.status, to: next,
      at: action.at, actorId: action.actorId, reason: action.reason, observationId: null },
  };
}
