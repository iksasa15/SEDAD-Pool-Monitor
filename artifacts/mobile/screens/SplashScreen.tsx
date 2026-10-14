import { StyleSheet, Text, View } from 'react-native';
import { BrandMark } from '@/components/BrandMark';
import { AppScreen } from '@/components/AppScreen';
import { sedad, spacing } from '@/constants/colors';

export function SplashScreen() {
  return (
    <AppScreen backgroundColor={sedad.navy}>
      <View style={styles.container}>
        <BrandMark color={sedad.white} />
        <Text style={styles.brand}>SEDAD</Text>
        <Text style={styles.tagline}>You&apos;re safe with SEDAD</Text>
        <View style={styles.dots} accessibilityLabel="Loading">
          <View style={[styles.dot, styles.dotDim]} />
          <View style={styles.dot} />
          <View style={[styles.dot, styles.dotDim]} />
        </View>
      </View>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: 90,
    gap: spacing[5],
    backgroundColor: sedad.navy,
  },
  brand: {
    color: sedad.white,
    fontSize: 34,
    fontWeight: '500',
    letterSpacing: 9,
    marginLeft: 9,
  },
  tagline: {
    color: sedad.navyText,
    fontSize: 12,
  },
  dots: {
    position: 'absolute',
    bottom: 60,
    flexDirection: 'row',
    gap: 6,
  },
  dot: {
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: sedad.navyText,
  },
  dotDim: {
    opacity: 0.45,
  },
});
