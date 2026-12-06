import { useEffect, useState } from 'react';
import { AppState, Platform, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { Feather } from '@expo/vector-icons';
import { sedad } from '@/constants/colors';

const STREAM_URL = 'http://172.20.10.4:8085/stream.mjpg';

const html = `<!DOCTYPE html>
<html>
<head>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#152f46}
img{width:100%;height:100%;object-fit:contain}
</style>
</head>
<body>
<img id="camera" alt="">
<script>
const camera = document.getElementById('camera');
function send(value) {
  window.ReactNativeWebView.postMessage(value);
}
function connect() {
  camera.src = '${STREAM_URL}?t=' + Date.now();
}
camera.onload = () => send('CONNECTED');
camera.onerror = () => {
  send('ERROR');
  setTimeout(connect, 3000);
};
connect();
</script>
</body>
</html>`;

export function LiveCameraFeed() {
  const [active, setActive] = useState(AppState.currentState === 'active');
  const [state, setState] = useState('CONNECTING');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const sub = AppState.addEventListener('change', value => {
      setActive(value === 'active');
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!active || state !== 'ERROR') return;
    const timer = setTimeout(() => {
      setState('CONNECTING');
      setAttempt(value => value + 1);
    }, 4000);
    return () => clearTimeout(timer);
  }, [active, state]);

  return (
    <View pointerEvents="none" style={styles.container}>
      {Platform.OS !== 'web' && active ? (
        <WebView
          key={attempt}
          source={{ html, baseUrl: 'http://172.20.10.4:8085/' }}
          originWhitelist={['http://172.20.10.4:8085']}
          onShouldStartLoadWithRequest={request =>
            request.url === 'about:blank' ||
            request.url.startsWith('http://172.20.10.4:8085/')
          }
          javaScriptEnabled
          scrollEnabled={false}
          bounces={false}
          style={styles.video}
          onMessage={event => setState(event.nativeEvent.data)}
          onError={() => setState('ERROR')}
          onHttpError={() => setState('ERROR')}
        />
      ) : null}
      {Platform.OS === 'web' || !active || state === 'ERROR' ? (
        <View style={styles.notice}>
          <Feather name="video-off" size={24} color={sedad.white} />
          <Text style={styles.title}>Camera Feed Unavailable</Text>
          <Text style={styles.description}>
            {Platform.OS === 'web'
              ? 'Open the mobile app on the camera network.'
              : 'Waiting for camera connection.'}
          </Text>
        </View>
      ) : null}
      <Text style={styles.label}>LOCAL CAMERA FEED</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFill,
    backgroundColor: sedad.navy,
    overflow: 'hidden',
  },
  video: {
    flex: 1,
    backgroundColor: sedad.navy,
  },
  notice: {
    ...StyleSheet.absoluteFill,
    backgroundColor: sedad.navy,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    padding: 20,
  },
  title: {
    color: sedad.white,
    fontSize: 13,
    fontWeight: '600',
  },
  description: {
    color: sedad.navyText,
    fontSize: 11,
    textAlign: 'center',
  },
  label: {
    position: 'absolute',
    bottom: 12,
    left: 12,
    color: sedad.white,
    backgroundColor: sedad.navy,
    padding: 6,
    borderRadius: 6,
    fontSize: 9,
  },
});
