import { useEffect, useState, type PropsWithChildren } from 'react';
import { Text, View } from 'react-native';
import { customFetch, setAuthTokenGetter } from '@workspace/api-client-react';
import { AppScreen } from './AppScreen';
import { AppButton } from './AppButton';
import { BrandMark } from './BrandMark';
import { SplashScreen } from '@/screens/SplashScreen';
import { UserSessionContext } from '@/context/UserSession';
import { sedad, spacing } from '@/constants/colors';

type Identity = { userId: string; name: string; role: string; poolScope: string };

/** True only in a dev bundle with EXPO_PUBLIC_DEV_SKIP_LOGIN=1; production builds are never __DEV__. */
export const DEV_SKIP_LOGIN = __DEV__ && process.env.EXPO_PUBLIC_DEV_SKIP_LOGIN === '1';

/**
 * DEVELOPMENT ONLY replacement for SessionBoundary: no Clerk, no sign-in screen.
 * The API server must run with SEDAD_DEV_SKIP_LOGIN=1 so /api/auth/me answers
 * with the database's first Owner/Admin user.
 */
export function DevSessionBoundary({ children }: PropsWithChildren) {
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [error, setError] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setAuthTokenGetter(null);
    setError(null);
    customFetch<Identity>('/api/auth/me', { responseType: 'json' })
      .then((me) => { if (current) setIdentity(me); })
      .catch((err: unknown) => {
        const status = err && typeof err === 'object' && 'status' in err ? Number(err.status) : 503;
        console.log('[SEDAD DEV] /api/auth/me failed. Status:', status);
        if (current) setError(status);
      });
    return () => { current = false; };
  }, [attempt]);

  if (identity) {
    const setName = (name: string) => setIdentity((me) => (me ? { ...me, name } : me));
    const signOut = async () => undefined;
    return (
      <UserSessionContext.Provider value={{ ...identity, setName, signOut }}>
        {children}
      </UserSessionContext.Provider>
    );
  }
  if (error === null) return <SplashScreen />;

  return (
    <AppScreen backgroundColor={sedad.white}>
      <View style={{ flex: 1, padding: spacing[6], justifyContent: 'center', gap: spacing[4] }}>
        <BrandMark size={44} />
        <Text accessibilityRole="header" style={{ color: sedad.ink, fontSize: 24, fontWeight: '600' }}>
          Dev mode: server unavailable
        </Text>
        <Text accessibilityRole="alert" style={{ color: sedad.muted }}>
          {error === 401 || error === 403
            ? 'The API server is not running with SEDAD_DEV_SKIP_LOGIN=1, or the database has no Owner/Admin user.'
            : `Could not reach the API server (status ${error}).`}
        </Text>
        <AppButton testID="dev-auth-retry" onPress={() => setAttempt((n) => n + 1)}>Try again</AppButton>
      </View>
    </AppScreen>
  );
}
