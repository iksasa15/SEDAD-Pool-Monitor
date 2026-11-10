import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { sedad, spacing } from '@/constants/colors';

type BottomNavProps = {
  activeRoute: string;
  bottomInset: number;
  onNavigate: (routeName: 'index' | 'history' | 'settings') => void;
};

const tabs = [
  { name: 'index', label: 'Home', icon: 'home' as const },
  { name: 'history', label: 'History', icon: 'clock' as const },
  { name: 'settings', label: 'Settings', icon: 'settings' as const },
] as const;

export function BottomNav({
  activeRoute,
  bottomInset: nativeBottomInset,
  onNavigate,
}: BottomNavProps) {
  const bottomInset = Platform.OS === 'web' ? 34 : nativeBottomInset;

  return (
    <View
      accessibilityRole="tablist"
      style={[
        styles.bar,
        {
          height: (Platform.OS === 'web' ? 84 : 70) + (Platform.OS === 'web' ? 0 : bottomInset),
          paddingBottom: bottomInset,
        },
      ]}
    >
      {tabs.map((tab) => {
        const active = activeRoute === tab.name;

        return (
          <Pressable
            key={tab.name}
            accessibilityRole="tab"
            accessibilityLabel={tab.label}
            accessibilityState={{ selected: active }}
            onPress={() => onNavigate(tab.name)}
            testID={`tab-${tab.name}`}
            style={({ pressed }) => [styles.tab, pressed && styles.pressed]}
          >
            <View style={[styles.marker, active && styles.markerActive]} />
            <Feather
              name={tab.icon}
              size={21}
              color={active ? sedad.blue : sedad.muted}
            />
            <Text style={[styles.label, active && styles.labelActive]}>
              {tab.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingTop: spacing[1],
    backgroundColor: sedad.white,
    borderTopWidth: 1,
    borderTopColor: sedad.line,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'flex-start',
    gap: 5,
    paddingTop: spacing[1],
  },
  marker: {
    width: 19,
    height: 2,
    borderRadius: 2,
    backgroundColor: 'transparent',
  },
  markerActive: {
    backgroundColor: sedad.blue,
  },
  label: {
    color: sedad.muted,
    fontSize: 10,
  },
  labelActive: {
    color: sedad.blue,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.65,
  },
});
