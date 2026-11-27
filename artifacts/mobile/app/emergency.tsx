import { useLocalSearchParams } from 'expo-router';
import { EmergencyScreen } from '@/screens/EmergencyScreen';
import { SensorIncidentScreen } from '@/screens/SensorIncidentScreen';

function one(value: string | string[] | undefined): string | null {
  const v = typeof value === 'string' ? value : null;
  return v && v.trim() ? v : null;
}

export default function EmergencyRoute() {
  const params = useLocalSearchParams<{ source?: string; deviceId?: string; ruleKey?: string; incidentId?: string }>();
  if (one(params.source) === 'sensor-incident') {
    const deviceId = one(params.deviceId);
    const ruleKey = one(params.ruleKey);
    return (
      <SensorIncidentScreen
        scope={deviceId && ruleKey ? { deviceId, ruleKey } : null}
        incidentId={one(params.incidentId)}
      />
    );
  }
  return <EmergencyScreen />;
}
