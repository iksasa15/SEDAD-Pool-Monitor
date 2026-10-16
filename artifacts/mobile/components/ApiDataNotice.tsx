import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { sedad, spacing } from '@/constants/colors';

type Props = {
  resource: string;
  loading: boolean;
  saving: boolean;
  error: boolean;
  hasData: boolean;
  usingMock: boolean;
  onRetry: () => void;
};

export function ApiDataNotice({
  resource, loading, saving, error, hasData, usingMock, onRetry,
}: Props) {
  if (!loading && !saving && !error) return null;
  const busy = loading || saving;
  const message = saving
    ? 'Saving changes…'
    : loading
      ? `Loading ${resource}…`
      : usingMock
        ? 'API unavailable. Showing read-only demo data.'
        : hasData
          ? `Could not refresh ${resource}. Showing last saved data.`
          : `Could not load ${resource}. Please retry.`;

  return (
    <View style={styles.row} accessibilityLiveRegion="polite">
      {busy ? <ActivityIndicator size="small" color={sedad.blue} /> : null}
      <Text style={styles.message}>{message}</Text>
      {error && !busy ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Retry loading ${resource}`}
          onPress={onRetry}
          style={styles.retry}
        >
          <Text style={styles.retryText}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing[2], paddingVertical: spacing[2] },
  message: { flex: 1, color: sedad.muted, fontFamily: 'Inter_400Regular', fontSize: 12 },
  retry: { padding: spacing[2] },
  retryText: { color: sedad.blue, fontFamily: 'Inter_500Medium', fontSize: 12 },
});
