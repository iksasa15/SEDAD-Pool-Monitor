import type {
  EmergencyContact,
  FamilyMember,
  NotificationPreferences,
  PoolDevice,
  PoolSensorReading,
  User,
} from "@workspace/api-zod";

const seededAt = new Date();
const minutesAgo = (minutes: number) =>
  new Date(seededAt.getTime() - minutes * 60_000);

export const seededUsers: User[] = [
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

export const seededNotificationPreferences: NotificationPreferences = {
  emergencyAlerts: true,
  safetyNetUpdates: true,
  waterConditionAlerts: true,
};

export const seededFamilyMembers: FamilyMember[] = [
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

export const seededEmergencyContacts: EmergencyContact[] = [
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

export const seededPoolDevices: PoolDevice[] = [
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

export const seededSensorReadings: PoolSensorReading[] = [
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
