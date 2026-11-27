import { getGetPoolMonitoringStatusQueryKey, useGetPoolMonitoringStatus } from '@workspace/api-client-react';

/** Fail closed even against an older server, malformed data, auth denial or cached legacy Safe. */
export function usePoolMonitoringStatus(enabled: boolean) {
  const query = useGetPoolMonitoringStatus({
    query: { queryKey: getGetPoolMonitoringStatusQueryKey(), enabled, retry: false, refetchInterval: 15_000 },
  });
  // This release has no activation path. A response cannot enable an unbuilt alarm service.
  const disabled = query.data?.engineState === 'disabled';
  const info = enabled && !query.isError && query.data?.assessment === 'Unknown'
    && disabled && query.data.physicalSampleFreshnessVerified === false
    && query.data.evaluatedAt === null && Array.isArray(query.data.reasons)
    && query.data.reasons.every(reason => typeof reason === 'string')
    ? query.data : null;
  return {
    info,
    assessment: 'Unknown' as const,
    riskScore: '—',
    message: disabled
      ? 'Automatic sensor alarms are disabled. Policies and calibration require approval. Pool safety is not verified.'
      : 'Automatic monitoring is not verified. No safety assessment is available.',
    refetch: query.refetch,
  };
}
