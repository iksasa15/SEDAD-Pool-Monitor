import { useCallback, useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { Platform, Text, View } from 'react-native';
import { useAuth, useClerk, useUser } from '@clerk/expo';
import { useQueryClient } from '@tanstack/react-query';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { customFetch, setAuthFailureHandler, setAuthTokenGetter } from '@workspace/api-client-react';
import { AppScreen } from './AppScreen';
import { AppButton } from './AppButton';
import { BrandMark } from './BrandMark';
import { LoginScreen } from '@/screens/LoginScreen';
import { SplashScreen } from '@/screens/SplashScreen';
import { UserSessionContext } from '@/context/UserSession';
import { sedad, spacing } from '@/constants/colors';

type Identity = { userId: string; name: string; role: string; poolScope: string };
type Check = { subject: string; identity?: Identity; error?: number };

export function SessionBoundary({ children }: PropsWithChildren) {
  const { isLoaded, isSignedIn, userId, sessionId, getToken } = useAuth();
  const { signOut: clerkSignOut } = useClerk();
  const { user } = useUser();
  const queryClient = useQueryClient();
  const [ready, setReady] = useState(false);
  const [check, setCheck] = useState<Check | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [signingOut, setSigningOut] = useState(false);
  const [logoutError, setLogoutError] = useState(false);
  const generation = useRef(0);
  const tokenGetter = useRef(getToken);

  console.log('[SEDAD AUTH] Clerk state:', {
    isLoaded,
    isSignedIn,
    hasUserId: Boolean(userId),
    hasSessionId: Boolean(sessionId),
  });

  useEffect(() => {
    tokenGetter.current = getToken;
  }, [getToken]);

  const clearPrivateData = useCallback(async () => {
    await queryClient.cancelQueries();
    queryClient.clear();

    const keys = await AsyncStorage.getAllKeys();
    await AsyncStorage.multiRemove(
      keys.filter((key) => key.startsWith('@sedad/notification-preferences')),
    );
  }, [queryClient]);

  const signOut = useCallback(async () => {
    generation.current += 1;
    setSigningOut(true);
    setCheck(null);
    setLogoutError(false);

    try {
      await clearPrivateData().catch(() => undefined);
      await clerkSignOut();
    } catch {
      setLogoutError(true);
      if (userId) setCheck({ subject: userId, error: 503 });
    } finally {
      setSigningOut(false);
    }
  }, [clearPrivateData, clerkSignOut, userId]);

  useEffect(() => {
    setReady(false);
    setCheck(null);
    const id = ++generation.current;

    void clearPrivateData().catch(() => undefined).then(() => {
      if (id !== generation.current) return;

      setAuthTokenGetter(
        Platform.OS === 'web'
          ? null
          : async () => {
              const token = await tokenGetter.current();
              console.log('[SEDAD AUTH] Token available:', Boolean(token));
              return token;
            },
      );
      setReady(true);
    });

    return () => {
      generation.current += 1;
      setAuthTokenGetter(null);
      setAuthFailureHandler(null);
      void queryClient.cancelQueries().then(() => queryClient.clear());
    };
  }, [userId, sessionId, clearPrivateData, queryClient]);

  useEffect(() => {
    if (!ready || !isSignedIn || !userId || signingOut) return;

    let current = true;

    setAuthFailureHandler((status) => {
      if (!current) return;
      setCheck({ subject: userId, error: status });
      void queryClient.cancelQueries().then(() => queryClient.clear());
    });

    console.log('[SEDAD AUTH] Starting /api/auth/me request');

    void customFetch<Identity>('/api/auth/me', { responseType: 'json' })
      .then((identity) => {
        console.log('[SEDAD AUTH] API request succeeded');
        if (current) setCheck({ subject: userId, identity });
      })
      .catch((error: unknown) => {
        const status =
          error && typeof error === 'object' && 'status' in error
            ? Number(error.status)
            : 503;

        console.log('[SEDAD AUTH] API request failed. Status:', status);

        if (current) setCheck({ subject: userId, error: status });
      });

    return () => {
      current = false;
      setAuthFailureHandler(null);
    };
  }, [ready, isSignedIn, userId, attempt, signingOut, queryClient]);

  if (!isLoaded || !ready || signingOut) return <SplashScreen />;
  if (!isSignedIn) return <LoginScreen />;
  if (!check || check.subject !== userId) return <SplashScreen />;

  if (check.identity && !logoutError) {
    const setName = (name: string) => {
      setCheck((current) => {
        if (!current || current.subject !== userId || !current.identity) {
          return current;
        }

        return {
          ...current,
          identity: {
            ...current.identity,
            name,
          },
        };
      });
    };

    return (
      <UserSessionContext.Provider
        value={{ ...check.identity, setName, signOut }}
      >
        <View key={userId} style={{ flex: 1 }}>
          {children}
        </View>
      </UserSessionContext.Provider>
    );
  }

  const denied = check.error === 403;
  const expired = check.error === 401;

  return (
    <AppScreen backgroundColor={sedad.white}>
      <View
        style={{
          flex: 1,
          padding: spacing[6],
          justifyContent: 'center',
          gap: spacing[4],
        }}
      >
        <BrandMark size={44} />
        <Text
          accessibilityRole="header"
          style={{ color: sedad.ink, fontSize: 24, fontWeight: '600' }}
        >
          {denied
            ? 'Pool access pending'
            : expired
              ? 'Please sign in again'
              : 'Unable to verify access'}
        </Text>
        <Text accessibilityRole="alert" style={{ color: sedad.muted }}>
          {logoutError
            ? 'Sign-out could not finish. Please retry.'
            : denied
              ? 'Your account is signed in, but has not been approved for this pool or action. No pool records have been assigned to you.'
              : expired
                ? 'Your session has expired or is not valid. Sign out, then sign in again.'
                : 'Authentication or the API is unavailable. No sample data is being shown as a successful login.'}
        </Text>
        {user?.primaryEmailAddress?.emailAddress ? (
          <Text style={{ color: sedad.ink }}>
            {user.primaryEmailAddress.emailAddress}
          </Text>
        ) : null}
        <AppButton
          testID="auth-retry"
          onPress={() => {
            setCheck(null);
            setAttempt((n) => n + 1);
          }}
        >
          Check access again
        </AppButton>
        <AppButton
          testID="auth-sign-out"
          variant="secondary"
          onPress={() => {
            void signOut();
          }}
        >
          Sign out
        </AppButton>
      </View>
    </AppScreen>
  );
}
