import { useState } from 'react';
import {
  Alert,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { FontAwesome5, Feather } from '@expo/vector-icons';
import { router } from 'expo-router';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import { AppScreen } from '@/components/AppScreen';
import { AppButton } from '@/components/AppButton';
import { BrandMark } from '@/components/BrandMark';
import { sedad, radius, spacing } from '@/constants/colors';

const font = Platform.select({
  ios: 'AvenirNext-Regular',
  android: 'sans-serif',
  web: 'Avenir Next, Segoe UI, sans-serif',
});

export function LoginScreen() {
  const [email, setEmail] = useState('sara@example.com');
  const [password, setPassword] = useState('sedad-pool');
  const [showPassword, setShowPassword] = useState(false);

  const openHome = () => router.replace('/(tabs)');
  const submit = () => {
    if (!email.trim() || !password) {
      Alert.alert('Missing details', 'Enter your email and password to continue.');
      return;
    }
    openHome();
  };

  return (
    <AppScreen backgroundColor={sedad.white}>
      <KeyboardAwareScrollViewCompat
        style={styles.scroll}
        contentContainerStyle={styles.content}
        bottomOffset={24}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.headingBlock}>
          <View style={styles.welcomeHeading}>
            <BrandMark size={44} />
            <Text style={styles.heading}>Welcome home</Text>
          </View>
          <Text style={styles.intro}>Access your household account</Text>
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
            />
          </View>

          <View style={styles.field}>
            <Text style={styles.fieldLabel}>Password</Text>
            <View style={styles.passwordWrap}>
              <TextInput
                accessibilityLabel="Password"
                autoComplete="current-password"
                onChangeText={setPassword}
                onSubmitEditing={submit}
                returnKeyType="done"
                secureTextEntry={!showPassword}
                style={[styles.input, styles.passwordInput]}
                testID="login-password"
                value={password}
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

          <Pressable
            accessibilityRole="button"
            onPress={() => Alert.alert('Reset password', 'Password reset is not connected in this preview.')}
            testID="forgot-password"
            style={styles.forgot}
          >
            <Text style={styles.link}>Forgot password?</Text>
          </Pressable>
          <AppButton onPress={submit} testID="login-submit" style={styles.submit}>
            <Text style={styles.loginButtonLabel}>Log in</Text>
            <Feather name="arrow-right" size={18} color={sedad.white} />
          </AppButton>
        </View>

        <View style={styles.socialBlock}>
          <View style={styles.rule}>
            <View style={styles.ruleLine} />
            <Text style={styles.ruleText}>or continue with</Text>
            <View style={styles.ruleLine} />
          </View>
          <AppButton
            onPress={openHome}
            variant="secondary"
            testID="login-google"
            style={styles.socialButton}
            icon={<FontAwesome5 name="google" size={16} color={sedad.googleBlue} />}
          >
            Continue with Google
          </AppButton>
          <AppButton
            onPress={openHome}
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
            <Text style={styles.footerText}>New to SEDAD? </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => Alert.alert('Create account', 'Account creation is not connected in this preview.')}
              testID="create-account"
            >
              <Text style={styles.link}>Create account</Text>
            </Pressable>
          </View>
          <View style={[styles.rule, styles.inviteRule]}>
            <View style={styles.ruleLine} />
            <Text style={styles.ruleText}>Part of the family?</Text>
            <View style={styles.ruleLine} />
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={() => Alert.alert('Join with invite code', 'Invite-code joining is not connected in this preview.')}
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
