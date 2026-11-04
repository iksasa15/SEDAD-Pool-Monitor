import { asc, eq, inArray } from "drizzle-orm";
import { piDeviceAssociations, poolDevices, type db } from "@workspace/db";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class SensorDeviceScopeError extends Error {
  constructor(
    public readonly status: 403 | 409,
    public readonly code: "DEVICE_IDENTITY_MISMATCH" | "DEVICE_ASSOCIATIONS_REQUIRED",
    message: string,
  ) {
    super(message);
  }
}

export function requireDeviceIdentity(payloadId: string, authenticatedPiId: string): void {
  if (!authenticatedPiId || payloadId !== authenticatedPiId) {
    throw new SensorDeviceScopeError(403, "DEVICE_IDENTITY_MISMATCH",
      "Reading deviceId does not match the authenticated device.");
  }
}

export async function lockSensorDeviceScope(tx: Transaction, piId: string) {
  // Hold the association throughout the transaction, so reassignment/deletion
  // cannot redirect an in-flight write. Lock devices in stable ID order.
  const [association] = await tx.select().from(piDeviceAssociations)
    .where(eq(piDeviceAssociations.piDeviceId, piId)).for("share");
  if (association) {
    const devices = await tx.select().from(poolDevices)
      .where(inArray(poolDevices.id, [
        piId, association.cameraDeviceId, association.safetyNetDeviceId,
      ])).orderBy(asc(poolDevices.id)).for("update");
    const typeOf = (id: string) => devices.find((device) => device.id === id)?.type;
    if (typeOf(piId) === "Raspberry Pi"
        && typeOf(association.cameraDeviceId) === "Camera"
        && typeOf(association.safetyNetDeviceId) === "Safety Net") {
      return association;
    }
  }
  throw new SensorDeviceScopeError(409, "DEVICE_ASSOCIATIONS_REQUIRED",
    "This Raspberry Pi needs confirmed Camera and Safety Net associations before readings can be saved.");
}
