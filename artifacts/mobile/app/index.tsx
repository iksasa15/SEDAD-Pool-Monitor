import { useEffect } from 'react';
import { router } from 'expo-router';
import { SplashScreen } from '@/screens/SplashScreen';

export default function IndexRoute() {
  useEffect(() => {
    const timer = setTimeout(() => router.replace('/(tabs)'), 1400);
    return () => clearTimeout(timer);
  }, []);

  return <SplashScreen />;
}
