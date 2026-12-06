import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react';

type Assessment = 'Safe' | 'Warning' | 'Danger' | 'Unknown';

type VisionStatus = {
  level: 'SAFE' | 'WARNING' | 'DANGER' | 'UNKNOWN';
  riskScore: number | null;
  health: string;
  receivedAt: number | null;
};

export function useVisionStatus(enabled: boolean) {
  const [now, setNow] = useState(Date.now);
  const [active, setActive] = useState(AppState.currentState === 'active');

  const query = useQuery({
    queryKey: ['pool', 'vision-status'],
    queryFn: async ({ signal }) => {
      const data = await customFetch<VisionStatus>(
        '/api/pool/vision-status',
        { method: 'GET', responseType: 'json', signal }
      );
      return { data, fetchedAt: Date.now() };
    },
    enabled: enabled && active,
    refetchInterval: 2000,
    staleTime: 0,
    retry: false,
  });

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    const sub = AppState.addEventListener('change', state => {
      setNow(Date.now());
      setActive(state === 'active');
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, []);

  const d = query.data?.data;
  const age = d && typeof d.receivedAt === 'number'
    ? now - d.receivedAt : Infinity;

  const fresh = enabled && active && !query.isError
    && !!d && Number.isFinite(age)
    && age >= -2000 && age <= 10000
    && now - (query.data?.fetchedAt ?? 0) <= 5000;

  const validScore = typeof d?.riskScore === 'number'
    && Number.isFinite(d.riskScore)
    && d.riskScore >= 0 && d.riskScore <= 100;

  let assessment: Assessment = 'Unknown';

  if (fresh && validScore && d) {
    if (d.level === 'SAFE' && d.health === 'OK') assessment = 'Safe';
    if (d.level === 'WARNING') assessment = 'Warning';
    if (d.level === 'DANGER') assessment = 'Danger';
  }

  const score = assessment !== 'Unknown' && validScore
    ? d!.riskScore : null;

  const messages: Record<Assessment, string> = {
    Safe: 'No danger detected by the camera prototype.',
    Warning: 'Potential danger detected. Check the pool.',
    Danger: 'Danger detected. Check the pool immediately.',
    Unknown: 'Camera assessment unavailable or unverified.',
  };

  return {
    assessment,
    score,
    riskScore: score === null ? '—' : String(Math.round(score)),
    message: messages[assessment] + (
      assessment !== 'Unknown' && d?.health !== 'OK'
        ? ' Monitoring is degraded.' : ''
    ),
    updatedLabel: fresh
      ? 'Updated ' + Math.max(0, Math.floor(age / 1000)) + 's ago'
      : 'No fresh camera data',
    refetch: query.refetch,
  };
}
