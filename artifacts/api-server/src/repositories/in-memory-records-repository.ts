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
  PoolSensorReading,
  PoolSensorReadingInput,
  PoolSensorReadingUpdate,
  User,
  UserUpdate,
} from "@workspace/api-zod";
import type { RecordsRepository } from "./records-repository";

const now = new Date();
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

const seededUsers: User[] = [
  {
    id: "user-sara",
    name: "Sara Al Salem",
    email: "sara@example.com",
    role: "Owner",
    phone: "+966 50 000 0101",
    createdAt: minutesAgo(60 * 24 * 30),
    updatedAt: minutesAgo(15),
  },
];

const seededFamilyMembers: FamilyMember[] = [
  {
    id: "member-omar",
    name: "Omar Al Salem",
    email: "omar.alsalem@example.com",
    role: "Family Member",
    createdAt: minutesAgo(60 * 24 * 20),
    updatedAt: minutesAgo(60 * 24 * 2),
  },
  {
    id: "member-lina",
    name: "Lina Al Salem",
    email: "lina.alsalem@example.com",
    role: "Family Member",
    createdAt: minutesAgo(60 * 24 * 14),
    updatedAt: minutesAgo(60 * 24 * 14),
  },
];

const seededEmergencyContacts: EmergencyContact[] = [
  {
    id: "contact-sara",
    name: "Sara Al Salem",
    phone: "+966 50 000 0101",
    relation: "Pool owner",
    priority: 1,
    createdAt: minutesAgo(60 * 24 * 30),
    updatedAt: minutesAgo(15),
  },
  {
    id: "contact-omar",
    name: "Omar Al Salem",
    phone: "+966 50 000 0102",
    relation: "Family member",
    priority: 2,
    createdAt: minutesAgo(60 * 24 * 20),
    updatedAt: minutesAgo(60 * 24 * 2),
  },
];

const seededPoolDevices: PoolDevice[] = [
  {
    id: "camera-garden",
    name: "Garden Camera",
    type: "Camera",
    status: "Online",
    lastSeen: minutesAgo(1),
    createdAt: minutesAgo(60 * 24 * 10),
    updatedAt: minutesAgo(1),
  },
  {
    id: "raspberry-pi-main",
    name: "Raspberry Pi",
    type: "Raspberry Pi",
    status: "Offline",
    lastSeen: minutesAgo(1),
    createdAt: minutesAgo(60 * 24 * 10),
    updatedAt: minutesAgo(1),
  },
  {
    id: "safety-net-main",
    name: "Safety Net",
    type: "Safety Net",
    status: "Lowered",
    lastSeen: minutesAgo(1),
    createdAt: minutesAgo(60 * 24 * 10),
    updatedAt: minutesAgo(1),
  },
];

const seededSensorReadings: PoolSensorReading[] = [
  {
    id: "reading-current",
    deviceId: "raspberry-pi-main",
    recordedAt: minutesAgo(1),
    temperature: 28,
    salinity: "Low",
    depth: 1.4,
    cameraStatus: "Online",
    safetyNetStatus: "Lowered",
  },
  {
    id: "reading-previous",
    deviceId: "raspberry-pi-main",
    recordedAt: minutesAgo(16),
    temperature: 28,
    salinity: "Low",
    depth: 1.4,
    cameraStatus: "Online",
    safetyNetStatus: "Lowered",
  },
];

const copy = <T>(record: T): T => structuredClone(record);

export class InMemoryRecordsRepository implements RecordsRepository {
  private users = copy(seededUsers);
  private notificationPreferences: Record<string, NotificationPreferences> = {
    "user-sara": {
      emergencyAlerts: true,
      safetyNetUpdates: true,
      waterConditionAlerts: true,
    },
  };
  private familyMembers = copy(seededFamilyMembers);
  private emergencyContacts = copy(seededEmergencyContacts);
  private poolDevices = copy(seededPoolDevices);
  private poolSensorReadings = copy(seededSensorReadings);

  async listUsers(): Promise<User[]> {
    return copy(this.users);
  }

  async getUser(id: string): Promise<User | undefined> {
    const user = this.users.find((record) => record.id === id);
    return user ? copy(user) : undefined;
  }

  async updateUser(id: string, update: UserUpdate): Promise<User | undefined> {
    const index = this.users.findIndex((record) => record.id === id);
    if (index < 0) return undefined;

    this.users[index] = {
      ...this.users[index]!,
      ...update,
      updatedAt: new Date(),
    };
    return copy(this.users[index]!);
  }

  async getNotificationPreferences(
    userId: string,
  ): Promise<NotificationPreferences | undefined> {
    const preferences = this.notificationPreferences[userId];
    return preferences ? copy(preferences) : undefined;
  }

  async updateNotificationPreferences(
    userId: string,
    update: NotificationPreferencesUpdate,
  ): Promise<NotificationPreferences | undefined> {
    const current = this.notificationPreferences[userId];
    if (!current) return undefined;

    this.notificationPreferences[userId] = { ...current, ...update };
    return copy(this.notificationPreferences[userId]!);
  }

  async listFamilyMembers(): Promise<FamilyMember[]> {
    return copy(this.familyMembers);
  }

  async getFamilyMember(id: string): Promise<FamilyMember | undefined> {
    const member = this.familyMembers.find((record) => record.id === id);
    return member ? copy(member) : undefined;
  }

