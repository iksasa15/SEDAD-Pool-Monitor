import { useState } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { FontAwesome5, Feather } from '@expo/vector-icons';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { AppScreen } from '@/components/AppScreen';
import { AppButton } from '@/components/AppButton';
import { BrandMark } from '@/components/BrandMark';
import { sedad, radius, spacing } from '@/constants/colors';
import { useSignIn, useSignUp } from '@clerk/expo';
import { useSSO } from '@clerk/expo/experimental';
import * as WebBrowser from 'expo-web-browser';
import { authErrorMessage, checkAuthResult } from '@/utils/authErrorMessage';

WebBrowser.maybeCompleteAuthSession();

const font = Platform.select({
  ios: 'AvenirNext-Regular',
  android: 'sans-serif',
  web: 'Avenir Next, Segoe UI, sans-serif',
});

export function LoginScreen() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [verify, setVerify] = useState(false);
  const [code, setCode] = useState('');
  const [needsDetails, setNeedsDetails] = useState(false);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [username, setUsername] = useState('');
  const { signIn } = useSignIn();
  const { signUp } = useSignUp();
  const { startSSOFlow } = useSSO();

  const finishSignUp = async () => {
    if (signUp.status === 'complete') {
      checkAuthResult(await signUp.finalize());
      setMessage('Waiting for session confirmation. Pool access still requires approval.');
      return;
    }
    if (signUp.missingFields.length) {
      setVerify(false);
      setNeedsDetails(true);
      const supported = ['first_name', 'last_name', 'username'];
      const unsupported = signUp.missingFields.filter((field) => !supported.includes(field));
      setMessage(unsupported.length
        ? `Account setup requires additional verification: ${unsupported.join(', ')}. Contact your account administrator.`
        : 'Complete the required account details below.');
      return;
    }
    if (signUp.unverifiedFields.includes('email_address')) {
      checkAuthResult(await signUp.verifications.sendEmailCode());
      setNeedsDetails(false);
      setVerify(true);
      setMessage('Enter the verification code sent to your email. Pool access requires separate approval.');
      return;
    }
    throw new Error('Account setup is not complete. Please retry or contact your account administrator.');
  };
  const finishSignIn = async () => {
    if (signIn.status === 'complete') {
      checkAuthResult(await signIn.finalize());
      setMessage('Waiting for session confirmation. Pool access still requires approval.');
    } else if (signIn.status === 'needs_client_trust' || signIn.status === 'needs_second_factor') {
      const result = await signIn.mfa.sendEmailCode();
      checkAuthResult(result);
      setVerify(true);
      setMessage('Enter the verification code sent to your email.');
    } else {
      setMessage('Additional verification is required. Please complete your account verification.');
    }
  };
  const submit = async () => {
    if (busy) return;
    setMessage('');
    if (!verify && (!email.trim() || !password)) {
      setMessage('Enter your email and password to continue.');
      return;
    }
    if (verify && !code.trim()) {
      setMessage('Enter the verification code to continue.');
      return;
    }
    setBusy(true);
    try {
      if (mode === 'signup') {
        if (verify) {
          const result = await signUp.verifications.verifyEmailCode({ code });
          checkAuthResult(result);
          await finishSignUp();
        } else if (needsDetails) {
          checkAuthResult(await signUp.update({
            ...(signUp.missingFields.includes('first_name') ? { firstName: firstName.trim() } : {}),
            ...(signUp.missingFields.includes('last_name') ? { lastName: lastName.trim() } : {}),
            ...(signUp.missingFields.includes('username') ? { username: username.trim() } : {}),
          }));
          await finishSignUp();
        } else {
          const result = await signUp.password({ emailAddress: email.trim(), password });
          checkAuthResult(result);
          await finishSignUp();
        }
      } else if (verify) {
        const result = await signIn.mfa.verifyEmailCode({ code });
        checkAuthResult(result);
        await finishSignIn();
      } else {
        const result = await signIn.password({ emailAddress: email.trim(), password });
        checkAuthResult(result);
        await finishSignIn();
      }
    } catch (error) {
      setMessage(authErrorMessage(error, `${mode === 'signup' ? 'Account creation' : 'Sign-in'} could not be completed. Please try again.`));
    } finally {
      setBusy(false);
    }
  };
  const socialSignIn = async (strategy: 'oauth_google' | 'oauth_apple') => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await startSSOFlow({ strategy });
      if (!result.createdSessionId) setMessage('Sign-in was not completed. Try email and password, or check that this provider is enabled.');
    } catch {
      setMessage('This sign-in provider is unavailable. Use email and password, or enable the provider in the Auth settings.');
    } finally { setBusy(false); }
  };

  return (
    <AppScreen backgroundColor={sedad.white}>
      <KeyboardAwareScrollViewCompat
        key={`${mode}-${verify ? 'verification' : needsDetails ? 'details' : 'credentials'}`}
        style={styles.scroll}
        contentContainerStyle={styles.content}
        bottomOffset={24}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.headingBlock}>
          <View style={styles.welcomeHeading}>
            <BrandMark size={44} />
            <Text accessibilityRole="header" testID="auth-heading" style={styles.heading}>{mode === 'signup' ? 'Create account' : 'Welcome home'}</Text>
          </View>
          <Text style={styles.intro}>{mode === 'signup' ? 'Create your account. Pool access requires separate approval.' : 'Access your household account'}</Text>
        </View>

        <View style={styles.form}>
          <View style={styles.field}>
            <Text style={styles.fieldLabel}>Email</Text>
            <TextInput
              accessibilityLabel="Email"
              autoCapitalize="none"
              autoComplete="email"
              keyboardType="email-address"
              onChangeText={setEmail}
              returnKeyType="next"
              style={styles.input}
              testID="login-email"
              value={email}
              editable={!busy && !verify && !needsDetails}
            />
          </View>

          <View style={styles.field}>
            <Text style={styles.fieldLabel}>Password</Text>
            <View style={styles.passwordWrap}>
              <TextInput
                accessibilityLabel="Password"
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                onChangeText={setPassword}
                onSubmitEditing={submit}
                returnKeyType="done"
                secureTextEntry={!showPassword}
                style={[styles.input, styles.passwordInput]}
                testID="login-password"
                value={password}
                editable={!busy && !verify && !needsDetails}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
                onPress={() => setShowPassword((shown) => !shown)}
                testID="toggle-password"
                style={({ pressed }) => [styles.eyeButton, pressed && styles.pressed]}
              >
                <Feather
                  name={showPassword ? 'eye-off' : 'eye'}
                  size={18}
                  color={sedad.muted}
                />
              </Pressable>
            </View>
          </View>

          {mode === 'signup' && needsDetails ? (
            <>
              {([
                ['first_name', 'First name', firstName, setFirstName],
                ['last_name', 'Last name', lastName, setLastName],
                ['username', 'Username', username, setUsername],
              ] as const).filter(([field]) => signUp.missingFields.includes(field)).map(([field, label, value, onChangeText]) => (
                <View key={field} style={styles.field}>
                  <Text style={styles.fieldLabel}>{label}</Text>
                  <TextInput accessibilityLabel={label} testID={`signup-${field}`} style={styles.input}
                    value={value} onChangeText={onChangeText} editable={!busy} />
                </View>
              ))}
            </>
          ) : null}
          {verify ? (
            <View style={styles.field}>
              <Text style={styles.fieldLabel}>Verification code</Text>
              <TextInput accessibilityLabel="Verification code" testID="login-code" style={styles.input}
                value={code} onChangeText={setCode} keyboardType="number-pad" autoComplete="one-time-code" />
            </View>
          ) : null}
          {mode === 'signup' ? <View nativeID="clerk-captcha" testID="signup-captcha" /> : null}
          {message ? <Text accessibilityRole="alert" testID="login-error" style={{ color: sedad.danger }}>{message}</Text> : null}
          {mode === 'signin' && !verify ? <Pressable
            accessibilityRole="button"
            onPress={() => setMessage('Contact your account administrator for password recovery. Password reset is not configured in this app yet.')}
            testID="forgot-password"
            style={styles.forgot}
          >
            <Text style={styles.link}>Forgot password?</Text>
          </Pressable> : null}
          <AppButton onPress={() => { void submit(); }} testID="login-submit" style={styles.submit}>
            <Text style={styles.loginButtonLabel}>{busy ? 'Please wait…' : verify ? 'Verify' : needsDetails ? 'Continue' : mode === 'signup' ? 'Create account' : 'Log in'}</Text>
            <Feather name="arrow-right" size={18} color={sedad.white} />
          </AppButton>
          {verify && mode === 'signup' ? <Pressable accessibilityRole="button" testID="signup-resend"
            onPress={() => {
              if (busy) return;
              setBusy(true);
              void signUp.verifications.sendEmailCode().then((result) => {
                checkAuthResult(result);
                setMessage('A new verification code has been sent.');
              }).catch((error: unknown) => setMessage(authErrorMessage(error, 'Could not resend the verification code.')))
                .finally(() => setBusy(false));
            }}>
            <Text style={styles.link}>Send a new code</Text>
          </Pressable> : null}
        </View>

        <View style={styles.socialBlock}>
          <View style={styles.rule}>
            <View style={styles.ruleLine} />
            <Text style={styles.ruleText}>or continue with</Text>
            <View style={styles.ruleLine} />
          </View>
          <AppButton
            onPress={() => { void socialSignIn('oauth_google'); }}
            variant="secondary"
            testID="login-google"
            style={styles.socialButton}
            icon={<FontAwesome5 name="google" size={16} color={sedad.googleBlue} />}
          >
            Continue with Google
          </AppButton>
          <AppButton
            onPress={() => { void socialSignIn('oauth_apple'); }}
            variant="secondary"
            testID="login-apple"
            style={styles.socialButton}
            icon={<FontAwesome5 name="apple" size={18} color={sedad.ink} />}
          >
            Continue with Apple
          </AppButton>
        </View>

        <View style={styles.footer}>
          <View style={styles.inline}>
            <Text style={styles.footerText}>{mode === 'signup' ? 'Already have an account? ' : 'New to SEDAD? '}</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => { if (busy) return; setMode(mode === 'signin' ? 'signup' : 'signin'); setVerify(false); setNeedsDetails(false); setCode(''); setMessage(''); }}
              testID="create-account"
            >
              <Text style={styles.link}>{mode === 'signin' ? 'Create account' : 'Back to sign in'}</Text>
            </Pressable>
          </View>
          <View style={[styles.rule, styles.inviteRule]}>
            <View style={styles.ruleLine} />
            <Text style={styles.ruleText}>Part of the family?</Text>
            <View style={styles.ruleLine} />
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={() => setMessage('Pool access is granted only after an administrator verifies your account. An invite code does not grant access.')}
            testID="join-invite"
            style={styles.inviteLink}
          >
            <Text style={styles.link}>Join with invite code</Text>
          </Pressable>
        </View>
      </KeyboardAwareScrollViewCompat>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  scroll: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: spacing[6],
    paddingTop: spacing[5],
    paddingBottom: spacing[5],
    justifyContent: 'space-between',
    gap: spacing[3],
  },
  headingBlock: {
    flex: 1,
    justifyContent: 'center',
    minHeight: 90,
  },
  welcomeHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
  },
  heading: {
    color: sedad.ink,
    fontFamily: font,
    fontSize: 26,
    fontWeight: '500',
    letterSpacing: -0.6,
  },
  intro: {
    marginTop: spacing[3],
    color: sedad.muted,
    fontSize: 13,
    lineHeight: 20,
  },
  form: {
    flex: 2,
    justifyContent: 'center',
    gap: spacing[3],
  },
  field: {
    gap: 7,
  },
  fieldLabel: {
    color: sedad.ink,
    fontSize: 11,
    fontWeight: '600',
  },
  passwordWrap: {
    position: 'relative',
  },
  input: {
    width: '100%',
    height: 50,
    backgroundColor: sedad.paper,
    borderWidth: 1,
    borderColor: sedad.line,
    borderRadius: radius.control,
    paddingHorizontal: spacing[3],
    color: sedad.ink,
    fontSize: 13,
  },
  passwordInput: {
    paddingRight: 52,
  },
  eyeButton: {
    position: 'absolute',
    top: 1,
    right: 1,
    height: 48,
    width: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  forgot: {
    alignSelf: 'flex-end',
    paddingVertical: spacing[1],
  },
  link: {
    color: sedad.blue,
    fontSize: 12,
    fontWeight: '500',
  },
  submit: {
    width: '100%',
  },
  loginButtonLabel: {
    color: sedad.white,
    fontSize: 13,
    fontWeight: '600',
  },
  socialBlock: {
    flex: 1,
    justifyContent: 'center',
    gap: spacing[2],
  },
  rule: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    marginBottom: spacing[1],
  },
  ruleLine: {
    flex: 1,
    height: 1,
    backgroundColor: sedad.line,
  },
  ruleText: {
    color: sedad.muted,
    fontSize: 10,
  },
  socialButton: {
    minHeight: 48,
  },
  footer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: spacing[3],
  },
  inline: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  footerText: {
    color: sedad.muted,
    fontSize: 12,
  },
  inviteRule: {
    width: '100%',
  },
  inviteLink: {
    padding: spacing[1],
  },
  pressed: {
    opacity: 0.7,
  },
});
