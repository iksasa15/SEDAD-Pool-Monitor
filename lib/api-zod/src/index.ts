export * from "./generated/api";
export * from "./generated/types";
// Orval uses these names for both path validators and query-only TS models.
// Keep validators at their operation names; expose the query models as aliases.
export {
  ListSensorIncidentsParams, GetSensorIncidentHistoryParams,
  GetSafetyNetCommandParams, GetSafetyNetCommandHistoryParams,
} from "./generated/api";
export type {
  ListSensorIncidentsParams as SensorIncidentListQuery,
  GetSensorIncidentHistoryParams as SensorIncidentHistoryQuery,
  GetSafetyNetCommandParams as SafetyNetCommandQuery,
  GetSafetyNetCommandHistoryParams as SafetyNetCommandHistoryQuery,
} from "./generated/types";
