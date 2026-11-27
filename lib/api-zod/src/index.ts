export * from "./generated/api";
export * from "./generated/types";
// Orval uses these names for both path validators and query-only TS models.
// Keep validators at their operation names; expose the query models as aliases.
export { ListSensorIncidentsParams, GetSensorIncidentHistoryParams } from "./generated/api";
export type {
  ListSensorIncidentsParams as SensorIncidentListQuery,
  GetSensorIncidentHistoryParams as SensorIncidentHistoryQuery,
} from "./generated/types";
