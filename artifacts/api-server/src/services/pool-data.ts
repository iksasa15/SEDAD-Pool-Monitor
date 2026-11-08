import { desc, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Alert, AlertUpdate, PoolStatus, TestAlertInput } from "@workspace/api-zod";
import {
  appSeedMarkers,
  db,
  poolAlerts,
  poolDevices,
  type NewPoolAlert,
  type PoolAlertRow,
} from "@workspace/db";
import { recordsRepository } from "./records";

const poolStatus: PoolStatus = {
  status: "Safe",
  riskScore: 12,
  message: "All is calm. Enjoy your time together.",
  updatedAt: "8 seconds ago",
  sensorReading: {
    temperature: 28,
    salinity: "Low",
    depth: 1.4,
    cameraStatus: "Online",
    safetyNetStatus: "Lowered",
  },
};

function dateAtOffset(daysAgo: number, hour: number, minute: number): Date {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  date.setHours(hour, minute, 0, 0);
  return date;
}

const mockAlertRows: NewPoolAlert[] = [
  {
    id: "alert-today-1042",
    alertType: "Possible drowning",
    occurredAt: dateAtOffset(0, 10, 42),
    riskScore: 89,
    status: "Resolved",
    responder: "Sara",
    category: "Water safety",
  },
  {
    id: "alert-current",
    alertType: "Possible drowning detected",
    occurredAt: dateAtOffset(0, 9, 41),
    riskScore: 92,
    status: "Active",
    responder: null,
    category: "Water safety",
  },
  {
    id: "alert-yesterday-1618",
    alertType: "Unusual movement",
    occurredAt: dateAtOffset(1, 16, 18),
    riskScore: 58,
    status: "False alarm",
    responder: "Omar",
    category: "Movement",
  },
  {
    id: "alert-oct-7",
    alertType: "Possible drowning",
    occurredAt: dateAtOffset(7, 17, 6),
    riskScore: 91,
    status: "False alarm",
    responder: "Sara",
    category: "Water safety",
  },
  {
    id: "alert-oct-6",
    alertType: "Unusual movement",
    occurredAt: dateAtOffset(8, 11, 24),
    riskScore: 62,
    status: "Resolved",
    responder: "Omar",
    category: "Movement",
  },
  {
    id: "alert-oct-5",
    alertType: "Unusual movement",
    occurredAt: dateAtOffset(9, 15, 16),
    riskScore: 55,
    status: "Resolved",
    responder: "Omar",
    category: "Movement",
  },
  {
    id: "alert-oct-4",
    alertType: "Possible drowning",
    occurredAt: dateAtOffset(10, 12, 8),
    riskScore: 87,
    status: "False alarm",
    responder: "Sara",
    category: "Water safety",
  },
];

const alertStatuses: Alert["status"][] = [
  "Active",
  "On the way",
  "Responded",
  "Resolved",
  "False alarm",
];
const ALERT_SEED_MARKER = "sedad-initial-alert-data-v1";

function formatAlertTime(occurredAt: Date): string {
  const today = new Date();
  const dayNumber = (date: Date) =>
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const daysAgo = Math.round(
    (dayNumber(today) - dayNumber(occurredAt)) / 86_400_000,
  );
  const dateLabel =
    daysAgo === 0
      ? "Today"
      : daysAgo === 1
        ? "Yesterday"
        : occurredAt.toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
          });
  const timeLabel = occurredAt.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });

  return `${dateLabel} · ${timeLabel}`;
}

function toApiAlert(row: PoolAlertRow): Alert {
  if (!alertStatuses.includes(row.status as Alert["status"])) {
    throw new Error(`Invalid status stored for alert ${row.id}.`);
  }

  return {
    id: row.id,
    alertType: row.alertType,
    riskScore: row.riskScore,
    time: formatAlertTime(row.occurredAt),
    occurredAt: row.occurredAt,
    status: row.status as Alert["status"],
    response: row.responder,
    safetyNetStatus: row.safetyNetStatus === "Raised" || row.safetyNetStatus === "Lowered"
      ? row.safetyNetStatus : null,
    category: row.category,
  };
}

