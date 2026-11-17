import type {
  EmergencyContact,
  EmergencyContactInput,
  EmergencyContactUpdate,
  Esp32Telemetry,
  Esp32TelemetryInput,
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
  User,
  UserUpdate,
} from "@workspace/api-zod";

export interface RecordsRepository {
  listUsers(): Promise<User[]>;
  getUser(id: string): Promise<User | undefined>;
  updateUser(id: string, update: UserUpdate): Promise<User | undefined>;
  getNotificationPreferences(
    userId: string,
  ): Promise<NotificationPreferences | undefined>;
  updateNotificationPreferences(
    userId: string,
    update: NotificationPreferencesUpdate,
  ): Promise<NotificationPreferences | undefined>;

  listFamilyMembers(): Promise<FamilyMember[]>;
  getFamilyMember(id: string): Promise<FamilyMember | undefined>;
  createFamilyMember(input: FamilyMemberInput): Promise<FamilyMember>;
  updateFamilyMember(
    id: string,
    update: FamilyMemberUpdate,
  ): Promise<FamilyMember | undefined>;
  deleteFamilyMember(id: string): Promise<boolean>;

  listEmergencyContacts(): Promise<EmergencyContact[]>;
  getEmergencyContact(id: string): Promise<EmergencyContact | undefined>;
  createEmergencyContact(
    input: EmergencyContactInput,
  ): Promise<EmergencyContact>;
  updateEmergencyContact(
    id: string,
    update: EmergencyContactUpdate,
  ): Promise<EmergencyContact | undefined>;
  deleteEmergencyContact(id: string): Promise<boolean>;

  listPoolDevices(): Promise<PoolDevice[]>;
  listSafetyNetActivity(): Promise<SafetyNetActivity[]>;
  applySafetyNetAction(
    id: string,
    input: SafetyNetActionInput,
    actorUserId?: string,
  ): Promise<PoolDevice | undefined>;
  getPoolDevice(id: string): Promise<PoolDevice | undefined>;
  updatePoolDevice(
    id: string,
    update: PoolDeviceUpdate,
  ): Promise<PoolDevice | undefined>;

  listPoolSensorReadings(): Promise<PoolSensorReading[]>;
  getPoolSensorReading(id: string): Promise<PoolSensorReading | undefined>;
  createPoolSensorReading(
    input: PoolSensorReadingInput,
    authenticatedPiId: string,
  ): Promise<PoolSensorReading>;
  updatePoolSensorReading(
    id: string,
    update: PoolSensorReadingUpdate,
  ): Promise<PoolSensorReading | undefined>;
  listEsp32Telemetry(): Promise<Esp32Telemetry[]>;

  createEsp32Telemetry(
    input: Esp32TelemetryInput,
    authenticatedPiId: string,
  ): Promise<Esp32Telemetry>;
}
