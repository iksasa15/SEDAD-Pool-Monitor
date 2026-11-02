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
import { useApiQueryFreshness, type ApiQueryFreshness } from '@/hooks/use-api-query-freshness';
import {
  getGetAlertHistoryQueryKey,
  getGetNotificationPreferencesQueryKey,
  getGetPoolDevicesQueryKey,
  getGetPoolStatusQueryKey,
  getGetSafetyNetActivityQueryKey,
  useGetSafetyNetActivity,
  useApplySafetyNetAction,
  useGetAlertHistory,
  useGetNotificationPreferences,
  useGetPoolDevices,
  useGetPoolStatus,
  useCreateTestAlert,
  useUpdateNotificationPreferences,
  useUpdatePoolDevice,
  useUpdateAlert,
} from '@workspace/api-client-react';
import type {
  Alert,
  AlertUpdate,
  SafetyNetActivity,
  NotificationPreferences,
  PoolDevice,
  PoolDeviceStatus,
  PoolStatus,
} from '@workspace/api-client-react';
import { mockAlertHistory, mockPoolDevices, mockPoolStatus } from '@/data/mock-data';
import { showSaveError } from '@/utils/showSaveError';

type HistoryFilter = 'All' | 'Real' | 'False alarm';
export type SafetyNetDeviceStatus = PoolDeviceStatus;
export type NotificationPreferenceKey = keyof NotificationPreferences;
export type InAppNotification = {
  id: string;
  title: string;
  message: string;
};

const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  emergencyAlerts: true,
  safetyNetUpdates: true,
  waterConditionAlerts: true,
};
const MOCK_QUERY_REFRESH_MS = 15_000;
const POOL_STATUS_KEY = getGetPoolStatusQueryKey();
const POOL_DEVICES_KEY = getGetPoolDevicesQueryKey();
const queryRetryDelay = (attemptIndex: number) =>
  Math.min(1_000 * 2 ** attemptIndex, 5_000);

function isApiUnavailableError(error: unknown): boolean {
  if (error && typeof error === 'object' && 'status' in error) {
    const status = Number((error as { status: unknown }).status);
    return status >= 500;
  }
  return true;
}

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

export type PoolDataSource = 'api' | 'demo-unavailable' | 'demo-no-data' | 'none';

