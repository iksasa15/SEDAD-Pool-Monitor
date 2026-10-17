import { StyleSheet, Text, View } from 'react-native';
import type { PoolDataSource } from '@/context/AppContext';
import { sedad } from '@/constants/colors';

type Props = {
  source: PoolDataSource;
  safetyNetUsingMock: boolean;
};

export function PoolDataNotice({ source, safetyNetUsingMock }: Props) {
  const title = source === 'demo-unavailable'
    ? 'Demo readings · API unavailable'
    : source === 'demo-no-data'
      ? 'Demo readings · No usable API data'
      : safetyNetUsingMock
        ? 'Safety Net demo · Device API unavailable'
        : null;
  if (!title) return null;

  const description = source === 'api'
    ? 'Sample Safety Net status, not live device data.'
    : 'Sample values. Pool safety is not verified.';

  return (
    <View
      accessible
      accessibilityLiveRegion="polite"
      accessibilityLabel={`${title}. ${description}`}
      testID="pool-data-notice"
    >
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.description}>{description}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { color: sedad.blue, fontSize: 11, fontWeight: '600', lineHeight: 16 },
  description: { color: sedad.ink, fontSize: 11, lineHeight: 16 },
});
