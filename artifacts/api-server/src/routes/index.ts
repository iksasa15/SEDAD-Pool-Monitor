import { Router, type IRouter } from "express";
import healthRouter from "./health";
import poolRouter from "./pool";
import alertsRouter from "./alerts";
import householdRouter from "./household";
import poolRecordsRouter from "./pool-records";
import deviceConnectionsRouter from "./device-connections";

const router: IRouter = Router();

router.use(healthRouter);
router.use(poolRouter);
router.use(alertsRouter);
router.use(householdRouter);
router.use(poolRecordsRouter);
router.use(deviceConnectionsRouter);

export default router;
