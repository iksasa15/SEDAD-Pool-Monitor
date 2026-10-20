import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { getGetDeviceConnectionsQueryKey, useGetDeviceConnections, type PoolDevice } from '@workspace/api-client-react';
import { sedad, spacing } from '@/constants/colors';

const labels = {
  'not-configured': 'Not configured',
  invalid: 'Invalid',
  'not-connected': 'Not connected',
} as const;

export function DeviceConnectionSettings({ devices }: { devices: PoolDevice[] }) {
  const query = useGetDeviceConnections({
    query: { queryKey: getGetDeviceConnectionsQueryKey(), retry: 1, refetchOnMount: 'always' },
  });
  return (
    <View style={styles.section} testID="device-connection-settings">
      <Text accessibilityRole="header" style={styles.title}>Device connection settings</Text>
      <Text style={styles.note}>
        Hardware disconnected · Mock fallback enabled. URLs are managed securely on the server and are never shown here.
      </Text>
      {devices.filter((device) => device.status === 'Offline').map((device) => (
        <Text key={device.id} accessibilityRole="alert" style={styles.error}>
          {device.type} is marked offline in saved mock data. No live hardware connection has been attempted. Mock fallback remains available.
        </Text>
      ))}
      {query.isLoading ? (
        <View style={styles.loading}>
          <ActivityIndicator size="small" color={sedad.blue} />
          <Text style={styles.note}>Loading connection settings…</Text>
        </View>
      ) : null}
      {query.isError ? (
        <View>
          <Text accessibilityRole="alert" style={styles.error}>
            Connection settings could not be loaded. Mock fallback remains enabled.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retry device connection settings"
            onPress={() => void query.refetch()}
            style={styles.retry}
          >
            <Text style={styles.retryText}>Retry</Text>
          </Pressable>
        </View>
      ) : null}
      {query.data?.connections.map((connection) => (
        <View key={connection.id} style={styles.row} testID={`connection-setting-${connection.id}`}>
          <View style={styles.rowHeader}>
            <Text style={styles.label}>{connection.label}</Text>
            <View style={[styles.pill, connection.status === 'invalid' && styles.errorPill]}>
              <Text style={[styles.status, connection.status === 'invalid' && styles.errorText]}>
                {labels[connection.status]}
              </Text>
            </View>
          </View>
          <Text
            accessibilityRole={connection.status === 'invalid' ? 'alert' : undefined}
            style={[styles.note, connection.status === 'invalid' && styles.errorText]}
          >
            {connection.message}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: spacing[4] },
  title: { color: sedad.ink, fontSize: 12, fontWeight: '600' },
  note: { color: sedad.muted, fontSize: 10, marginTop: spacing[2] },
  row: { paddingVertical: spacing[3], borderBottomWidth: 1, borderBottomColor: sedad.line },
  rowHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing[2] },
  label: { color: sedad.ink, fontSize: 12, fontWeight: '600', flex: 1 },
  pill: { borderRadius: 14, paddingHorizontal: spacing[2], paddingVertical: spacing[1], backgroundColor: sedad.warningBg },
  status: { color: sedad.ink, fontSize: 10 },
  errorPill: { backgroundColor: sedad.dangerBg },
  errorText: { color: sedad.danger },
  error: { color: sedad.danger, fontSize: 10, marginTop: spacing[2] },
  loading: { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  retry: { alignSelf: 'flex-start', paddingVertical: spacing[2], paddingHorizontal: spacing[3] },
  retryText: { color: sedad.blue, fontSize: 11, fontWeight: '600' },
});
