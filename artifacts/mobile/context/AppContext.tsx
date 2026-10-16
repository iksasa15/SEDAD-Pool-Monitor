import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAudioPlayer } from 'expo-audio';
import * as Haptics from 'expo-haptics';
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
export type NotificationPreferences = {
  emergencyAlerts: boolean;
  safetyNetUpdates: boolean;
  waterConditionAlerts: boolean;
};
export type NotificationPreferenceKey = keyof NotificationPreferences;
export type InAppNotification = {
  id: string;
  title: string;
  message: string;
};

const NOTIFICATION_PREFERENCES_KEY = '@sedad/notification-preferences';
const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  emergencyAlerts: true,
  safetyNetUpdates: true,
  waterConditionAlerts: true,
};
const MOCK_QUERY_REFRESH_MS = 15_000;
const queryRetryDelay = (attemptIndex: number) =>
  Math.min(1_000 * 2 ** attemptIndex, 5_000);

function parseNotificationPreferences(raw: string): NotificationPreferences {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object') {
    return DEFAULT_NOTIFICATION_PREFERENCES;
  }

  const values = parsed as Partial<NotificationPreferences>;
  return {
    emergencyAlerts:
      typeof values.emergencyAlerts === 'boolean'
        ? values.emergencyAlerts
        : DEFAULT_NOTIFICATION_PREFERENCES.emergencyAlerts,
    safetyNetUpdates:
      typeof values.safetyNetUpdates === 'boolean'
        ? values.safetyNetUpdates
        : DEFAULT_NOTIFICATION_PREFERENCES.safetyNetUpdates,
    waterConditionAlerts:
      typeof values.waterConditionAlerts === 'boolean'
        ? values.waterConditionAlerts
        : DEFAULT_NOTIFICATION_PREFERENCES.waterConditionAlerts,
  };
}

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
  notificationPreferences: NotificationPreferences;
  notificationBanner: InAppNotification | null;
  twoStep: boolean;
  safetyNetDeviceStatus: SafetyNetDeviceStatus;
  responded: boolean;
  refreshPoolStatus: () => Promise<boolean>;
  refreshAlerts: () => Promise<boolean>;
  setFilter: (filter: HistoryFilter) => void;
  toggleNotificationPreference: (key: NotificationPreferenceKey) => void;
  toggleTwoStep: () => void;
  raiseSafetyNet: () => void;
  lowerSafetyNet: () => void;
  triggerEmergencyAlert: () => Promise<void>;
  respondToAlert: () => Promise<void>;
  reportFalseAlarm: () => Promise<void>;
};

const AppContext = createContext<AppContextValue | null>(null);

export function AppDataProvider({ children }: PropsWithChildren) {
  const alertSoundPlayer = useAudioPlayer(
    require('../assets/sounds/emergency-alert.wav'),
  );
  const vibrationIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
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
  const [notificationPreferences, setNotificationPreferences] =
    useState<NotificationPreferences>(DEFAULT_NOTIFICATION_PREFERENCES);
  const [notificationPreferencesLoaded, setNotificationPreferencesLoaded] =
    useState(false);
  const [notificationBanner, setNotificationBanner] =
    useState<InAppNotification | null>(null);
  const [twoStep, setTwoStep] = useState(false);
  const [manualSafetyNetStatus, setManualSafetyNetStatus] = useState<
    Exclude<SafetyNetDeviceStatus, 'Online'> | null
  >(null);
  const safetyNetDeviceStatus = manualSafetyNetStatus ?? alertBasedSafetyNetStatus;

  useEffect(() => {
    let active = true;

    const loadNotificationPreferences = async () => {
      try {
        const saved = await AsyncStorage.getItem(NOTIFICATION_PREFERENCES_KEY);
        if (saved && active) {
          setNotificationPreferences(parseNotificationPreferences(saved));
        }
      } catch (error) {
        console.warn('Could not load saved notification settings.', error);
      } finally {
        if (active) setNotificationPreferencesLoaded(true);
      }
    };

    void loadNotificationPreferences();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!notificationPreferencesLoaded) return;

    AsyncStorage.setItem(
      NOTIFICATION_PREFERENCES_KEY,
      JSON.stringify(notificationPreferences),
    ).catch((error: unknown) => {
      console.warn('Could not save notification settings.', error);
    });
  }, [notificationPreferences, notificationPreferencesLoaded]);

  useEffect(() => {
    alertSoundPlayer.volume = 1;
    alertSoundPlayer.loop = true;
  }, [alertSoundPlayer]);

  const toggleNotificationPreference = useCallback(
    (key: NotificationPreferenceKey) => {
      setNotificationPreferences((current) => ({
        ...current,
        [key]: !current[key],
      }));
    },
    [],
  );

  const stopAlertEffects = useCallback(() => {
    alertSoundPlayer.pause();
    void alertSoundPlayer.seekTo(0).catch((error: unknown) => {
      console.warn('Could not reset the emergency alert sound.', error);
    });
    if (vibrationIntervalRef.current) {
      clearInterval(vibrationIntervalRef.current);
      vibrationIntervalRef.current = null;
    }
    setNotificationBanner(null);
  }, [alertSoundPlayer]);

  const startAlertEffects = useCallback(() => {
    alertSoundPlayer.volume = 1;
    alertSoundPlayer.loop = true;
    void alertSoundPlayer.seekTo(0).catch((error: unknown) => {
      console.warn('Could not rewind the emergency alert sound.', error);
    });
    alertSoundPlayer.play();

    if (vibrationIntervalRef.current) {
      clearInterval(vibrationIntervalRef.current);
    }
    const vibrate = () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(
        (error: unknown) => {
          console.warn('Could not play emergency vibration feedback.', error);
        },
      );
    };
    vibrate();
    vibrationIntervalRef.current = setInterval(vibrate, 850);
  }, [alertSoundPlayer]);

  useEffect(
    () => () => {
      alertSoundPlayer.pause();
      if (vibrationIntervalRef.current) {
        clearInterval(vibrationIntervalRef.current);
      }
    },
    [alertSoundPlayer],
  );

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
    if (notificationPreferences.emergencyAlerts) {
      setNotificationBanner({
        id: `emergency-${Date.now()}`,
        title: 'Emergency alert',
        message: 'Possible drowning detected · Risk 92/100',
      });
      try {
        startAlertEffects();
      } catch (error) {
        console.warn('Could not play the emergency alert sound.', error);
      }
    }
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
  }, [
    createTestAlertMutation.mutateAsync,
    notificationPreferences.emergencyAlerts,
    queryClient,
    startAlertEffects,
  ]);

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

  const respondToAlert = useCallback(async () => {
    stopAlertEffects();
    await updateCurrentAlert({ status: 'Responded', response: 'Sara' });
  }, [stopAlertEffects, updateCurrentAlert]);

  const reportFalseAlarm = useCallback(async () => {
    stopAlertEffects();
    await updateCurrentAlert({ status: 'False alarm', response: 'Sara' });
    setManualSafetyNetStatus('Lowered');
  }, [stopAlertEffects, updateCurrentAlert]);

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
      notificationPreferences,
      notificationBanner,
      twoStep,
      safetyNetDeviceStatus,
      responded: currentAlert?.status === 'Responded',
      refreshPoolStatus,
      refreshAlerts,
      setFilter,
      toggleNotificationPreference,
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
      notificationPreferences,
      notificationBanner,
      twoStep,
      safetyNetDeviceStatus,
      refreshPoolStatus,
      refreshAlerts,
      toggleNotificationPreference,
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
