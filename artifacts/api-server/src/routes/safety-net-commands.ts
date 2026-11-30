import { Router, type IRouter, type RequestHandler, type ErrorRequestHandler } from "express";
import {
  CreateSafetyNetCommandBody, CreateSafetyNetCommandResponse,
  ListSafetyNetCommandsQueryParams, ListSafetyNetCommandsResponse,
  GetSafetyNetCommandParams, GetSafetyNetCommandQueryParams, GetSafetyNetCommandResponse,
  GetSafetyNetCommandHistoryResponse, GetSafetyNetControlStatusResponse,
} from "@workspace/api-zod";
import { SafetyNetApiService, MotorApiError, motorApiError } from "../services/motors/api/service";
import { isId } from "../services/motors/simulation/model";
import { motorRuntimeService } from "../services/motors/api/runtime-slot";

// Generated query coercion must not turn a missing selector into "undefined".
// Also reject trailing line terminators accepted by JavaScript's $ anchor.
const identifier = (value: unknown): value is string =>
  isId(value) && value.trim() === value;

/** Scoped body-parser failure only; preserve every legacy route's behavior. */
export const motorJsonError: ErrorRequestHandler = (error, req, res, next) => {
  if (/^\/api\/pool\/safety-net\//.test(req.path) &&
      error instanceof SyntaxError && "type" in error && error.type === "entity.parse.failed") {
    res.status(400).json({ error: "The motor request is invalid.", code: "BAD_REQUEST" });
    return;
  }
  next(error);
};

export function createSafetyNetCommandRouter(
  source: SafetyNetApiService | (() => SafetyNetApiService) = motorRuntimeService,
): IRouter {
  const router = Router();
  const base = "/pool/safety-net";
  const route = (operation: "create" | "list" | "get" | "history" | "status"): RequestHandler =>
    async (req, res): Promise<void> => {
      try {
        const service = typeof source === "function" ? source() : source;
        const bad = () => new MotorApiError(400, "BAD_REQUEST", "The motor request is invalid.");
        const session = async () => res.locals.motorApiAccess ?? null;
        if (operation === "create") {
          const body = CreateSafetyNetCommandBody.strict().safeParse(req.body);
          if (!body.success || Object.keys(req.query).length || Object.keys(req.params).length ||
              !Object.values(body.data).every(value => value === null || identifier(value))) throw bad();
          const { safetyNetDeviceId, ...intent } = body.data;
          const result = CreateSafetyNetCommandResponse.parse(await service.create(session, safetyNetDeviceId, intent));
          res.status(result.replayed ? 200 : 201).json(result);
          return;
        }
        const query = (operation === "get" || operation === "history"
          ? GetSafetyNetCommandQueryParams : ListSafetyNetCommandsQueryParams).strict().safeParse(req.query);
        const params = GetSafetyNetCommandParams.strict().safeParse(req.params);
        if (!query.success || !identifier(req.query.safetyNetDeviceId) ||
            ((operation === "get" || operation === "history") && !identifier(req.params.commandId)) ||
            ((operation === "get" || operation === "history") ?
          !params.success : Object.keys(req.params).length !== 0)) throw bad();
        const id = query.data.safetyNetDeviceId;
        if (operation === "list") res.json(ListSafetyNetCommandsResponse.parse(await service.list(session, id)));
        else if (operation === "status") res.json(GetSafetyNetControlStatusResponse.parse(await service.status(session, id)));
        else {
          if (!params.success) throw bad();
          if (operation === "get") res.json(GetSafetyNetCommandResponse.parse(await service.get(session, id, params.data.commandId)));
          else res.json(GetSafetyNetCommandHistoryResponse.parse(await service.history(session, id, params.data.commandId)));
        }
      } catch (error) {
        const mapped = motorApiError(error);
        res.status(mapped.status).json(mapped.body);
      }
    };
  router.post(`${base}/commands`, route("create"));
  router.get(`${base}/commands`, route("list"));
  router.get(`${base}/commands/:commandId/history`, route("history"));
  router.get(`${base}/commands/:commandId`, route("get"));
  router.get(`${base}/status`, route("status"));
  const malformedPath: ErrorRequestHandler = (error, req, res, next) => {
    if (error instanceof URIError && req.path.startsWith(base)) {
      res.status(400).json({ error: "The motor request is invalid.", code: "BAD_REQUEST" });
      return;
    }
    next(error);
  };
  router.use(malformedPath);
  return router;
}
// No operational repository/executor, simulation session or hardware transport.
export default createSafetyNetCommandRouter();
