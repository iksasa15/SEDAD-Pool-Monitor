import { Router, type IRouter } from "express";
import healthRouter from "./health";
import poolRouter from "./pool";
import alertsRouter from "./alerts";

const router: IRouter = Router();

router.use(healthRouter);
router.use(poolRouter);
router.use(alertsRouter);

export default router;
