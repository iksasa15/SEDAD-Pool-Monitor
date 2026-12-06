import React, { useEffect } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from '@expo-google-fonts/inter';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { setBaseUrl } from '@workspace/api-client-react';
import { InAppNotificationBanner } from '@/components/InAppNotificationBanner';
import { AppDataProvider } from '@/context/AppContext';
import { SessionBoundary } from '@/components/SessionBoundary';
import { useUserSession } from '@/context/UserSession';

// Expo web preview uses Metro's same-origin API relay. Phones and production
// bundles keep their existing public API URL (loopback is never sent to a phone).
// EXPO_PUBLIC_DEV_API_URL (dev bundles only) lets a phone on the same network
// reach a local API server, e.g. http://192.168.1.20:8080.
const devApiUrl = __DEV__ ? process.env.EXPO_PUBLIC_DEV_API_URL : undefined;
setBaseUrl(Platform.OS === 'web' && __DEV__
  ? null
  : devApiUrl || `https://${process.env.EXPO_PUBLIC_DOMAIN}`);

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

function RootLayoutNav() {
  const session = useUserSession();
  return (
    <AppDataProvider key={session!.userId} userId={session!.userId} responderName={session!.name}>
    <View style={styles.root}>
      <Stack screenOptions={{ headerShown: false, headerBackTitle: 'Back' }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="login" />
        <Stack.Screen name="emergency" />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      </Stack>
      <InAppNotificationBanner />
    </View>
    </AppDataProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });

  useEffect(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  if (!fontsLoaded && !fontError) return null;

  // Sign-in is Supabase Auth; SessionBoundary owns the per-account query cache.
  return (
    <SafeAreaProvider>
      <ErrorBoundary>
        <GestureHandlerRootView>
          <KeyboardProvider>
            <SessionBoundary>
              <RootLayoutNav />
            </SessionBoundary>
          </KeyboardProvider>
        </GestureHandlerRootView>
      </ErrorBoundary>
    </SafeAreaProvider>
  );
}
