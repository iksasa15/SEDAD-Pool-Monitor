import type { PropsWithChildren } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { sedad } from '@/constants/colors';

type AppScreenProps = PropsWithChildren<{
  backgroundColor?: string;
}>;

export function AppScreen({
  backgroundColor = sedad.white,
  children,
}: AppScreenProps) {
  return (
    <SafeAreaView
      edges={['top', 'bottom']}
      style={[styles.safeArea, { backgroundColor }]}
    >
      <View
        style={[
          styles.content,
          Platform.OS === 'web' && styles.webInsets,
          { backgroundColor },
        ]}
      >
        {children}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  content: {
    flex: 1,
  },
  webInsets: {
    paddingTop: 67,
    paddingBottom: 34,
  },
});
