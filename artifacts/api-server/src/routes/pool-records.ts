import { Router, type IRouter } from "express";
import {
  ApplySafetyNetActionBody,
  GetEsp32TelemetryResponse,
  CreateEsp32TelemetryBody,
  CreateEsp32TelemetryResponse,
  ApplySafetyNetActionParams,
  ApplySafetyNetActionResponse,
  GetSafetyNetActivityResponse,
  CreatePoolSensorReadingBody,
  CreatePoolSensorReadingResponse,
  GetPoolDeviceParams,
  GetPoolDeviceResponse,
  GetPoolDevicesResponse,
  GetPoolSensorReadingParams,
  GetPoolSensorReadingResponse,
  GetPoolSensorReadingsResponse,
  UpdatePoolDeviceBody,
  UpdatePoolDeviceParams,
  UpdatePoolDeviceResponse,
  UpdatePoolSensorReadingBody,
  UpdatePoolSensorReadingParams,
  UpdatePoolSensorReadingResponse,
} from "@workspace/api-zod";
import { recordsRepository } from "../services/records";
import { deviceAuthentication } from "../middleware/device-auth";

const router: IRouter = Router();

function hasPatchFields(value: object): boolean {
  return Object.keys(value).length > 0;
}

router.get("/pool/safety-net-activity", async (_req, res): Promise<void> => {
  const activity = await recordsRepository.listSafetyNetActivity();
  res.json(GetSafetyNetActivityResponse.parse(activity));
});

router.post("/pool/devices/:id/safety-net-actions", async (req, res): Promise<void> => {
  const params = ApplySafetyNetActionParams.safeParse(req.params);
  const body = ApplySafetyNetActionBody.safeParse(req.body);
  if (!params.success || !body.success) {
    res.status(400).json({ error: "Provide a device id and a Raised or Lowered status" });
    return;
  }
  const device = await recordsRepository.applySafetyNetAction(params.data.id, body.data, res.locals.principal.userId);
  if (!device) {
    res.status(404).json({ error: "Safety Net device not found" });
    return;
  }
  res.json(ApplySafetyNetActionResponse.parse(device));
});

router.get("/pool/devices", async (_req, res): Promise<void> => {
  const devices = await recordsRepository.listPoolDevices();
  res.json(GetPoolDevicesResponse.parse(devices));
});

router.get("/pool/devices/:id", async (req, res): Promise<void> => {
  const params = GetPoolDeviceParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const device = await recordsRepository.getPoolDevice(params.data.id);
  if (!device) {
    res.status(404).json({ error: "Pool device not found" });
    return;
  }

  res.json(GetPoolDeviceResponse.parse(device));
});

router.patch("/pool/devices/:id", async (req, res): Promise<void> => {
  const params = UpdatePoolDeviceParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const body = UpdatePoolDeviceBody.safeParse(req.body);
  if (!body.success || !hasPatchFields(body.data ?? {})) {
    res.status(400).json({
      error: body.success ? "Provide at least one field to update" : body.error.message,
    });
    return;
  }

  const device = await recordsRepository.updatePoolDevice(
    params.data.id,
    body.data,
  );
  if (!device) {
    res.status(404).json({ error: "Pool device not found" });
    return;
  }

  res.json(UpdatePoolDeviceResponse.parse(device));
});

router.get("/pool/esp32-telemetry", async (_req, res): Promise<void> => {
  const readings = await recordsRepository.listEsp32Telemetry();
  res.json(GetEsp32TelemetryResponse.parse(readings));
});

router.post("/pool/esp32-telemetry", deviceAuthentication(), async (req, res): Promise<void> => {
  const body = CreateEsp32TelemetryBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.message });
    return;
  }

  const authenticatedDeviceId = res.locals.authenticatedDevice?.deviceId;
  if (!authenticatedDeviceId || body.data.deviceId !== authenticatedDeviceId) {
    res.status(403).json({ error: "Verified device identity is required." });
    return;
  }

  const device = await recordsRepository.getPoolDevice(authenticatedDeviceId);
  if (!device || device.type !== "Raspberry Pi") {
    res.status(403).json({ error: "Device ingestion requires a registered Raspberry Pi device." });
    return;
  }

  const reading = await recordsRepository.createEsp32Telemetry(
    { ...body.data, deviceId: authenticatedDeviceId },
    authenticatedDeviceId,
  );
  res.status(201).json(CreateEsp32TelemetryResponse.parse(reading));
});

router.get("/pool/sensor-readings", async (_req, res): Promise<void> => {
  const readings = await recordsRepository.listPoolSensorReadings();
  res.json(GetPoolSensorReadingsResponse.parse(readings));
});

router.post("/pool/sensor-readings", deviceAuthentication(), async (req, res): Promise<void> => {
  const body = CreatePoolSensorReadingBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.message });
    return;
  }

  const authenticatedDeviceId = res.locals.authenticatedDevice?.deviceId;
  if (!authenticatedDeviceId || body.data.deviceId !== authenticatedDeviceId) {
    res.status(403).json({ error: "Verified device identity is required." });
    return;
  }
  const device = await recordsRepository.getPoolDevice(authenticatedDeviceId);
  if (!device || device.type !== "Raspberry Pi") {
    res.status(403).json({ error: "Device ingestion requires a registered Raspberry Pi device." });
    return;
  }
  const reading = await recordsRepository.createPoolSensorReading(
    { ...body.data, deviceId: authenticatedDeviceId }, authenticatedDeviceId,
  );
  res.status(201).json(CreatePoolSensorReadingResponse.parse(reading));
});

router.get("/pool/sensor-readings/:id", async (req, res): Promise<void> => {
  const params = GetPoolSensorReadingParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const reading = await recordsRepository.getPoolSensorReading(params.data.id);
  if (!reading) {
    res.status(404).json({ error: "Pool sensor reading not found" });
    return;
  }

  res.json(GetPoolSensorReadingResponse.parse(reading));
});

router.patch("/pool/sensor-readings/:id", async (req, res): Promise<void> => {
  const params = UpdatePoolSensorReadingParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const body = UpdatePoolSensorReadingBody.safeParse(req.body);
  if (!body.success || !hasPatchFields(body.data ?? {})) {
    res.status(400).json({
      error: body.success ? "Provide at least one field to update" : body.error.message,
    });
    return;
  }

  const reading = await recordsRepository.updatePoolSensorReading(
    params.data.id,
    body.data,
  );
  if (!reading) {
    res.status(404).json({ error: "Pool sensor reading not found" });
    return;
  }

  res.json(UpdatePoolSensorReadingResponse.parse(reading));
});

export default router;
