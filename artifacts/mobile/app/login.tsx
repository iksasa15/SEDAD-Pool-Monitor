import { Redirect } from 'expo-router';

export default function LoginRoute() {
  // Signed-out/pending users are rendered by SessionBoundary before this
  // protected navigator mounts. Approved users returning here go to Home.
  return <Redirect href="/(tabs)" />;
}
