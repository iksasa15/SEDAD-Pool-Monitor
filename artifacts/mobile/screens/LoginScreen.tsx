import { useState } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { AppScreen } from '@/components/AppScreen';
import { AppButton } from '@/components/AppButton';
import { BrandMark } from '@/components/BrandMark';
import { sedad, radius, spacing } from '@/constants/colors';
import { authErrorMessage } from '@/utils/authErrorMessage';
import { supabase } from '@/lib/supabase';

const font = Platform.select({
  ios: 'AvenirNext-Regular',
  android: 'sans-serif',
  web: 'Avenir Next, Segoe UI, sans-serif',
});

/**
 * Supabase Auth sign-in / sign-up. Sign-up sends a confirmation email and
 * Supabase refuses sign-in until it is confirmed. SessionBoundary reacts to the
 * resulting session; pool access is then granted (or not) by the API server.
 */
export function LoginScreen() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [pendingEmail, setPendingEmail] = useState('');

  const submit = async () => {
    if (busy) return;
    setMessage('');
    const address = email.trim();
    if (!address || !password) {
      setMessage('Enter your email and password to continue.');
      return;
    }
    if (!supabase) {
      setMessage('Sign-in is not configured. Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY.');
      return;
    }
    setBusy(true);
    try {
      if (mode === 'signup') {
        const { data, error } = await supabase.auth.signUp({
          email: address,
          password,
          options: { data: { full_name: fullName.trim() } },
        });
        if (error) throw error;
        if (!data.session) {
          setPendingEmail(address);
          setMode('signin');
          setPassword('');
          setMessage(`We sent a confirmation link to ${address}. Open it, then log in here.`);
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email: address, password });
        if (error) {
          if (error.code === 'email_not_confirmed') {
            setPendingEmail(address);
            setMessage('Confirm your email first: open the link we sent you, then log in again.');
            return;
          }
          throw error;
        }
      }
    } catch (error) {
      setMessage(authErrorMessage(error, `${mode === 'signup' ? 'Account creation' : 'Sign-in'} could not be completed. Please try again.`));
    } finally {
      setBusy(false);
    }
  };

  const resendConfirmation = async () => {
    if (!supabase || busy || !pendingEmail) return;
    setBusy(true);
    try {
      const { error } = await supabase.auth.resend({ type: 'signup', email: pendingEmail });
      if (error) throw error;
      setMessage(`A new confirmation link was sent to ${pendingEmail}.`);
    } catch (error) {
      setMessage(authErrorMessage(error, 'Could not resend the confirmation email.'));
    } finally {
      setBusy(false);
    }
  };

  const forgotPassword = async () => {
    if (!supabase || busy) return;
    const address = email.trim();
    if (!address) {
      setMessage('Enter your email above, then tap "Forgot password?" again.');
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(address);
      if (error) throw error;
      setMessage(`If an account exists for ${address}, a password reset link has been sent.`);
    } catch (error) {
      setMessage(authErrorMessage(error, 'Could not send the password reset email.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppScreen backgroundColor={sedad.white}>
      <KeyboardAwareScrollViewCompat
        key={mode}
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
              editable={!busy}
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
                editable={!busy}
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

          {mode === 'signup' ? (
            <View style={styles.field}>
              <Text style={styles.fieldLabel}>Full name</Text>
              <TextInput accessibilityLabel="Full name" testID="signup-full-name" style={styles.input}
                value={fullName} onChangeText={setFullName} autoComplete="name" editable={!busy} />
            </View>
          ) : null}
          {message ? <Text accessibilityRole="alert" testID="login-error" style={{ color: sedad.danger }}>{message}</Text> : null}
          {mode === 'signin' ? <Pressable
            accessibilityRole="button"
            onPress={() => { void forgotPassword(); }}
            testID="forgot-password"
            style={styles.forgot}
          >
            <Text style={styles.link}>Forgot password?</Text>
          </Pressable> : null}
          <AppButton onPress={() => { void submit(); }} testID="login-submit" style={styles.submit}>
            <Text style={styles.loginButtonLabel}>{busy ? 'Please wait…' : mode === 'signup' ? 'Create account' : 'Log in'}</Text>
            <Feather name="arrow-right" size={18} color={sedad.white} />
          </AppButton>
          {pendingEmail ? <Pressable accessibilityRole="button" testID="resend-confirmation"
            onPress={() => { void resendConfirmation(); }}>
            <Text style={styles.link}>Resend confirmation email</Text>
          </Pressable> : null}
        </View>

        <View style={styles.footer}>
          <View style={styles.inline}>
            <Text style={styles.footerText}>{mode === 'signup' ? 'Already have an account? ' : 'New to SEDAD? '}</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => { if (busy) return; setMode(mode === 'signin' ? 'signup' : 'signin'); setMessage(''); }}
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