type AppContextValue = {
  poolStatus: PoolStatus | null;
  poolDataSource: PoolDataSource;
  poolFreshness: ApiQueryFreshness;
  deviceFreshness: ApiQueryFreshness;
  poolLoading: boolean;
  poolError: boolean;
  poolDevices: PoolDevice[];
  poolDevicesLoading: boolean;
  poolDevicesError: boolean;
  poolDevicesUsingMock: boolean;
  poolDevicesSaving: boolean;
  alerts: Alert[];
  safetyNetActivity: SafetyNetActivity[];
  safetyNetActivityLoading: boolean;
  safetyNetActivityError: boolean;
  refreshSafetyNetActivity: () => Promise<boolean>;
  alertsLoading: boolean;
  alertsError: boolean;
  currentAlert: Alert | undefined;
  filter: HistoryFilter;
  notificationPreferences: NotificationPreferences;
  notificationBanner: InAppNotification | null;
  twoStep: boolean;
  safetyNetDeviceStatus: SafetyNetDeviceStatus;
  safetyNetUsingMock: boolean;
  responded: boolean;
  refreshPoolStatus: () => Promise<boolean>;
  refreshAlerts: () => Promise<boolean>;
  refreshPoolDevices: () => Promise<boolean>;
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

export function AppDataProvider({ children, userId = '', responderName = '' }: PropsWithChildren<{ userId?: string; responderName?: string }>) {
  const CURRENT_USER_ID = userId;
  const NOTIFICATION_PREFERENCES_KEY = `@sedad/notification-preferences/${userId}`;
  const alertSoundPlayer = useAudioPlayer(
    require('../assets/sounds/emergency-alert.wav'),
  );
  const vibrationIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const queryClient = useQueryClient();
  const poolStatusQuery = useGetPoolStatus({
    query: {
      queryKey: getGetPoolStatusQueryKey(),
      refetchInterval: MOCK_QUERY_REFRESH_MS,
      retry: 3,
      retryDelay: queryRetryDelay,
    },
  });
  const alertsQuery = useGetAlertHistory({
    query: {
      queryKey: getGetAlertHistoryQueryKey(),
      refetchInterval: MOCK_QUERY_REFRESH_MS,
      retry: 3,
      retryDelay: queryRetryDelay,
    },
  });
  const poolDevicesQuery = useGetPoolDevices({
    query: {
      queryKey: getGetPoolDevicesQueryKey(),
      refetchInterval: MOCK_QUERY_REFRESH_MS,
      retry: 3,
      retryDelay: queryRetryDelay,
    },
  });
  const notificationPreferencesQuery = useGetNotificationPreferences(
    CURRENT_USER_ID,
    {
      query: {
        queryKey: getGetNotificationPreferencesQueryKey(CURRENT_USER_ID),
        retry: 3,
        retryDelay: queryRetryDelay,
      },
    },
  );
  const safetyNetActivityQuery = useGetSafetyNetActivity({
    query: {
      queryKey: getGetSafetyNetActivityQueryKey(),
      refetchInterval: MOCK_QUERY_REFRESH_MS,
      retry: 3,
      retryDelay: queryRetryDelay,
    },
  });
  const manualSafetyNetMutation = useApplySafetyNetAction();
  const poolFreshness = useApiQueryFreshness(POOL_STATUS_KEY, isPoolStatus);
  const deviceFreshness = useApiQueryFreshness(POOL_DEVICES_KEY, Array.isArray);
  const updateAlertMutation = useUpdateAlert();
  const createTestAlertMutation = useCreateTestAlert();
  const updatePoolDeviceMutation = useUpdatePoolDevice();
  const updateNotificationPreferencesMutation =
    useUpdateNotificationPreferences();
  const alerts = Array.isArray(alertsQuery.data)
    ? alertsQuery.data.filter(isAlert)
    : alertsQuery.isError && isApiUnavailableError(alertsQuery.error)
      ? mockAlertHistory
      : [];
  const apiPoolStatus = isPoolStatus(poolStatusQuery.data) ? poolStatusQuery.data : null;
  const poolDataSource: PoolDataSource = apiPoolStatus
    ? 'api'
    : poolStatusQuery.isSuccess
      ? 'demo-no-data'
      : poolStatusQuery.isError && isApiUnavailableError(poolStatusQuery.error)
        ? 'demo-unavailable'
        : 'none';
  const poolStatus = apiPoolStatus ??
    (poolDataSource === 'demo-no-data' || poolDataSource === 'demo-unavailable' ? mockPoolStatus : null);
  const poolDevicesUsingMock = !Array.isArray(poolDevicesQuery.data) &&
    poolDevicesQuery.isError && isApiUnavailableError(poolDevicesQuery.error);
  const poolDevices = Array.isArray(poolDevicesQuery.data)
    ? poolDevicesQuery.data
    : poolDevicesQuery.isError &&
        isApiUnavailableError(poolDevicesQuery.error)
      ? mockPoolDevices
      : [];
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
  const safetyNetDevice = poolDevices.find(
    (device) => device.type === 'Safety Net',
  );
  const deviceSafetyNetStatus = safetyNetDevice?.status;
  const [filter, setFilter] = useState<HistoryFilter>('All');
  const [offlineNotificationPreferences, setOfflineNotificationPreferences] =
    useState<NotificationPreferences | null>(null);
  const notificationPreferences =
    notificationPreferencesQuery.data ??
    (notificationPreferencesQuery.isError &&
    isApiUnavailableError(notificationPreferencesQuery.error)
      ? offlineNotificationPreferences ?? DEFAULT_NOTIFICATION_PREFERENCES
      : DEFAULT_NOTIFICATION_PREFERENCES);
  const [notificationBanner, setNotificationBanner] =
    useState<InAppNotification | null>(null);
  const [twoStep, setTwoStep] = useState(false);
  const [manualSafetyNetStatus, setManualSafetyNetStatus] = useState<
    Exclude<SafetyNetDeviceStatus, 'Online' | 'Offline'> | null
  >(null);
  const safetyNetDeviceStatus =
    manualSafetyNetStatus ??
    deviceSafetyNetStatus ??
    poolStatus?.sensorReading.safetyNetStatus ??
    alertBasedSafetyNetStatus;
  const safetyNetUsingMock = manualSafetyNetStatus === null &&
    deviceSafetyNetStatus != null && poolDevicesUsingMock;

  useEffect(() => {
    let active = true;

    const loadNotificationPreferences = async () => {
      try {
        const saved = await AsyncStorage.getItem(NOTIFICATION_PREFERENCES_KEY);
        if (saved && active && !notificationPreferencesQuery.data) {
          setOfflineNotificationPreferences(parseNotificationPreferences(saved));
        }
      } catch (error) {
        console.warn('Could not load saved notification settings.', error);
      }
    };

    void loadNotificationPreferences();
    return () => {
      active = false;
    };
  }, [notificationPreferencesQuery.data]);

  useEffect(() => {
    const preferences = notificationPreferencesQuery.data;
    if (!preferences) return;

    setOfflineNotificationPreferences(preferences);
    AsyncStorage.setItem(
      NOTIFICATION_PREFERENCES_KEY,
      JSON.stringify(preferences),
    ).catch((error: unknown) => {
      console.warn('Could not cache notification settings.', error);
    });
  }, [notificationPreferencesQuery.data]);

  useEffect(() => {
    alertSoundPlayer.volume = 1;
    alertSoundPlayer.loop = true;
  }, [alertSoundPlayer]);

  const toggleNotificationPreference = useCallback(
    (key: NotificationPreferenceKey) => {
      const next = {
        ...notificationPreferences,
        [key]: !notificationPreferences[key],
      };
      const queryKey = getGetNotificationPreferencesQueryKey(CURRENT_USER_ID);
      setOfflineNotificationPreferences(next);
      queryClient.setQueryData<NotificationPreferences>(queryKey, next);
      AsyncStorage.setItem(
        NOTIFICATION_PREFERENCES_KEY,
        JSON.stringify(next),
      ).catch((error: unknown) => {
        console.warn('Could not cache notification settings.', error);
      });

      void updateNotificationPreferencesMutation
        .mutateAsync({ id: CURRENT_USER_ID, data: next })
        .then((saved) => {
          queryClient.setQueryData<NotificationPreferences>(queryKey, saved);
          setOfflineNotificationPreferences(saved);
        })
        .catch((error: unknown) => {
          if (isApiUnavailableError(error)) return;

          queryClient.setQueryData<NotificationPreferences>(
            queryKey,
            notificationPreferences,
          );
          setOfflineNotificationPreferences(notificationPreferences);
          void AsyncStorage.setItem(
            NOTIFICATION_PREFERENCES_KEY,
            JSON.stringify(notificationPreferences),
          );
        });
    },
    [
      notificationPreferences,
      queryClient,
      updateNotificationPreferencesMutation.mutateAsync,
    ],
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

  const setSafetyNetStatus = useCallback(
    async (status: 'Raised' | 'Lowered', manual = false) => {
      const device =
        poolDevices.find((item) => item.type === 'Safety Net') ??
        (poolDevicesQuery.isError
          ? mockPoolDevices.find((item) => item.type === 'Safety Net')
          : undefined);
      if (!device) throw new Error('Safety Net data is not loaded. Please retry.');

      const queryKey = getGetPoolDevicesQueryKey();
      const previousDevices = queryClient.getQueryData<PoolDevice[]>(queryKey);
      setManualSafetyNetStatus(status);
      if (previousDevices) {
        queryClient.setQueryData<PoolDevice[]>(queryKey, previousDevices.map((item) =>
          item.id === device.id ? { ...item, status } : item,
        ));
      }

      try {
        const saveDevice = manual
          ? manualSafetyNetMutation.mutateAsync
          : updatePoolDeviceMutation.mutateAsync;
        const updated = await saveDevice({
          id: device.id,
          data: { status },
        });
        queryClient.setQueryData<PoolDevice[]>(queryKey, (current) =>
          (current ?? [updated]).map((item) =>
            item.id === updated.id ? updated : item,
          ),
        );
        setManualSafetyNetStatus(null);
        if (manual) {
          await queryClient.invalidateQueries({ queryKey: getGetSafetyNetActivityQueryKey() });
        }
        await queryClient.invalidateQueries({ queryKey });
      } catch (error) {
        setManualSafetyNetStatus(null);
        if (previousDevices) {
          queryClient.setQueryData<PoolDevice[]>(queryKey, previousDevices);
        }
        throw error;
      }
    },
    [
      poolDevices,
      poolDevicesQuery.isError,
      queryClient,
      updatePoolDeviceMutation.mutateAsync,
      manualSafetyNetMutation.mutateAsync,
    ],
  );

  const raiseSafetyNet = useCallback(() => {
    void setSafetyNetStatus('Raised', true).catch((error: unknown) => {
      showSaveError('Safety Net change was not saved', error instanceof Error ? error.message : 'Please retry.');
    });
  }, [setSafetyNetStatus]);

  const lowerSafetyNet = useCallback(() => {
    void setSafetyNetStatus('Lowered', true).catch((error: unknown) => {
      showSaveError('Safety Net change was not saved', error instanceof Error ? error.message : 'Please retry.');
    });
  }, [setSafetyNetStatus]);

  const triggerEmergencyAlert = useCallback(async () => {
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
    try {
      const savedAlert = await createTestAlertMutation.mutateAsync({
        data: { safetyNetDeviceId: safetyNetDevice?.id },
      });
      if (!isAlert(savedAlert)) {
        throw new Error('The test alert API returned no usable alert record.');
      }

      queryClient.setQueryData<Alert[]>(
        getGetAlertHistoryQueryKey(),
        (current) => [
          savedAlert,
          ...(Array.isArray(current)
            ? current.filter((alert) => alert.id !== savedAlert.id)
            : []),
        ],
      );
      await queryClient.invalidateQueries({
        queryKey: getGetAlertHistoryQueryKey(),
      });
      try {
        await setSafetyNetStatus('Raised');
      } catch (error) {
        console.warn('Could not update the Safety Net for the saved alert.', error);
      }
    } catch (error) {
      stopAlertEffects();
      throw error;
    }
  }, [
    createTestAlertMutation.mutateAsync,
    safetyNetDevice?.id,
    notificationPreferences.emergencyAlerts,
    queryClient,
    setSafetyNetStatus,
    startAlertEffects,
    stopAlertEffects,
  ]);

  const refreshPoolStatus = useCallback(async () => {
    const [statusResult, deviceResult] = await Promise.all([
      poolStatusQuery.refetch(),
      poolDevicesQuery.refetch(),
    ]);
    return !statusResult.error && !deviceResult.error;
  }, [poolDevicesQuery.refetch, poolStatusQuery.refetch]);

  const refreshAlerts = useCallback(async () => {
    const result = await alertsQuery.refetch();
    return !result.error;
  }, [alertsQuery.refetch]);

  const refreshSafetyNetActivity = useCallback(async () => {
    const result = await safetyNetActivityQuery.refetch();
    return !result.error;
  }, [safetyNetActivityQuery.refetch]);

  const refreshPoolDevices = useCallback(async () => {
    const result = await poolDevicesQuery.refetch();
    return !result.error;
  }, [poolDevicesQuery.refetch]);

  const updateCurrentAlert = useCallback(
    async (update: AlertUpdate) => {
      if (!currentAlert) {
        throw new Error('There is no active alert to update.');
      }

      const updatedAlert = await updateAlertMutation.mutateAsync({
        id: currentAlert.id,
        data: update,
      });
      queryClient.setQueryData<Alert[]>(
        getGetAlertHistoryQueryKey(),
        (current) =>
          Array.isArray(current)
            ? current.map((alert) =>
                alert.id === updatedAlert.id ? updatedAlert : alert,
              )
            : [updatedAlert],
      );
      await queryClient.invalidateQueries({
        queryKey: getGetAlertHistoryQueryKey(),
      });
    },
    [currentAlert, queryClient, updateAlertMutation],
  );

  const respondToAlert = useCallback(async () => {
    stopAlertEffects();
    await updateCurrentAlert({ status: 'Responded', response: responderName });
  }, [stopAlertEffects, updateCurrentAlert]);

  const reportFalseAlarm = useCallback(async () => {
    stopAlertEffects();
    await updateCurrentAlert({ status: 'False alarm', response: responderName });
    await setSafetyNetStatus('Lowered');
  }, [setSafetyNetStatus, stopAlertEffects, updateCurrentAlert]);

  const value = useMemo(
    () => ({
      poolStatus,
      poolDataSource,
      poolFreshness,
      deviceFreshness,
      poolLoading: poolStatusQuery.isLoading,
      poolError: poolStatusQuery.isError,
      poolDevices,
      poolDevicesLoading: poolDevicesQuery.isLoading,
      poolDevicesError: poolDevicesQuery.isError,
      poolDevicesUsingMock,
      poolDevicesSaving: updatePoolDeviceMutation.isPending || manualSafetyNetMutation.isPending,
      safetyNetActivity: safetyNetActivityQuery.data ?? [],
      safetyNetActivityLoading: safetyNetActivityQuery.isLoading,
      safetyNetActivityError: safetyNetActivityQuery.isError,
      refreshSafetyNetActivity,
      alerts,
      alertsLoading: alertsQuery.isLoading,
      alertsError: alertsQuery.isError,
      currentAlert,
      filter,
      notificationPreferences,
      notificationBanner,
      twoStep,
      safetyNetDeviceStatus,
      safetyNetUsingMock,
      responded: currentAlert?.status === 'Responded',
      refreshPoolStatus,
      refreshAlerts,
      refreshPoolDevices,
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
      poolDataSource,
      poolFreshness,
      deviceFreshness,
      poolStatusQuery.isLoading,
      poolStatusQuery.isError,
      poolDevices,
      poolDevicesQuery.isLoading,
      poolDevicesQuery.isError,
      poolDevicesQuery.data,
      poolDevicesQuery.error,
      poolDevicesUsingMock,
      updatePoolDeviceMutation.isPending,
      manualSafetyNetMutation.isPending,
      safetyNetActivityQuery.data,
      safetyNetActivityQuery.isLoading,
      safetyNetActivityQuery.isError,
      refreshSafetyNetActivity,
      alerts,
      alertsQuery.isLoading,
      alertsQuery.isError,
      currentAlert,
      filter,
      notificationPreferences,
      notificationBanner,
      twoStep,
      safetyNetDeviceStatus,
      safetyNetUsingMock,
      refreshPoolStatus,
      refreshAlerts,
      refreshPoolDevices,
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
