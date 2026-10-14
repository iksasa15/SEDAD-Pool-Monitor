import { Children } from 'react';
import type { PropsWithChildren, ReactNode } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { radius, sedad, spacing } from '@/constants/colors';

type AppButtonProps = PropsWithChildren<{
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger' | 'text';
  icon?: ReactNode;
  testID: string;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}>;

export function AppButton({
  children,
  onPress,
  variant = 'primary',
  icon,
  testID,
  accessibilityLabel,
  style,
}: AppButtonProps) {
  const textColor =
    variant === 'primary' || variant === 'danger'
      ? sedad.white
      : variant === 'text'
        ? sedad.blue
        : sedad.ink;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.button,
        variant === 'primary' && styles.primary,
        variant === 'secondary' && styles.secondary,
        variant === 'danger' && styles.danger,
        variant === 'text' && styles.textButton,
        pressed && styles.pressed,
        style,
      ]}
    >
      {icon}
      {Children.map(children, (child, index) =>
        typeof child === 'string' || typeof child === 'number' ? (
          <Text key={`button-label-${index}`} style={[styles.label, { color: textColor }]}>
            {child}
          </Text>
        ) : (
          child
        ),
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 48,
    paddingHorizontal: spacing[4],
    borderRadius: radius.control,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: spacing[2],
  },
  primary: {
    backgroundColor: sedad.blue,
  },
  secondary: {
    backgroundColor: sedad.white,
    borderWidth: 1,
    borderColor: sedad.line,
  },
  danger: {
    backgroundColor: sedad.danger,
  },
  textButton: {
    alignSelf: 'flex-start',
    paddingHorizontal: 0,
    minHeight: 40,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.72,
  },
});
