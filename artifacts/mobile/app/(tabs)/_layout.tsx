import React from 'react';
import { Tabs } from 'expo-router';
import { BottomNav } from '@/components/BottomNav';

export default function TabLayout() {
  return (
    <Tabs
      tabBar={({ state, navigation, insets }) => (
        <BottomNav
          activeRoute={state.routes[state.index]?.name ?? 'index'}
          bottomInset={insets.bottom}
          onNavigate={(routeName) => navigation.navigate(routeName as never)}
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
