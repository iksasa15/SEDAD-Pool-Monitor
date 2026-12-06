import React, { useEffect, useRef, useState } from 'react';
import {
  Modal,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { sedad } from '@/constants/colors';
import type { useEsp32Telemetry } from '@/hooks/use-esp32-telemetry';

const HIGH_TEMPERATURE_LIMIT = 30;
const HIGH_TDS_LIMIT = 120;
const WARNING_DURATION_MS = 50_000;

export function Esp32TelemetryNotice({ telemetry }: {
  telemetry: ReturnType<typeof useEsp32Telemetry>;
}) {
  const { row } = telemetry;

  const [visible, setVisible] = useState(false);
  const [messages, setMessages] = useState<string[]>([]);

  const activeWarningKey = useRef('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isValidReading =
    !!row &&
    !telemetry.stale &&
    !telemetry.demo &&
    !telemetry.denied;

  const warnings = isValidReading
    ? [
        ...(row.temperature > HIGH_TEMPERATURE_LIMIT
          ? ['Warning: High Water Temperature']
          : []),
        ...(row.tds > HIGH_TDS_LIMIT
          ? ['Warning: High Salinity']
          : []),
      ]
    : [];

  const warningKey = warnings.join('|');

  useEffect(() => {
    if (!warningKey) {
      activeWarningKey.current = '';
      return;
    }

    setMessages(warningKey.split('|'));

    if (activeWarningKey.current !== warningKey) {
      activeWarningKey.current = warningKey;
      setVisible(true);

      if (timer.current) clearTimeout(timer.current);

      timer.current = setTimeout(() => {
        setVisible(false);
        timer.current = null;
      }, WARNING_DURATION_MS);
    }
  }, [warningKey]);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  return (
    <>
      <View
        accessibilityLiveRegion="polite"
        testID="esp32-telemetry-notice"
      >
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

      <Modal
        visible={visible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setVisible(false)}
      >
        <View style={styles.overlay}>
          <View
            style={styles.warningBox}
            accessibilityRole="alert"
            accessibilityLiveRegion="assertive"
          >
            <Feather
              name="alert-triangle"
              size={30}
              color="#D97706"
            />

            {messages.map(message => (
              <Text key={message} style={styles.warningText}>
                {message}
              </Text>
            ))}
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  title: {
    color: sedad.blue,
    fontSize: 11,
    fontWeight: '600',
    lineHeight: 16,
  },
  detail: {
    color: sedad.ink,
    fontSize: 11,
    lineHeight: 16,
  },
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  warningBox: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 24,
    alignItems: 'center',
    gap: 14,
    elevation: 8,
  },
  warningText: {
    color: '#B45309',
    fontSize: 17,
    fontWeight: '700',
    textAlign: 'center',
  },
});
