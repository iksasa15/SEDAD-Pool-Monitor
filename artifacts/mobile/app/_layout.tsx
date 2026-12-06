import React, { useEffect, useMemo, type PropsWithChildren } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Platform, StyleSheet, Text, View } from 'react-native';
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
import { ClerkProvider, ClerkLoaded, ClerkLoading, useAuth } from '@clerk/expo';
import { tokenCache } from '@clerk/expo/token-cache';
import { SessionBoundary } from '@/components/SessionBoundary';
import { DEV_SKIP_LOGIN, DevSessionBoundary } from '@/components/DevSessionBoundary';
import { useUserSession } from '@/context/UserSession';
import { sedad } from '@/constants/colors';

const publishableKey = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY!;
const proxyUrl = process.env.EXPO_PUBLIC_CLERK_PROXY_URL || undefined;

// Expo web preview uses Metro's same-origin API relay. Phones and production
// bundles keep their existing public API URL (loopback is never sent to a phone).
setBaseUrl(Platform.OS === 'web' && __DEV__
  ? null
  : `https://${process.env.EXPO_PUBLIC_DOMAIN}`);

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

function SessionQueryProvider({ children }: PropsWithChildren) {
  const { userId } = useAuth();
  // A retired mutation may settle after logout. Give every identity a distinct
  // client so old callbacks can never repopulate another account's cache.
  const client = useMemo(() => new QueryClient(), [userId]);
  useEffect(() => () => {
    void client.cancelQueries().then(() => client.clear());
  }, [client]);
  return <QueryClientProvider key={userId ?? 'signed-out'} client={client}>{children}</QueryClientProvider>;
}

function DevQueryProvider({ children }: PropsWithChildren) {
  const client = useMemo(() => new QueryClient(), []);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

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

  if (DEV_SKIP_LOGIN) {
    // Development only: no Clerk and no sign-in screen.
    return (
      <SafeAreaProvider>
        <ErrorBoundary>
          <DevQueryProvider>
            <GestureHandlerRootView>
              <KeyboardProvider>
                <DevSessionBoundary>
                  <RootLayoutNav />
                </DevSessionBoundary>
              </KeyboardProvider>
            </GestureHandlerRootView>
          </DevQueryProvider>
        </ErrorBoundary>
      </SafeAreaProvider>
    );
  }

  return (
    <ClerkProvider publishableKey={publishableKey} tokenCache={tokenCache} proxyUrl={proxyUrl}>
    <ClerkLoading>
      <View style={{ flex: 1, backgroundColor: sedad.navy, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: sedad.white }}>Loading SEDAD sign-in…</Text>
      </View>
    </ClerkLoading>
    <ClerkLoaded>
    <SafeAreaProvider>
      <ErrorBoundary>
        <SessionQueryProvider>
          <GestureHandlerRootView>
            <KeyboardProvider>
              <SessionBoundary>
                <RootLayoutNav />
              </SessionBoundary>
            </KeyboardProvider>
          </GestureHandlerRootView>
        </SessionQueryProvider>
      </ErrorBoundary>
    </SafeAreaProvider>
    </ClerkLoaded>
    </ClerkProvider>
  );
}
