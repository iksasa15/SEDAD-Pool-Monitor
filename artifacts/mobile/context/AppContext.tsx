import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type PropsWithChildren,
} from 'react';
import { initialEvents, type EventKind, type PoolEvent } from '@/data/events';

type HistoryFilter = 'All' | EventKind;

type AppContextValue = {
  events: PoolEvent[];
  filter: HistoryFilter;
  notifications: boolean;
  twoStep: boolean;
  responded: boolean;
  setFilter: (filter: HistoryFilter) => void;
  toggleNotifications: () => void;
  toggleTwoStep: () => void;
  respondToAlert: () => void;
  reportFalseAlarm: () => void;
};

const AppContext = createContext<AppContextValue | null>(null);

export function AppDataProvider({ children }: PropsWithChildren) {
  const [events, setEvents] = useState<PoolEvent[]>(initialEvents);
  const [filter, setFilter] = useState<HistoryFilter>('All');
  const [notifications, setNotifications] = useState(true);
  const [twoStep, setTwoStep] = useState(false);
  const [responded, setResponded] = useState(false);

  const toggleNotifications = useCallback(() => {
    setNotifications((value) => !value);
  }, []);

  const toggleTwoStep = useCallback(() => {
    setTwoStep((value) => !value);
  }, []);

  const respondToAlert = useCallback(() => {
    setResponded(true);
    setEvents((current) => [
      {
        id: Date.now(),
        type: 'Possible drowning',
        date: 'Today · 9:41 AM',
        kind: 'Real',
        status: 'On the way',
        who: 'Sara',
        score: 92,
      },
      ...current,
    ]);
  }, []);

  const reportFalseAlarm = useCallback(() => {
    setEvents((current) => [
      {
        id: Date.now(),
        type: 'Possible drowning',
        date: 'Today · 9:41 AM',
        kind: 'False alarm',
        status: 'False alarm',
        who: 'Sara',
        score: 92,
      },
      ...current,
    ]);
    setResponded(false);
  }, []);

  const value = useMemo(
    () => ({
      events,
      filter,
      notifications,
      twoStep,
      responded,
      setFilter,
      toggleNotifications,
      toggleTwoStep,
      respondToAlert,
      reportFalseAlarm,
    }),
    [
      events,
      filter,
      notifications,
      twoStep,
      responded,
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
