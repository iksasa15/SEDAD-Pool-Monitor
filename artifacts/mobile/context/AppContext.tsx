import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type PropsWithChildren,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetAlertHistoryQueryKey,
  getGetPoolStatusQueryKey,
  useGetAlertHistory,
  useGetPoolStatus,
  useCreateTestAlert,
  useUpdateAlert,
} from '@workspace/api-client-react';
import type { Alert, AlertUpdate, PoolStatus } from '@workspace/api-client-react';
import { mockAlertHistory, mockPoolStatus } from '@/data/mock-data';

type HistoryFilter = 'All' | 'Real' | 'False alarm';
export type SafetyNetDeviceStatus = 'Online' | 'Raised' | 'Lowered';
const MOCK_QUERY_REFRESH_MS = 15_000;
const queryRetryDelay = (attemptIndex: number) =>
  Math.min(1_000 * 2 ** attemptIndex, 5_000);

function isPoolStatus(value: unknown): value is PoolStatus {
  if (!value || typeof value !== 'object') return false;

  const candidate = value as Record<string, unknown>;
  const reading = candidate.sensorReading;
  if (!reading || typeof reading !== 'object') return false;

  const sensor = reading as Record<string, unknown>;
  return (
    ['Safe', 'Warning', 'Danger'].includes(String(candidate.status)) &&
    typeof candidate.riskScore === 'number' &&
    typeof candidate.message === 'string' &&
    typeof candidate.updatedAt === 'string' &&
    typeof sensor.temperature === 'number' &&
    ['Low', 'Normal', 'High'].includes(String(sensor.salinity)) &&
    typeof sensor.depth === 'number' &&
    ['Online', 'Offline'].includes(String(sensor.cameraStatus)) &&
    ['Lowered', 'Raised'].includes(String(sensor.safetyNetStatus))
  );
}

function isAlert(value: unknown): value is Alert {
  if (!value || typeof value !== 'object') return false;

  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.alertType === 'string' &&
    typeof candidate.riskScore === 'number' &&
    typeof candidate.time === 'string' &&
    ['Active', 'On the way', 'Responded', 'Resolved', 'False alarm'].includes(
      String(candidate.status),
    ) &&
    (candidate.response === null || typeof candidate.response === 'string')
  );
}

type AppContextValue = {
  poolStatus: PoolStatus;
  poolLoading: boolean;
  poolError: boolean;
  alerts: Alert[];
  alertsLoading: boolean;
  alertsError: boolean;
  currentAlert: Alert | undefined;
  filter: HistoryFilter;
  notifications: boolean;
  twoStep: boolean;
  safetyNetDeviceStatus: SafetyNetDeviceStatus;
  responded: boolean;
  refreshPoolStatus: () => Promise<boolean>;
  refreshAlerts: () => Promise<boolean>;
  setFilter: (filter: HistoryFilter) => void;
  toggleNotifications: () => void;
  toggleTwoStep: () => void;
  raiseSafetyNet: () => void;
  lowerSafetyNet: () => void;
  triggerEmergencyAlert: () => Promise<void>;
  respondToAlert: () => Promise<void>;
  reportFalseAlarm: () => Promise<void>;
};

const AppContext = createContext<AppContextValue | null>(null);

