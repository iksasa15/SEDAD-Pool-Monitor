import { useCallback, useEffect, useMemo, useState, type PropsWithChildren } from 'react';
import { Text, View } from 'react-native';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Session } from '@supabase/supabase-js';
import { customFetch, setAuthFailureHandler, setAuthTokenGetter } from '@workspace/api-client-react';
import { AppScreen } from './AppScreen';
import { AppButton } from './AppButton';
import { BrandMark } from './BrandMark';
import { LoginScreen } from '@/screens/LoginScreen';
import { SplashScreen } from '@/screens/SplashScreen';
import { UserSessionContext } from '@/context/UserSession';
import { sedad, spacing } from '@/constants/colors';
import { supabase } from '@/lib/supabase';

type Identity = { userId: string; name: string; role: string; poolScope: string };
type Check = { subject: string; identity?: Identity; error?: number };

async function clearPrivateStorage() {
  const keys = await AsyncStorage.getAllKeys();
  await AsyncStorage.multiRemove(keys.filter((key) => key.startsWith('@sedad/notification-preferences')));
}

/**
 * Supabase Auth session gate. Signed out → LoginScreen. Signed in → the API
 * server verifies the Supabase token and decides pool access (/api/auth/me):
 * 403 means the account is real but not approved for this pool.
 */
export function SessionBoundary({ children }: PropsWithChildren) {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(!supabase);

  useEffect(() => {
    if (!supabase) return;
    void supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setAuthReady(true);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, next) => setSession(next));
    return () => data.subscription.unsubscribe();
  }, []);

  const userId = session?.user.id ?? null;
  // A distinct client per account, so one account's cache can never leak into another's.
  const queryClient = useMemo(() => new QueryClient(), [userId]);
  useEffect(() => () => {
    void queryClient.cancelQueries().then(() => queryClient.clear());
  }, [queryClient]);

  if (!authReady) return <SplashScreen />;
  if (!userId || !session) return <LoginScreen />;

  return (
    <QueryClientProvider key={userId} client={queryClient}>
      <SignedIn userId={userId} email={session.user.email ?? ''}>{children}</SignedIn>
    </QueryClientProvider>
  );
}

function SignedIn({ userId, email, children }: PropsWithChildren<{ userId: string; email: string }>) {
  const [check, setCheck] = useState<Check | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [profileName, setProfileName] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [logoutError, setLogoutError] = useState(false);
  const queryClient = useQueryClient();
  const clearCache = useCallback(() => {
    void queryClient.cancelQueries().then(() => queryClient.clear());
  }, [queryClient]);

  const signOut = useCallback(async () => {
    setSigningOut(true);
    setLogoutError(false);
    try {
      clearCache();
      await clearPrivateStorage().catch(() => undefined);
      const { error } = await supabase!.auth.signOut();
      if (error) throw error;
    } catch {
      setLogoutError(true);
      setSigningOut(false);
    }
  }, [clearCache]);

  useEffect(() => {
    let current = true;
    setCheck(null);
    setAuthTokenGetter(async () => (await supabase!.auth.getSession()).data.session?.access_token ?? null);
    setAuthFailureHandler((status) => {
      if (!current) return;
      setCheck({ subject: userId, error: status });
      clearCache();
    });

    void clearPrivateStorage().catch(() => undefined).then(() =>
      customFetch<Identity>('/api/auth/me', { responseType: 'json' }))
      .then((identity) => { if (current) setCheck({ subject: userId, identity }); })
      .catch((error: unknown) => {
        const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 503;
        if (current) setCheck({ subject: userId, error: status });
      });
    void supabase!.from('profiles').select('full_name').eq('id', userId).maybeSingle()
      .then(({ data }) => { if (current) setProfileName(data?.full_name || null); });

    return () => {
      current = false;
      setAuthTokenGetter(null);
      setAuthFailureHandler(null);
    };
  }, [userId, attempt, clearCache]);

  if (signingOut) return <SplashScreen />;
  if (!check || check.subject !== userId) return <SplashScreen />;

  if (check.identity && !logoutError) {
    const setName = (name: string) => {
      setProfileName(name);
      setCheck((current) => current?.identity ? { ...current, identity: { ...current.identity, name } } : current);
    };
    return (
      <UserSessionContext.Provider value={{ ...check.identity, name: profileName ?? check.identity.name, setName, signOut }}>
        <View key={userId} style={{ flex: 1 }}>{children}</View>
      </UserSessionContext.Provider>
    );
  }

  const denied = check.error === 403;
  const expired = check.error === 401;
  return (
    <AppScreen backgroundColor={sedad.white}>
      <View style={{ flex: 1, padding: spacing[6], justifyContent: 'center', gap: spacing[4] }}>
        <BrandMark size={44} />
        <Text accessibilityRole="header" style={{ color: sedad.ink, fontSize: 24, fontWeight: '600' }}>
          {denied ? 'Pool access pending' : expired ? 'Please sign in again' : 'Unable to verify access'}
        </Text>
        <Text accessibilityRole="alert" style={{ color: sedad.muted }}>
          {logoutError
            ? 'Sign-out could not finish. Please retry.'
            : denied
              ? 'Your account is signed in, but has not been approved for this pool yet. Ask the pool owner to add your email.'
              : expired
                ? 'Your session has expired or is not valid. Sign out, then sign in again.'
                : 'The server is unavailable. No sample data is being shown as a successful login.'}
        </Text>
        {email ? <Text style={{ color: sedad.ink }}>{email}</Text> : null}
        <AppButton testID="auth-retry" onPress={() => { setCheck(null); setAttempt((n) => n + 1); }}>
          Check access again
        </AppButton>
        <AppButton testID="auth-sign-out" variant="secondary" onPress={() => { void signOut(); }}>
          Sign out
        </AppButton>
      </View>
    </AppScreen>
  );
}
