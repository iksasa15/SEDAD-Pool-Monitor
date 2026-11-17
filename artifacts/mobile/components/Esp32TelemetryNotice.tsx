import { StyleSheet, Text, View } from 'react-native';
import { sedad } from '@/constants/colors';
import type { useEsp32Telemetry } from '@/hooks/use-esp32-telemetry';

export function Esp32TelemetryNotice({ telemetry }: {
  telemetry: ReturnType<typeof useEsp32Telemetry>;
}) {
  const { row } = telemetry;
  return (
    <View accessibilityLiveRegion="polite" testID="esp32-telemetry-notice">
      <Text style={styles.title}>{telemetry.title}</Text>
      {telemetry.recordedAt ? (
        <Text style={styles.detail} testID="esp32-recorded-at">
          Latest reading saved: {telemetry.recordedAt}
        </Text>
      ) : null}
      <Text style={styles.detail}>
        {row
          ? 'Device-reported values; physical origin and pool safety are not verified. Other pool indicators are separate.'
          : telemetry.demo
            ? 'Temperature is a sample value. No demo TDS is defined. Pool safety is not verified.'
            : 'No ESP32 values are being shown.'}
      </Text>
      {row ? (
        <Text style={styles.detail}>
          Temperature status: {row.temperature_status}; TDS status: {row.tds_status}.
          {row.distance === null ? ' Distance unavailable.' : ''}
          {row.water_depth === null ? ' Depth unavailable.' : ''}
          {' Pool depth is not inferred from ESP32 distance or raw depth.'}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  title: { color: sedad.blue, fontSize: 11, fontWeight: '600', lineHeight: 16 },
  detail: { color: sedad.ink, fontSize: 11, lineHeight: 16 },
});
