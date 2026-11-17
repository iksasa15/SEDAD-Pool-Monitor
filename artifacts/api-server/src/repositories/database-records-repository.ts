import { asc, desc, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type {
  EmergencyContact,
  EmergencyContactInput,
  EmergencyContactUpdate,
  FamilyMember,
  FamilyMemberInput,
  FamilyMemberUpdate,
  NotificationPreferences,
  NotificationPreferencesUpdate,
  PoolDevice,
  PoolDeviceUpdate,
  SafetyNetActionInput,
  SafetyNetActivity,
  PoolSensorReading,
  PoolSensorReadingInput,
  PoolSensorReadingUpdate,
  Esp32Telemetry,
  Esp32TelemetryInput,
  User,
  UserUpdate,
} from "@workspace/api-zod";
import {
  appSeedMarkers,
  db,
  esp32Telemetry,
  emergencyContacts,
  familyMembers,
  notificationPreferences,
  poolDevices,
  poolSensorReadings,
  safetyNetActivity,
  users,
} from "@workspace/db";
import type { RecordsRepository } from "./records-repository";
import { lockSensorDeviceScope, requireDeviceIdentity } from "./sensor-device-scope";
import {
  seededEmergencyContacts,
  seededFamilyMembers,
  seededNotificationPreferences,
  seededPoolDevices,
  seededSensorReadings,
  seededUsers,
} from "./seed-records";

const INITIAL_SEED_MARKER = "sedad-initial-mock-data-v1";

function mapUser(row: typeof users.$inferSelect): User {
  return { ...row, role: row.role as User["role"] };
}

function mapFamilyMember(
  row: typeof familyMembers.$inferSelect,
): FamilyMember {
  return { ...row, role: row.role as FamilyMember["role"] };
}

function mapEmergencyContact(
  row: typeof emergencyContacts.$inferSelect,
): EmergencyContact {
  return row;
}

function mapPoolDevice(row: typeof poolDevices.$inferSelect): PoolDevice {
  return {
    ...row,
    type: row.type as PoolDevice["type"],
    status: row.status as PoolDevice["status"],
  };
}

function mapPoolSensorReading(
  row: typeof poolSensorReadings.$inferSelect,
): PoolSensorReading {
  return {
    ...row,
    salinity: row.salinity as PoolSensorReading["salinity"],
    cameraStatus: row.cameraStatus as PoolSensorReading["cameraStatus"],
    safetyNetStatus: row.safetyNetStatus as PoolSensorReading["safetyNetStatus"],
  };
}
function mapEsp32Telemetry(
  row: typeof esp32Telemetry.$inferSelect,
): Esp32Telemetry {
  return {
    id: row.id,
    deviceId: row.deviceId,
    recordedAt: row.recordedAt,
    temperature: row.temperature,
    tds: row.tds,
    voltage: row.voltage,
    distance: row.distance,
    water_depth: row.waterDepth,
    ai_status: row.aiStatus,
    net_status: row.netStatus,
    temperature_status: row.temperatureStatus,
    tds_status: row.tdsStatus,
    distance_status: row.distanceStatus,
  };
}

function mapNotificationPreferences(
  row: typeof notificationPreferences.$inferSelect,
): NotificationPreferences {
  return {
    emergencyAlerts: row.emergencyAlerts,
    safetyNetUpdates: row.safetyNetUpdates,
    waterConditionAlerts: row.waterConditionAlerts,
  };
}

export class DatabaseRecordsRepository implements RecordsRepository {
  private seedInitialization: Promise<void> | null = null;

  private ensureSeedData(): Promise<void> {
    if (process.env.NODE_ENV === "production") {
      // Production is initialized through Publish, never by importing demo data.
      return Promise.resolve();
    }
    if (!this.seedInitialization) {
      this.seedInitialization = db
        .transaction(async (tx) => {
          await tx.execute(sql`SELECT pg_advisory_xact_lock(570184236)`);

          const [marker] = await tx
            .select({ id: appSeedMarkers.id })
            .from(appSeedMarkers)
            .where(eq(appSeedMarkers.id, INITIAL_SEED_MARKER))
            .limit(1);
          if (marker) return;

          await tx.insert(users).values(seededUsers).onConflictDoNothing();
          await tx
            .insert(notificationPreferences)
            .values({
              userId: "user-sara",
              ...seededNotificationPreferences,
            })
            .onConflictDoNothing();
          await tx
            .insert(familyMembers)
            .values(seededFamilyMembers)
            .onConflictDoNothing();
          await tx
            .insert(emergencyContacts)
            .values(seededEmergencyContacts)
            .onConflictDoNothing();
          await tx
            .insert(poolDevices)
            .values(seededPoolDevices)
            .onConflictDoNothing();
          await tx
            .insert(poolSensorReadings)
            .values(seededSensorReadings)
            .onConflictDoNothing();
          await tx
            .insert(appSeedMarkers)
            .values({ id: INITIAL_SEED_MARKER })
            .onConflictDoNothing();
        })
        .catch((error: unknown) => {
          this.seedInitialization = null;
          throw error;
        });
    }

    return this.seedInitialization;
  }

  async listUsers(): Promise<User[]> {
    await this.ensureSeedData();
    const rows = await db.select().from(users).orderBy(asc(users.createdAt));
    return rows.map(mapUser);
  }

  async getUser(id: string): Promise<User | undefined> {
    await this.ensureSeedData();
    const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    return row ? mapUser(row) : undefined;
  }

  async updateUser(id: string, update: UserUpdate): Promise<User | undefined> {
    await this.ensureSeedData();
    const [row] = await db
      .update(users)
      .set({ ...update, updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning();
    return row ? mapUser(row) : undefined;
  }

  async getNotificationPreferences(
    userId: string,
  ): Promise<NotificationPreferences | undefined> {
    await this.ensureSeedData();
    const [row] = await db
      .select()
      .from(notificationPreferences)
      .where(eq(notificationPreferences.userId, userId))
      .limit(1);
    return row ? mapNotificationPreferences(row) : undefined;
  }

  async updateNotificationPreferences(
    userId: string,
    update: NotificationPreferencesUpdate,
  ): Promise<NotificationPreferences | undefined> {
    await this.ensureSeedData();
    const [row] = await db
      .update(notificationPreferences)
      .set({ ...update, updatedAt: new Date() })
      .where(eq(notificationPreferences.userId, userId))
      .returning();
    return row ? mapNotificationPreferences(row) : undefined;
  }

  async listFamilyMembers(): Promise<FamilyMember[]> {
    await this.ensureSeedData();
    const rows = await db
      .select()
      .from(familyMembers)
      .orderBy(asc(familyMembers.createdAt), asc(familyMembers.id));
    return rows.map(mapFamilyMember);
  }

  async getFamilyMember(id: string): Promise<FamilyMember | undefined> {
    await this.ensureSeedData();
    const [row] = await db
      .select()
      .from(familyMembers)
      .where(eq(familyMembers.id, id))
      .limit(1);
    return row ? mapFamilyMember(row) : undefined;
  }

  async createFamilyMember(input: FamilyMemberInput): Promise<FamilyMember> {
    await this.ensureSeedData();
    const now = new Date();
    const [row] = await db
      .insert(familyMembers)
      .values({ id: randomUUID(), ...input, createdAt: now, updatedAt: now })
      .returning();
    if (!row) throw new Error("The family member could not be saved.");
    return mapFamilyMember(row);
  }

  async updateFamilyMember(
    id: string,
    update: FamilyMemberUpdate,
  ): Promise<FamilyMember | undefined> {
    await this.ensureSeedData();
    const [row] = await db
      .update(familyMembers)
      .set({ ...update, updatedAt: new Date() })
      .where(eq(familyMembers.id, id))
      .returning();
    return row ? mapFamilyMember(row) : undefined;
  }

  async deleteFamilyMember(id: string): Promise<boolean> {
    await this.ensureSeedData();
    const rows = await db
      .delete(familyMembers)
      .where(eq(familyMembers.id, id))
      .returning({ id: familyMembers.id });
    return rows.length > 0;
  }

  async listEmergencyContacts(): Promise<EmergencyContact[]> {
    await this.ensureSeedData();
    const rows = await db
      .select()
      .from(emergencyContacts)
      .orderBy(asc(emergencyContacts.priority), asc(emergencyContacts.createdAt));
    return rows.map(mapEmergencyContact);
  }

  async getEmergencyContact(id: string): Promise<EmergencyContact | undefined> {
    await this.ensureSeedData();
    const [row] = await db
      .select()
      .from(emergencyContacts)
      .where(eq(emergencyContacts.id, id))
      .limit(1);
    return row ? mapEmergencyContact(row) : undefined;
  }

  async createEmergencyContact(
    input: EmergencyContactInput,
  ): Promise<EmergencyContact> {
    await this.ensureSeedData();
    const [lastContact] = await db
      .select({ priority: emergencyContacts.priority })
      .from(emergencyContacts)
      .orderBy(desc(emergencyContacts.priority))
      .limit(1);
    const now = new Date();
    const [row] = await db
      .insert(emergencyContacts)
      .values({
        id: randomUUID(),
        ...input,
        priority: input.priority ?? (lastContact?.priority ?? 0) + 1,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!row) throw new Error("The emergency contact could not be saved.");
    return mapEmergencyContact(row);
  }

  async updateEmergencyContact(
    id: string,
    update: EmergencyContactUpdate,
  ): Promise<EmergencyContact | undefined> {
    await this.ensureSeedData();
    const [row] = await db
      .update(emergencyContacts)
      .set({ ...update, updatedAt: new Date() })
      .where(eq(emergencyContacts.id, id))
      .returning();
    return row ? mapEmergencyContact(row) : undefined;
  }

  async deleteEmergencyContact(id: string): Promise<boolean> {
    await this.ensureSeedData();
    const rows = await db
      .delete(emergencyContacts)
      .where(eq(emergencyContacts.id, id))
      .returning({ id: emergencyContacts.id });
    return rows.length > 0;
  }

  async listSafetyNetActivity(): Promise<SafetyNetActivity[]> {
    return db.select().from(safetyNetActivity)
      .orderBy(desc(safetyNetActivity.occurredAt), desc(safetyNetActivity.id));
  }

  async applySafetyNetAction(
    id: string,
    input: SafetyNetActionInput,
    actorUserId?: string,
  ): Promise<PoolDevice | undefined> {
    await this.ensureSeedData();
    return db.transaction(async (tx) => {
      // Serialize controls for this device so concurrent identical requests
      // cannot each record the same transition.
      const [current] = await tx.select().from(poolDevices)
        .where(eq(poolDevices.id, id)).for("update");
      if (!current || current.type !== "Safety Net") return undefined;
      if (current.status === input.status) return mapPoolDevice(current);

      if (!actorUserId) throw new Error("An authenticated responder is required.");
      const [responder] = await tx.select().from(users)
        .where(eq(users.id, actorUserId)).limit(1);
      if (!responder) throw new Error("The authenticated responder is unavailable.");

      const now = new Date();
      const [updated] = await tx.update(poolDevices)
        .set({ status: input.status, updatedAt: now })
        .where(eq(poolDevices.id, id)).returning();
      if (!updated) throw new Error("The Safety Net change could not be saved.");
      await tx.insert(safetyNetActivity).values({
        id: randomUUID(),
        deviceId: id,
        occurredAt: now,
        status: input.status,
        responderId: responder.id,
        responder: responder.name,
        category: "Safety Net",
      });
      return mapPoolDevice(updated);
    });
  }

  async listPoolDevices(): Promise<PoolDevice[]> {
    await this.ensureSeedData();
    const rows = await db
      .select()
      .from(poolDevices)
      .orderBy(asc(poolDevices.createdAt), asc(poolDevices.id));
    return rows.map(mapPoolDevice);
  }

  async getPoolDevice(id: string): Promise<PoolDevice | undefined> {
    await this.ensureSeedData();
    const [row] = await db
      .select()
      .from(poolDevices)
      .where(eq(poolDevices.id, id))
      .limit(1);
    return row ? mapPoolDevice(row) : undefined;
  }

  async updatePoolDevice(
    id: string,
    update: PoolDeviceUpdate,
  ): Promise<PoolDevice | undefined> {
    await this.ensureSeedData();
    const patch: Partial<typeof poolDevices.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (update.name !== undefined) patch.name = update.name;
    if (update.status !== undefined) patch.status = update.status;
    if (update.lastSeen !== undefined) patch.lastSeen = new Date(update.lastSeen);

    const [row] = await db
      .update(poolDevices)
      .set(patch)
      .where(eq(poolDevices.id, id))
      .returning();
    return row ? mapPoolDevice(row) : undefined;
  }

  async listPoolSensorReadings(): Promise<PoolSensorReading[]> {
    await this.ensureSeedData();
    const rows = await db
      .select()
      .from(poolSensorReadings)
      .orderBy(desc(poolSensorReadings.recordedAt));
    return rows.map(mapPoolSensorReading);
  }

  async getPoolSensorReading(
    id: string,
  ): Promise<PoolSensorReading | undefined> {
    await this.ensureSeedData();
    const [row] = await db
      .select()
      .from(poolSensorReadings)
      .where(eq(poolSensorReadings.id, id))
      .limit(1);
    return row ? mapPoolSensorReading(row) : undefined;
  }

  async createPoolSensorReading(
    input: PoolSensorReadingInput,
    authenticatedPiId: string,
  ): Promise<PoolSensorReading> {
    requireDeviceIdentity(input.deviceId, authenticatedPiId);
    await this.ensureSeedData();
    const now = new Date();
    const created = await db.transaction(async (tx) => {
      const association = await lockSensorDeviceScope(tx, authenticatedPiId);
      const [row] = await tx
        .insert(poolSensorReadings)
        .values({ id: randomUUID(), ...input, deviceId: authenticatedPiId, recordedAt: now })
        .returning();
      if (!row) throw new Error("The pool sensor reading could not be saved.");

      await tx
        .update(poolDevices)
        .set({
          status: row.cameraStatus,
          lastSeen: row.recordedAt,
          updatedAt: now,
        })
        .where(eq(poolDevices.id, association.cameraDeviceId));
      await tx
        .update(poolDevices)
        .set({
          status: row.safetyNetStatus,
          lastSeen: row.recordedAt,
          updatedAt: now,
        })
        .where(eq(poolDevices.id, association.safetyNetDeviceId));
      await tx
        .update(poolDevices)
        .set({ lastSeen: row.recordedAt, updatedAt: now })
        .where(eq(poolDevices.id, row.deviceId));

      return row;
    });
    return mapPoolSensorReading(created);
  }

  async updatePoolSensorReading(
    id: string,
    update: PoolSensorReadingUpdate,
  ): Promise<PoolSensorReading | undefined> {
    await this.ensureSeedData();
    const now = new Date();
    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(poolSensorReadings)
        .set(update)
        .where(eq(poolSensorReadings.id, id))
        .returning();
      if (!row) return undefined;

      const association = update.cameraStatus !== undefined || update.safetyNetStatus !== undefined
        ? await lockSensorDeviceScope(tx, row.deviceId) : undefined;
      if (update.cameraStatus !== undefined) {
        await tx
          .update(poolDevices)
          .set({
            status: update.cameraStatus,
            lastSeen: row.recordedAt,
            updatedAt: now,
          })
          .where(eq(poolDevices.id, association!.cameraDeviceId));
      }
      if (update.safetyNetStatus !== undefined) {
        await tx
          .update(poolDevices)
          .set({
            status: update.safetyNetStatus,
            lastSeen: row.recordedAt,
            updatedAt: now,
          })
          .where(eq(poolDevices.id, association!.safetyNetDeviceId));
      }
      await tx
        .update(poolDevices)
        .set({ lastSeen: row.recordedAt, updatedAt: now })
        .where(eq(poolDevices.id, row.deviceId));

      return row;
    });
    return updated ? mapPoolSensorReading(updated) : undefined;
  }

  async listEsp32Telemetry(): Promise<Esp32Telemetry[]> {
    await this.ensureSeedData();

    const rows = await db
      .select()
      .from(esp32Telemetry)
      .orderBy(desc(esp32Telemetry.recordedAt))
      .limit(50);

    return rows.map(mapEsp32Telemetry);
  }

  async createEsp32Telemetry(
    input: Esp32TelemetryInput,
    authenticatedPiId: string,
  ): Promise<Esp32Telemetry> {
    requireDeviceIdentity(input.deviceId, authenticatedPiId);
    await this.ensureSeedData();

    const now = new Date();
    const created = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(esp32Telemetry)
        .values({
          id: randomUUID(),
          deviceId: authenticatedPiId,
          recordedAt: now,
          temperature: input.temperature,
          tds: input.tds,
          voltage: input.voltage,
          distance: input.distance,
          waterDepth: input.water_depth,
          aiStatus: input.ai_status,
          netStatus: input.net_status,
          temperatureStatus: input.temperature_status,
          tdsStatus: input.tds_status,
          distanceStatus: input.distance_status,
        })
        .returning();
      if (row === undefined) {
        throw new Error("The ESP32 telemetry could not be saved.");
      }
      await tx
        .update(poolDevices)
        .set({ lastSeen: row.recordedAt, updatedAt: now })
        .where(eq(poolDevices.id, row.deviceId));
      return row;
    });
    return mapEsp32Telemetry(created);
  }
}
