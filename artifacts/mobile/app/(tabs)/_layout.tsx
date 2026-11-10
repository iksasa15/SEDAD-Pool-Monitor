import React from 'react';
import { Tabs, useRouter } from 'expo-router';
import { BottomNav } from '@/components/BottomNav';

export default function TabLayout() {
  const router = useRouter();
  const destinations = { index: '/(tabs)', history: '/(tabs)/history', settings: '/(tabs)/settings' } as const;
  return (
    <Tabs
      tabBar={({ state, insets }) => (
        <BottomNav
          activeRoute={state.routes[state.index]?.name ?? 'index'}
          bottomInset={insets.bottom}
          onNavigate={(routeName) => router.navigate(destinations[routeName])}
        />
      )}
      screenOptions={{ headerShown: false }}
    >
      <Tabs.Screen name="index" options={{ title: 'Home' }} />
      <Tabs.Screen name="history" options={{ title: 'History' }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings' }} />
    </Tabs>
  );
}
