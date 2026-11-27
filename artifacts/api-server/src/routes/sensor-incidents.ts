import { Router, type IRouter, type RequestHandler, type ErrorRequestHandler } from "express";
import {
  ListSensorIncidentsParams, ListSensorIncidentsQueryParams, ListSensorIncidentsResponse,
  GetSensorIncidentParams, GetSensorIncidentResponse, GetSensorIncidentHistoryQueryParams,
  GetSensorIncidentHistoryResponse, ActOnSensorIncidentBody, ActOnSensorIncidentResponse,
} from "@workspace/api-zod";
import { SensorIncidentService, SensorIncidentServiceError, sensorIncidentError } from "../services/alarms/sensor-incidents";

export function createSensorIncidentRouter(service = new SensorIncidentService()): IRouter {
  const router = Router();
  const base = "/pool/devices/:deviceId/sensor-rules/:ruleKey/incidents";
  const route = (operation: "list" | "details" | "history" | "act"): RequestHandler =>
    async (req, res): Promise<void> => {
      try {
        const params = (operation === "list" ? ListSensorIncidentsParams : GetSensorIncidentParams).strict().safeParse(req.params);
        const query = (operation === "list" ? ListSensorIncidentsQueryParams :
          operation === "history" ? GetSensorIncidentHistoryQueryParams : null);
        const page = query?.strict().safeParse(req.query);
        const body = operation === "act" ? ActOnSensorIncidentBody.strict().safeParse(req.body) : null;
        if (!params.success || (page && !page.success) || (body && !body.success) ||
            (!query && Object.keys(req.query).length !== 0))
          throw new SensorIncidentServiceError(400, "BAD_REQUEST", "The sensor incident request is invalid.");
        const session = async () => res.locals.sensorIncidentAccess ?? null;
        const target = { deviceId: params.data.deviceId, ruleKey: params.data.ruleKey };
        const id = "incidentId" in params.data && typeof params.data.incidentId === "string"
          ? params.data.incidentId : "";
        const pagination = { limit: page?.success ? page.data.limit : 25,
          cursor: page?.success ? page.data.cursor ?? null : null };
        if (operation === "list")
          res.json(ListSensorIncidentsResponse.parse(await service.list(session, target, pagination)));
        else if (operation === "details")
          res.json(GetSensorIncidentResponse.parse(await service.details(session, target, id)));
        else if (operation === "history")
          res.json(GetSensorIncidentHistoryResponse.parse(await service.history(session, target, id, pagination)));
        else {
          if (!body?.success) throw new SensorIncidentServiceError(400, "BAD_REQUEST", "The sensor incident request is invalid.");
          res.json(ActOnSensorIncidentResponse.parse(await service.act(session, target, id, body.data)));
        }
      } catch (error) {
        const mapped = sensorIncidentError(error);
        res.status(mapped.status).json(mapped.body);
      }
    };
  router.get(base, route("list"));
  router.get(`${base}/:incidentId`, route("details"));
  router.get(`${base}/:incidentId/history`, route("history"));
  router.post(`${base}/:incidentId/actions`, route("act"));
  const malformedPath: ErrorRequestHandler = (error, req, res, next) => {
    if (error instanceof URIError && req.path.startsWith("/pool/devices/") &&
        req.path.includes("/sensor-rules/")) {
      res.status(400).json({ error: "The sensor incident request is invalid.", code: "BAD_REQUEST" });
      return;
    }
    next(error);
  };
  router.use(malformedPath);
  return router;
}
// Explicitly no operational pool, action permission, evaluator or activation.
export default createSensorIncidentRouter();
