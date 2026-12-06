import { Router } from "express";
import { deviceAuthentication } from "../middleware/device-auth";
import { saveVisionStatus, getVisionStatus } from "../services/vision-status";

const router = Router();

router.post("/pool/vision-status", deviceAuthentication(), (req, res) => {
  if (!saveVisionStatus(req.body)) {
    res.status(400).json({ error: "Invalid vision status." });
    return;
  }
  res.status(200).json({ accepted: true });
});

router.get("/pool/vision-status", (_req, res) => {
  res.json(getVisionStatus());
});

export default router;
