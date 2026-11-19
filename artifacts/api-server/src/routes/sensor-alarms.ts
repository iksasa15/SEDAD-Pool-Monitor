import { Router, type IRouter } from "express";
import { GetPoolMonitoringStatusResponse } from "@workspace/api-zod";
import { disabledMonitoringStatus } from "../services/alarms/foundation";

const router: IRouter = Router();
// Global Clerk + pool authorization runs before this route. No device exemption.
// Intentionally database-free: absence of future alarm tables must not claim Safe.
router.get("/pool/monitoring-status", (_req, res) => {
  res.json(GetPoolMonitoringStatusResponse.parse(disabledMonitoringStatus()));
});

export default router;
