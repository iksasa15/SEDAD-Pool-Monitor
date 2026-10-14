import { Router, type IRouter } from "express";
import {
  GetAlertHistoryResponse,
  UpdateAlertBody,
  UpdateAlertParams,
  UpdateAlertResponse,
} from "@workspace/api-zod";
import { getAlertHistory, updateAlert } from "../services/pool-data";

const router: IRouter = Router();

router.get("/alerts", async (_req, res): Promise<void> => {
  const alerts = await getAlertHistory();
  res.json(GetAlertHistoryResponse.parse(alerts));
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

  const alert = await updateAlert(params.data.id, body.data);
  if (!alert) {
    res.status(404).json({ error: "Alert not found" });
    return;
  }

  res.json(UpdateAlertResponse.parse(alert));
});

export default router;
