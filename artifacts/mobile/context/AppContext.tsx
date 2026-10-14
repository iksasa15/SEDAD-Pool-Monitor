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
  useUpdateAlert,
} from '@workspace/api-client-react';
import type { Alert, AlertUpdate, PoolStatus } from '@workspace/api-client-react';

type HistoryFilter = 'All' | 'Real' | 'False alarm';
const MOCK_QUERY_REFRESH_MS = 15_000;
const queryRetryDelay = (attemptIndex: number) =>
  Math.min(1_000 * 2 ** attemptIndex, 5_000);

type AppContextValue = {
  poolStatus: PoolStatus | undefined;
  poolLoading: boolean;
  poolError: boolean;
  alerts: Alert[];
  alertsLoading: boolean;
  alertsError: boolean;
  currentAlert: Alert | undefined;
  filter: HistoryFilter;
  notifications: boolean;
  twoStep: boolean;
  responded: boolean;
  refreshPoolStatus: () => Promise<boolean>;
  refreshAlerts: () => Promise<boolean>;
  setFilter: (filter: HistoryFilter) => void;
  toggleNotifications: () => void;
  toggleTwoStep: () => void;
  respondToAlert: () => Promise<void>;
  reportFalseAlarm: () => Promise<void>;
};

const AppContext = createContext<AppContextValue | null>(null);

export function AppDataProvider({ children }: PropsWithChildren) {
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
  const updateAlertMutation = useUpdateAlert();
  const alerts = alertsQuery.data ?? [];
  const currentAlert = alerts.find(
    (alert) => alert.status === 'Active' || alert.status === 'On the way',
  );
  const [filter, setFilter] = useState<HistoryFilter>('All');
  const [notifications, setNotifications] = useState(true);
  const [twoStep, setTwoStep] = useState(false);

  const toggleNotifications = useCallback(() => {
    setNotifications((value) => !value);
  }, []);

  const toggleTwoStep = useCallback(() => {
    setTwoStep((value) => !value);
  }, []);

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

      await updateAlertMutation.mutateAsync({
        id: currentAlert.id,
        data: update,
      });
      await queryClient.invalidateQueries({
        queryKey: getGetAlertHistoryQueryKey(),
      });
    },
    [currentAlert, queryClient, updateAlertMutation],
  );

  const respondToAlert = useCallback(
    () => updateCurrentAlert({ status: 'On the way', response: 'Sara' }),
    [updateCurrentAlert],
  );

  const reportFalseAlarm = useCallback(
    () => updateCurrentAlert({ status: 'False alarm', response: 'Sara' }),
    [updateCurrentAlert],
  );

  const value = useMemo(
    () => ({
      poolStatus: poolStatusQuery.data,
      poolLoading: poolStatusQuery.isLoading,
      poolError: poolStatusQuery.isError,
      alerts,
      alertsLoading: alertsQuery.isLoading,
      alertsError: alertsQuery.isError,
      currentAlert,
      filter,
      notifications,
      twoStep,
      responded: currentAlert?.status === 'On the way',
      refreshPoolStatus,
      refreshAlerts,
      setFilter,
      toggleNotifications,
      toggleTwoStep,
      respondToAlert,
      reportFalseAlarm,
    }),
    [
      poolStatusQuery.data,
      poolStatusQuery.isLoading,
      poolStatusQuery.isError,
      alerts,
      alertsQuery.isLoading,
      alertsQuery.isError,
      currentAlert,
      filter,
      notifications,
      twoStep,
      refreshPoolStatus,
      refreshAlerts,
      toggleNotifications,
      toggleTwoStep,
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
