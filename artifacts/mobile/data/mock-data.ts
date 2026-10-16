import type { Alert, PoolDevice, PoolStatus } from '@workspace/api-client-react';

function mockOccurredAt(daysAgo: number, hour: number, minute: number): string {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  date.setHours(hour, minute, 0, 0);
  return date.toISOString();
}

export const mockPoolStatus: PoolStatus = {
  status: 'Safe',
  riskScore: 12,
  message: 'All is calm. Enjoy your time together.',
  updatedAt: '8 seconds ago',
  sensorReading: {
    temperature: 28,
    salinity: 'Low',
    depth: 1.4,
    cameraStatus: 'Online',
    safetyNetStatus: 'Lowered',
  },
};

const mockDeviceTime = new Date().toISOString();

export const mockPoolDevices: PoolDevice[] = [
  {
    id: 'camera-garden',
    name: 'Garden Camera',
    type: 'Camera',
    status: 'Online',
    lastSeen: mockDeviceTime,
    createdAt: mockDeviceTime,
    updatedAt: mockDeviceTime,
  },
  {
    id: 'raspberry-pi-main',
    name: 'Raspberry Pi',
    type: 'Raspberry Pi',
    status: 'Offline',
    lastSeen: mockDeviceTime,
    createdAt: mockDeviceTime,
    updatedAt: mockDeviceTime,
  },
  {
    id: 'safety-net-main',
    name: 'Safety Net',
    type: 'Safety Net',
    status: 'Lowered',
    lastSeen: mockDeviceTime,
    createdAt: mockDeviceTime,
    updatedAt: mockDeviceTime,
  },
];

export const mockAlertHistory: Alert[] = [
  {
    id: 'alert-today-1042',
    alertType: 'Possible drowning',
    riskScore: 89,
    time: 'Today · 10:42 AM',
    occurredAt: mockOccurredAt(0, 10, 42),
    status: 'Resolved',
    response: 'Sara',
    category: 'Water safety',
  },
  {
    id: 'alert-current',
    alertType: 'Possible drowning detected',
    riskScore: 92,
    time: 'Today · 9:41 AM',
    occurredAt: mockOccurredAt(0, 9, 41),
    status: 'Active',
    response: null,
    category: 'Water safety',
  },
  {
    id: 'alert-yesterday-1618',
    alertType: 'Unusual movement',
    riskScore: 58,
    time: 'Yesterday · 4:18 PM',
    occurredAt: mockOccurredAt(1, 16, 18),
    status: 'False alarm',
    response: 'Omar',
    category: 'Movement',
  },
  {
    id: 'alert-oct-7',
    alertType: 'Possible drowning',
    riskScore: 91,
    time: 'Oct 7 · 5:06 PM',
    occurredAt: mockOccurredAt(7, 17, 6),
    status: 'False alarm',
    response: 'Sara',
    category: 'Water safety',
  },
  {
    id: 'alert-oct-6',
    alertType: 'Unusual movement',
    riskScore: 62,
    time: 'Oct 6 · 11:24 AM',
    occurredAt: mockOccurredAt(8, 11, 24),
    status: 'Resolved',
    response: 'Omar',
    category: 'Movement',
  },
  {
    id: 'alert-oct-5',
    alertType: 'Unusual movement',
    riskScore: 55,
    time: 'Oct 5 · 3:16 PM',
    occurredAt: mockOccurredAt(9, 15, 16),
    status: 'Resolved',
    response: 'Omar',
    category: 'Movement',
  },
  {
    id: 'alert-oct-4',
    alertType: 'Possible drowning',
    riskScore: 87,
    time: 'Oct 4 · 12:08 PM',
    occurredAt: mockOccurredAt(10, 12, 8),
    status: 'False alarm',
    response: 'Sara',
    category: 'Water safety',
  },
];
