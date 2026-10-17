import { StyleSheet, Text, View } from 'react-native';
import type { PoolDataSource } from '@/context/AppContext';
import type { ApiQueryFreshness } from '@/hooks/use-api-query-freshness';
import { formatApiReceipt } from '@/utils/formatApiReceipt';
import { sedad } from '@/constants/colors';

type Props = {
  source: PoolDataSource;
  safetyNetUsingMock: boolean;
  poolFreshness: ApiQueryFreshness;
  deviceFreshness: ApiQueryFreshness;
};

export function PoolDataNotice({ source, safetyNetUsingMock, poolFreshness, deviceFreshness }: Props) {
  const title = source === 'demo-unavailable'
    ? 'Demo readings · API unavailable'
    : source === 'demo-no-data'
      ? 'Demo readings · No usable API data'
      : safetyNetUsingMock
        ? 'Safety Net demo · Device API unavailable'
        : null;
  const description = source === 'api'
    ? 'Sample Safety Net status, not live device data.'
    : 'Sample values. Pool safety is not verified.';

  return (
    <>
      {title ? <Notice testID="pool-data-notice" title={title} description={description} /> : null}
      {poolFreshness.offlineState !== 'none' ? (
        <Notice
          testID="pool-refresh-notice"
          title={poolFreshness.offlineState === 'paused'
            ? 'Pool refresh paused · Offline' : 'Pool refresh · Awaiting API data'}
          description={`${formatApiReceipt(poolFreshness.lastReceivedAt)}. ${
            poolFreshness.offlineState === 'paused'
              ? 'Refresh will resume when connected.' : 'Waiting for a usable API response.'
          }`}
        />
      ) : source === 'api' && poolFreshness.refreshFailed ? (
        <Notice
          testID="pool-refresh-notice"
          title="Saved pool readings · Refresh failed"
          description={`${formatApiReceipt(poolFreshness.lastReceivedAt)}. Values may be out of date.`}
        />
      ) : null}
      {deviceFreshness.offlineState !== 'none' ? (
        <Notice
          testID="device-refresh-notice"
          title={deviceFreshness.offlineState === 'paused'
            ? 'Device refresh paused · Offline' : 'Device refresh · Awaiting API data'}
          description={`${formatApiReceipt(deviceFreshness.lastReceivedAt)}. ${
            deviceFreshness.offlineState === 'paused'
              ? 'Refresh will resume when connected.' : 'Waiting for a usable API response.'
          }`}
        />
      ) : !safetyNetUsingMock && deviceFreshness.refreshFailed ? (
        <Notice
          testID="device-refresh-notice"
          title="Saved device data · Refresh failed"
          description={`${formatApiReceipt(deviceFreshness.lastReceivedAt)}. Safety Net status may be out of date.`}
        />
      ) : null}
    </>
  );
}

function Notice({ testID, title, description }: { testID: string; title: string; description: string }) {
  return (
    <View
      accessible
      accessibilityLiveRegion="polite"
      accessibilityLabel={`${title}. ${description}`}
      testID={testID}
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
