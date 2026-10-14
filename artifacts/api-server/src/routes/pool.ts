import { Router, type IRouter } from "express";
import { GetPoolStatusResponse } from "@workspace/api-zod";
import { getCurrentPoolStatus } from "../services/pool-data";

const router: IRouter = Router();

router.get("/pool/status", async (_req, res): Promise<void> => {
  const poolStatus = await getCurrentPoolStatus();
  res.json(GetPoolStatusResponse.parse(poolStatus));
});

export default router;