async function readAlertRows(): Promise<PoolAlertRow[]> {
  return db
    .select()
    .from(poolAlerts)
    .orderBy(desc(poolAlerts.occurredAt));
}

async function ensureAlertRows(): Promise<PoolAlertRow[]> {
  if (process.env.NODE_ENV === "production") return readAlertRows();
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(570184237)`);
    const [marker] = await tx
      .select({ id: appSeedMarkers.id })
      .from(appSeedMarkers)
      .where(eq(appSeedMarkers.id, ALERT_SEED_MARKER))
      .limit(1);
    if (marker) return;

    const [existing] = await tx
      .select({ id: poolAlerts.id })
      .from(poolAlerts)
      .limit(1);
    if (!existing) {
      await tx.insert(poolAlerts).values(mockAlertRows).onConflictDoNothing();
    }
    await tx
      .insert(appSeedMarkers)
      .values({ id: ALERT_SEED_MARKER })
      .onConflictDoNothing();
  });

  return readAlertRows();
}

export async function getCurrentPoolStatus(): Promise<PoolStatus> {
  const [readings, devices] = await Promise.all([
    recordsRepository.listPoolSensorReadings(),
    recordsRepository.listPoolDevices(),
  ]);
  const latestReading = readings[0];
  const camera = devices.find((device) => device.type === "Camera");
  const net = devices.find((device) => device.type === "Safety Net");
  const reading = latestReading ?? poolStatus.sensorReading;
  return {
    ...poolStatus,
    sensorReading: {
      temperature: reading.temperature,
      salinity: reading.salinity,
      depth: reading.depth,
      // Measurements describe a sampled instant; device controls can change
      // after that sample. Prefer the current persisted device state.
      cameraStatus: camera?.status === "Online" || camera?.status === "Offline"
        ? camera.status : reading.cameraStatus,
      safetyNetStatus: net?.status === "Raised" || net?.status === "Lowered"
        ? net.status : reading.safetyNetStatus,
    },
  };
}

export async function getAlertHistory(): Promise<Alert[]> {
  const rows = await ensureAlertRows();
  return rows.map(toApiAlert);
}

export async function getAlertById(id: string): Promise<Alert | undefined> {
  await ensureAlertRows();
  const [row] = await db.select().from(poolAlerts).where(eq(poolAlerts.id, id));
  return row ? toApiAlert(row) : undefined;
}

export async function createTestAlert(input: TestAlertInput = {}): Promise<Alert> {
  await ensureAlertRows();
  const devices = await recordsRepository.listPoolDevices();
  const safetyNet = devices.find((device) => device.type === "Safety Net" &&
    (!input.safetyNetDeviceId || device.id === input.safetyNetDeviceId));
  const createdRow = await db.transaction(async (tx) => {
    const now = new Date();
    // Mock database state only: no hardware command. Save the device transition
    // and event snapshot together so later reads do not reconstruct old events
    // from whichever device state happens to be current.
    const raised = safetyNet ? await tx.update(poolDevices)
      .set({ status: "Raised", updatedAt: now })
      .where(eq(poolDevices.id, safetyNet.id))
      .returning({ id: poolDevices.id }) : [];
    const [row] = await tx.insert(poolAlerts).values({
      id: `test-${randomUUID()}`,
      alertType: "Possible drowning detected",
      occurredAt: now,
      riskScore: 92,
      status: "Active",
      responder: null,
      safetyNetStatus: raised.length ? "Raised" : null,
      category: "Safety test",
    }).returning();
    return row;
  });

  if (!createdRow) {
    throw new Error("The test emergency alert could not be saved.");
  }

  return toApiAlert(createdRow);
}

export async function updateAlert(
  id: string,
  update: AlertUpdate,
): Promise<Alert | undefined> {
  await ensureAlertRows();

  const [updatedRow] = await db
    .update(poolAlerts)
    .set({
      status: update.status,
      responder: update.response,
    })
    .where(eq(poolAlerts.id, id))
    .returning();

  return updatedRow ? toApiAlert(updatedRow) : undefined;
}
