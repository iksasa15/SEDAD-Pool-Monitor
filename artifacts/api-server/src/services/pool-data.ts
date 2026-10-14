import type { Alert, AlertUpdate, PoolStatus } from "@workspace/api-zod";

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

let alerts: Alert[] = [
  {
    id: "alert-today-1042",
    alertType: "Possible drowning",
    riskScore: 89,
    time: "Today · 10:42 AM",
    status: "Resolved",
    response: "Sara",
  },
  {
    id: "alert-current",
    alertType: "Possible drowning detected",
    riskScore: 92,
    time: "Today · 9:41 AM",
    status: "Active",
    response: null,
  },
  {
    id: "alert-yesterday-1618",
    alertType: "Unusual movement",
    riskScore: 58,
    time: "Yesterday · 4:18 PM",
    status: "False alarm",
    response: "Omar",
  },
  {
    id: "alert-oct-7",
    alertType: "Possible drowning",
    riskScore: 91,
    time: "Oct 7 · 5:06 PM",
    status: "False alarm",
    response: "Sara",
  },
  {
    id: "alert-oct-6",
    alertType: "Unusual movement",
    riskScore: 62,
    time: "Oct 6 · 11:24 AM",
    status: "Resolved",
    response: "Omar",
  },
  {
    id: "alert-oct-5",
    alertType: "Unusual movement",
    riskScore: 55,
    time: "Oct 5 · 3:16 PM",
    status: "Resolved",
    response: "Omar",
  },
  {
    id: "alert-oct-4",
    alertType: "Possible drowning",
    riskScore: 87,
    time: "Oct 4 · 12:08 PM",
    status: "False alarm",
    response: "Sara",
  },
];

export async function getCurrentPoolStatus(): Promise<PoolStatus> {
  return {
    ...poolStatus,
    sensorReading: { ...poolStatus.sensorReading },
  };
}

export async function getAlertHistory(): Promise<Alert[]> {
  return alerts.map((alert) => ({ ...alert }));
}

export async function updateAlert(
  id: string,
  update: AlertUpdate,
): Promise<Alert | undefined> {
  const alertIndex = alerts.findIndex((alert) => alert.id === id);
  if (alertIndex < 0) return undefined;

  const updatedAlert: Alert = { ...alerts[alertIndex], ...update };
  alerts = alerts.map((alert, index) =>
    index === alertIndex ? updatedAlert : alert,
  );

  return { ...updatedAlert };
}