  async createFamilyMember(input: FamilyMemberInput): Promise<FamilyMember> {
    const timestamp = new Date();
    const member: FamilyMember = {
      id: randomUUID(),
      ...input,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.familyMembers = [member, ...this.familyMembers];
    return copy(member);
  }

  async updateFamilyMember(
    id: string,
    update: FamilyMemberUpdate,
  ): Promise<FamilyMember | undefined> {
    const index = this.familyMembers.findIndex((record) => record.id === id);
    if (index < 0) return undefined;

    this.familyMembers[index] = {
      ...this.familyMembers[index]!,
      ...update,
      updatedAt: new Date(),
    };
    return copy(this.familyMembers[index]!);
  }

  async deleteFamilyMember(id: string): Promise<boolean> {
    const originalLength = this.familyMembers.length;
    this.familyMembers = this.familyMembers.filter((record) => record.id !== id);
    return this.familyMembers.length !== originalLength;
  }

  async listEmergencyContacts(): Promise<EmergencyContact[]> {
    return copy(this.emergencyContacts);
  }

  async getEmergencyContact(id: string): Promise<EmergencyContact | undefined> {
    const contact = this.emergencyContacts.find((record) => record.id === id);
    return contact ? copy(contact) : undefined;
  }

  async createEmergencyContact(
    input: EmergencyContactInput,
  ): Promise<EmergencyContact> {
    const timestamp = new Date();
    const contact: EmergencyContact = {
      id: randomUUID(),
      ...input,
      priority: input.priority ?? this.emergencyContacts.length + 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.emergencyContacts = [...this.emergencyContacts, contact];
    return copy(contact);
  }

  async updateEmergencyContact(
    id: string,
    update: EmergencyContactUpdate,
  ): Promise<EmergencyContact | undefined> {
    const index = this.emergencyContacts.findIndex((record) => record.id === id);
    if (index < 0) return undefined;

    this.emergencyContacts[index] = {
      ...this.emergencyContacts[index]!,
      ...update,
      updatedAt: new Date(),
    };
    return copy(this.emergencyContacts[index]!);
  }

  async deleteEmergencyContact(id: string): Promise<boolean> {
    const originalLength = this.emergencyContacts.length;
    this.emergencyContacts = this.emergencyContacts.filter(
      (record) => record.id !== id,
    );
    return this.emergencyContacts.length !== originalLength;
  }

  async listPoolDevices(): Promise<PoolDevice[]> {
    return copy(this.poolDevices);
  }

  async getPoolDevice(id: string): Promise<PoolDevice | undefined> {
    const device = this.poolDevices.find((record) => record.id === id);
    return device ? copy(device) : undefined;
  }

  async updatePoolDevice(
    id: string,
    update: PoolDeviceUpdate,
  ): Promise<PoolDevice | undefined> {
    const index = this.poolDevices.findIndex((record) => record.id === id);
    if (index < 0) return undefined;

    this.poolDevices[index] = {
      ...this.poolDevices[index]!,
      ...update,
      updatedAt: new Date(),
    };
    return copy(this.poolDevices[index]!);
  }

  async listPoolSensorReadings(): Promise<PoolSensorReading[]> {
    return copy(
      [...this.poolSensorReadings].sort(
        (left, right) => right.recordedAt.getTime() - left.recordedAt.getTime(),
      ),
    );
  }

  async getPoolSensorReading(
    id: string,
  ): Promise<PoolSensorReading | undefined> {
    const reading = this.poolSensorReadings.find((record) => record.id === id);
    return reading ? copy(reading) : undefined;
  }

  async createPoolSensorReading(
    input: PoolSensorReadingInput,
  ): Promise<PoolSensorReading> {
    const timestamp = new Date();
    const reading: PoolSensorReading = {
      id: randomUUID(),
      ...input,
      recordedAt: timestamp,
    };
    this.poolSensorReadings = [reading, ...this.poolSensorReadings];
    this.updateDeviceStatusesFromReading(reading, timestamp);
    return copy(reading);
  }

  async updatePoolSensorReading(
    id: string,
    update: PoolSensorReadingUpdate,
  ): Promise<PoolSensorReading | undefined> {
    const index = this.poolSensorReadings.findIndex((record) => record.id === id);
    if (index < 0) return undefined;

    const timestamp = new Date();
    this.poolSensorReadings[index] = {
      ...this.poolSensorReadings[index]!,
      ...update,
    };
    this.updateDeviceStatusesFromReading(this.poolSensorReadings[index]!, timestamp);
    return copy(this.poolSensorReadings[index]!);
  }

  private updateDeviceStatusesFromReading(
    reading: PoolSensorReading,
    timestamp: Date,
  ): void {
    this.poolDevices = this.poolDevices.map((device) => {
      if (device.type === "Camera") {
        return {
          ...device,
          status: reading.cameraStatus,
          lastSeen: reading.recordedAt,
          updatedAt: timestamp,
        };
      }
      if (device.type === "Safety Net") {
        return {
          ...device,
          status: reading.safetyNetStatus,
          lastSeen: reading.recordedAt,
          updatedAt: timestamp,
        };
      }
      if (device.id === reading.deviceId) {
        return { ...device, lastSeen: reading.recordedAt, updatedAt: timestamp };
      }
      return device;
    });
  }
}
