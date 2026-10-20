import { Router, type IRouter } from "express";
import { GetDeviceConnectionsResponse } from "@workspace/api-zod";
import { describeDeviceConnections } from "../config/device-connections";

const router: IRouter = Router();

router.get("/pool/connections", (_req, res) => {
  res.json(GetDeviceConnectionsResponse.parse(describeDeviceConnections(process.env)));
});

export default router;
