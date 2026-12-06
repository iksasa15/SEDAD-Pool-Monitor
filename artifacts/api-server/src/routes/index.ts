import visionStatusRouter from "./vision-status";
import { Router, type IRouter } from "express";
import healthRouter from "./health";
import poolRouter from "./pool";
import alertsRouter from "./alerts";
import householdRouter from "./household";
import poolRecordsRouter from "./pool-records";
import deviceConnectionsRouter from "./device-connections";
import sensorAlarmsRouter from "./sensor-alarms";
import sensorIncidentsRouter from "./sensor-incidents";
import safetyNetCommandsRouter from "./safety-net-commands";

const router: IRouter = Router();

router.use(healthRouter);
router.use(visionStatusRouter);
router.use(poolRouter);
router.use(alertsRouter);
router.use(householdRouter);
router.use(poolRecordsRouter);
router.use(deviceConnectionsRouter);
router.use(sensorAlarmsRouter);
router.use(sensorIncidentsRouter);
router.use(safetyNetCommandsRouter);

export default router;
