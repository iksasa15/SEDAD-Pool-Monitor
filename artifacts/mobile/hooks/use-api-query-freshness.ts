import { useEffect, useState } from 'react';
import { useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';

export type ApiQueryFreshness = {
  lastReceivedAt: number | null;
  refreshFailed: boolean;
  offlineState: 'none' | 'paused' | 'awaiting-data';
};

function readSnapshot(
  cache: ReturnType<QueryClient['getQueryCache']>, queryKey: QueryKey, isUsable: (data: unknown) => boolean,
): ApiQueryFreshness {
  const state = cache.find({ queryKey, exact: true })?.state;
  const lastReceivedAt = state && isUsable(state.data) && state.dataUpdatedAt > 0
    ? state.dataUpdatedAt : null;
  return {
    lastReceivedAt,
    refreshFailed: lastReceivedAt !== null && state?.status === 'error',
    offlineState: state?.fetchStatus === 'paused' ? 'paused' : 'none',
  };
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
        setFreshness({ lastReceivedAt: null, refreshFailed: false, offlineState: 'none' });
      } else if (event.type === 'updated') {
        if (event.action.type === 'success' && !event.action.manual) {
          const usable = isUsable(event.query.state.data);
          const receivedAt = event.query.state.dataUpdatedAt;
          setFreshness((previous) => usable
            ? { lastReceivedAt: receivedAt, refreshFailed: false, offlineState: 'none' }
            : previous.offlineState !== 'none'
              ? { ...previous, offlineState: 'awaiting-data' }
              : { lastReceivedAt: null, refreshFailed: false, offlineState: 'none' });
        } else if (event.action.type === 'error') {
          setFreshness((previous) => ({
            ...previous, refreshFailed: previous.lastReceivedAt !== null, offlineState: 'none',
          }));
        } else if (event.query.state.fetchStatus === 'paused') {
          setFreshness((previous) => previous.offlineState === 'paused' ? previous :
            { ...previous, offlineState: 'paused' });
        } else if (event.query.state.fetchStatus === 'fetching') {
          setFreshness((previous) => previous.offlineState === 'paused'
            ? { ...previous, offlineState: 'awaiting-data' } : previous);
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
