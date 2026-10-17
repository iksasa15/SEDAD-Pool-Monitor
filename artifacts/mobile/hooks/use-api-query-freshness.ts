import { useEffect, useState } from 'react';
import { useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';

export type ApiQueryFreshness = {
  lastReceivedAt: number | null;
  refreshFailed: boolean;
};

function readSnapshot(
  cache: ReturnType<QueryClient['getQueryCache']>, queryKey: QueryKey, isUsable: (data: unknown) => boolean,
): ApiQueryFreshness {
  const state = cache.find({ queryKey, exact: true })?.state;
  const lastReceivedAt = state && isUsable(state.data) && state.dataUpdatedAt > 0
    ? state.dataUpdatedAt : null;
  return { lastReceivedAt, refreshFailed: lastReceivedAt !== null && state?.status === 'error' };
}

// Query dataUpdatedAt alone also advances on optimistic setQueryData/rollback.
// Only successful fetch actions establish a new API receipt while mounted.
export function useApiQueryFreshness(queryKey: QueryKey, isUsable: (data: unknown) => boolean) {
  const cache = useQueryClient().getQueryCache();
  const [freshness, setFreshness] = useState<ApiQueryFreshness>(() => readSnapshot(cache, queryKey, isUsable));

  useEffect(() => {
    const hash = cache.find({ queryKey, exact: true })?.queryHash;
    const unsubscribe = cache.subscribe((event) => {
      if (event.query.queryHash !== hash) return;
      if (event.type === 'removed') {
        setFreshness({ lastReceivedAt: null, refreshFailed: false });
      } else if (event.type === 'updated') {
        if (event.action.type === 'success' && !event.action.manual) {
          setFreshness({
            lastReceivedAt: isUsable(event.query.state.data) ? event.query.state.dataUpdatedAt : null,
            refreshFailed: false,
          });
        } else if (event.action.type === 'error') {
          setFreshness((previous) => previous.lastReceivedAt === null ? previous :
            { ...previous, refreshFailed: true });
        }
      }
    });
    // Include cached data or a response that completed before this effect.
    setFreshness(readSnapshot(cache, queryKey, isUsable));
    return unsubscribe;
    // Callers supply stable keys and validators, not per-render array literals.
  }, [cache, queryKey, isUsable]);

  return freshness;
}