export function AppDataProvider({ children }: PropsWithChildren) {
  const queryClient = useQueryClient();
  const poolStatusQuery = useGetPoolStatus({
    query: {
      queryKey: getGetPoolStatusQueryKey(),
      initialData: mockPoolStatus,
      refetchInterval: MOCK_QUERY_REFRESH_MS,
      retry: 3,
      retryDelay: queryRetryDelay,
    },
  });
  const alertsQuery = useGetAlertHistory({
    query: {
      queryKey: getGetAlertHistoryQueryKey(),
      initialData: mockAlertHistory,
      refetchInterval: MOCK_QUERY_REFRESH_MS,
      retry: 3,
      retryDelay: queryRetryDelay,
    },
  });
  const updateAlertMutation = useUpdateAlert();
  const createTestAlertMutation = useCreateTestAlert();
  const [localTestAlerts, setLocalTestAlerts] = useState<Alert[]>([]);
  const responseAlerts = Array.isArray(alertsQuery.data)
    ? alertsQuery.data.filter(isAlert)
    : [];
  const storedAlerts = responseAlerts.length > 0 ? responseAlerts : mockAlertHistory;
  const alerts = [
    ...localTestAlerts,
    ...storedAlerts.filter(
      (alert) => !localTestAlerts.some((localAlert) => localAlert.id === alert.id),
    ),
  ];
  const poolStatus = isPoolStatus(poolStatusQuery.data)
    ? poolStatusQuery.data
    : mockPoolStatus;
  const currentAlert = alerts.find(
    (alert) =>
      alert.status === 'Active' ||
      alert.status === 'On the way' ||
      alert.status === 'Responded',
  );
  const testEmergencyAlert = alerts.find(
    (alert) => alert.category === 'Safety test',
  );
  const alertBasedSafetyNetStatus: SafetyNetDeviceStatus =
    testEmergencyAlert?.status === 'False alarm'
      ? 'Lowered'
      : testEmergencyAlert &&
          ['Active', 'On the way', 'Responded'].includes(testEmergencyAlert.status)
        ? 'Raised'
        : 'Online';
  const [filter, setFilter] = useState<HistoryFilter>('All');
  const [notifications, setNotifications] = useState(true);
  const [twoStep, setTwoStep] = useState(false);
  const [manualSafetyNetStatus, setManualSafetyNetStatus] = useState<
    Exclude<SafetyNetDeviceStatus, 'Online'> | null
  >(null);
  const safetyNetDeviceStatus = manualSafetyNetStatus ?? alertBasedSafetyNetStatus;

  const toggleNotifications = useCallback(() => {
    setNotifications((value) => !value);
  }, []);

  const toggleTwoStep = useCallback(() => {
    setTwoStep((value) => !value);
  }, []);

  const raiseSafetyNet = useCallback(() => {
    setManualSafetyNetStatus('Raised');
  }, []);

  const lowerSafetyNet = useCallback(() => {
    setManualSafetyNetStatus('Lowered');
  }, []);

  const triggerEmergencyAlert = useCallback(async () => {
    setManualSafetyNetStatus('Raised');
    const occurredAt = new Date();
    const localAlert: Alert = {
      id: `local-test-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`,
      alertType: 'Possible drowning detected',
      riskScore: 92,
      time: `Today · ${occurredAt.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
      })}`,
      occurredAt: occurredAt.toISOString(),
      status: 'Active',
      response: null,
      category: 'Safety test',
    };

    setLocalTestAlerts((current) => [localAlert, ...current]);

    try {
      const savedAlert = await createTestAlertMutation.mutateAsync();
      if (!isAlert(savedAlert)) {
        throw new Error('The test alert API returned no usable alert record.');
      }

      setLocalTestAlerts((current) =>
        current.filter((alert) => alert.id !== localAlert.id),
      );
      queryClient.setQueryData<Alert[]>(
        getGetAlertHistoryQueryKey(),
        (current) => [
          savedAlert,
          ...(Array.isArray(current)
            ? current.filter((alert) => alert.id !== savedAlert.id)
            : []),
        ],
      );
      void queryClient.invalidateQueries({
        queryKey: getGetAlertHistoryQueryKey(),
      });
    } catch {
      // Keep the local mock alert in History if the API is unavailable.
    }
  }, [createTestAlertMutation.mutateAsync, queryClient]);

  const refreshPoolStatus = useCallback(async () => {
    const result = await poolStatusQuery.refetch();
    return !result.error;
  }, [poolStatusQuery.refetch]);

  const refreshAlerts = useCallback(async () => {
    const result = await alertsQuery.refetch();
    return !result.error;
  }, [alertsQuery.refetch]);

  const updateCurrentAlert = useCallback(
    async (update: AlertUpdate) => {
      if (!currentAlert) {
        throw new Error('There is no active alert to update.');
      }

      try {
        const updatedAlert = await updateAlertMutation.mutateAsync({
          id: currentAlert.id,
          data: update,
        });
        setLocalTestAlerts((current) =>
          current.filter((alert) => alert.id !== currentAlert.id),
        );
        queryClient.setQueryData<Alert[]>(
          getGetAlertHistoryQueryKey(),
          (current) =>
            Array.isArray(current)
              ? current.map((alert) =>
                  alert.id === updatedAlert.id ? updatedAlert : alert,
                )
              : [updatedAlert],
        );
        void queryClient.invalidateQueries({
          queryKey: getGetAlertHistoryQueryKey(),
        });
      } catch (error) {
        const localAlert = localTestAlerts.find(
          (alert) => alert.id === currentAlert.id,
        );
        if (!localAlert) throw error;

        setLocalTestAlerts((current) =>
          current.map((alert) =>
            alert.id === currentAlert.id
              ? { ...alert, status: update.status, response: update.response }
              : alert,
          ),
        );
      }
    },
    [currentAlert, localTestAlerts, queryClient, updateAlertMutation],
  );

  const respondToAlert = useCallback(
    () => updateCurrentAlert({ status: 'Responded', response: 'Sara' }),
    [updateCurrentAlert],
  );

  const reportFalseAlarm = useCallback(async () => {
    await updateCurrentAlert({ status: 'False alarm', response: 'Sara' });
    setManualSafetyNetStatus('Lowered');
  }, [updateCurrentAlert]);

  const value = useMemo(
    () => ({
      poolStatus,
      poolLoading: false,
      poolError: false,
      alerts,
      alertsLoading: false,
      alertsError: false,
      currentAlert,
      filter,
      notifications,
      twoStep,
      safetyNetDeviceStatus,
      responded: currentAlert?.status === 'Responded',
      refreshPoolStatus,
      refreshAlerts,
      setFilter,
      toggleNotifications,
      toggleTwoStep,
      raiseSafetyNet,
      lowerSafetyNet,
      triggerEmergencyAlert,
      respondToAlert,
      reportFalseAlarm,
    }),
    [
      poolStatus,
      alerts,
      alertsQuery.isLoading,
      alertsQuery.isError,
      currentAlert,
      filter,
      notifications,
      twoStep,
      safetyNetDeviceStatus,
      refreshPoolStatus,
      refreshAlerts,
      toggleNotifications,
      toggleTwoStep,
      raiseSafetyNet,
      lowerSafetyNet,
      triggerEmergencyAlert,
      respondToAlert,
      reportFalseAlarm,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useAppData() {
  const value = useContext(AppContext);
  if (!value) {
    throw new Error('useAppData must be used inside AppDataProvider');
  }
  return value;
}
