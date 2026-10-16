import { Alert, Platform } from 'react-native';

// React Native Web's Alert.alert is a no-op. Save failures must be visible in
// Preview as well as on a phone, rather than looking like successful saves.
export function showSaveError(title: string, message: string): void {
  if (Platform.OS === 'web') {
    window.alert(`${title}\n\n${message}`);
    return;
  }
  Alert.alert(title, message);
}
