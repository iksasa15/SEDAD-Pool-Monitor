import { Router, type IRouter } from "express";
import {
  CreateTestAlertResponse,
  CreateTestAlertBody,
  GetAlertParams,
  GetAlertResponse,
  GetAlertHistoryResponse,
  UpdateAlertBody,
  UpdateAlertParams,
  UpdateAlertResponse,
} from "@workspace/api-zod";
import {
  createTestAlert,
  getAlertById,
  getAlertHistory,
  updateAlert,
} from "../services/pool-data";
import { recordsRepository } from "../services/records";

const router: IRouter = Router();

router.get("/alerts", async (_req, res): Promise<void> => {
  const alerts = await getAlertHistory();
  res.json(GetAlertHistoryResponse.parse(alerts));
});

router.get("/alerts/:id", async (req, res): Promise<void> => {
  const params = GetAlertParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const alert = await getAlertById(params.data.id);
  if (!alert) {
    res.status(404).json({ error: "Alert not found" });
    return;
  }

  res.json(GetAlertResponse.parse(alert));
});

router.post("/alerts/test", async (req, res): Promise<void> => {
  const body = CreateTestAlertBody.safeParse(req.body ?? {});
  if (!body.success) {
    res.status(400).json({ error: body.error.message });
    return;
  }
  if (body.data?.safetyNetDeviceId) {
    const devices = await recordsRepository.listPoolDevices();
    if (!devices.some((device) => device.id === body.data.safetyNetDeviceId && device.type === "Safety Net")) {
      res.status(400).json({ error: "The selected Safety Net device was not found." });
      return;
    }
  }
  const alert = await createTestAlert(body.data ?? {});
  res.status(201).json(CreateTestAlertResponse.parse(alert));
});

router.patch("/alerts/:id", async (req, res): Promise<void> => {
  const params = UpdateAlertParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const body = UpdateAlertBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.message });
    return;
  }

  const alert = await updateAlert(params.data.id, {
    ...body.data,
    ...(body.data.response !== undefined ? { response: res.locals.principal.name } : {}),
  });
  if (!alert) {
    res.status(404).json({ error: "Alert not found" });
    return;
  }

  res.json(UpdateAlertResponse.parse(alert));
});

export default router;
