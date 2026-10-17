import { useMemo } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PoolScene, type PoolSceneDataLabel } from '@/components/PoolScene';
import { sedad, spacing } from '@/constants/colors';

type PoolStatus = 'Safe' | 'Warning' | 'Danger';

type PoolImageViewerProps = {
  status: PoolStatus;
  dataLabel?: PoolSceneDataLabel;
  onClose: () => void;
};

const MAX_ZOOM = 4;
const HOME_SCENE_HEIGHT = 270;

export function PoolImageViewer({ status, dataLabel, onClose }: PoolImageViewerProps) {
  const { height, width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const scale = useSharedValue(1);
  const pinchStartScale = useSharedValue(1);
  const topInset =
    Platform.OS === 'web' ? Math.max(insets.top, 67) : insets.top;
  const bottomInset =
    Platform.OS === 'web' ? Math.max(insets.bottom, 34) : insets.bottom;

  const sceneAspectRatio = Math.max(
    0.8,
    (width - spacing[5] * 2) / HOME_SCENE_HEIGHT,
  );
  const sceneHeight = Math.max(1, height - topInset - bottomInset);
  const imageWidth = Math.min(width, sceneHeight * sceneAspectRatio);
  const imageHeight = imageWidth / sceneAspectRatio;

  const pinchGesture = useMemo(
    () =>
      Gesture.Pinch()
        .onBegin(() => {
          pinchStartScale.value = scale.value;
        })
        .onUpdate((event) => {
          scale.value = Math.min(
            MAX_ZOOM,
            Math.max(1, pinchStartScale.value * event.scale),
          );
        }),
    [pinchStartScale, scale],
  );
  const imageTransform = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));
  const zoomBy = (amount: number) => {
    scale.value = Math.min(MAX_ZOOM, Math.max(1, scale.value + amount));
  };

  return (
    <Modal
      visible
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent={Platform.OS === 'android'}
    >
      <View style={styles.viewer} testID="pool-image-viewer">
        <StatusBar barStyle="light-content" backgroundColor={sedad.navy} />
        <GestureDetector gesture={pinchGesture}>
          <View
            style={[
              styles.imageStage,
              { paddingTop: topInset, paddingBottom: bottomInset },
            ]}
          >
            <Animated.View
              style={[
                styles.image,
                { width: imageWidth, height: imageHeight },
                imageTransform,
              ]}
                testID="camera-viewer-image"
            >
              <PoolScene
                status={status}
                dataLabel={dataLabel}
                showExpand={false}
                style={styles.scene}
              />
            </Animated.View>
          </View>
        </GestureDetector>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close full-screen camera viewer"
          onPress={onClose}
          testID="pool-image-close"
          hitSlop={8}
          style={({ pressed }) => [
            styles.closeButton,
            { top: topInset + spacing[3], right: spacing[4] },
            pressed && styles.closeButtonPressed,
          ]}
        >
          <Feather name="x" size={22} color={sedad.white} />
        </Pressable>

        <View
          accessibilityLabel="Camera zoom controls"
          style={[
            styles.zoomControls,
            { bottom: bottomInset + spacing[5] },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Zoom out"
            accessibilityHint="Reduces camera preview magnification"
            onPress={() => zoomBy(-0.5)}
            testID="camera-zoom-out"
            style={({ pressed }) => [
              styles.zoomButton,
              pressed && styles.zoomButtonPressed,
            ]}
          >
            <Feather name="minus" size={20} color={sedad.white} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Zoom in"
            accessibilityHint="Increases camera preview magnification"
            onPress={() => zoomBy(0.5)}
            testID="camera-zoom-in"
            style={({ pressed }) => [
              styles.zoomButton,
              pressed && styles.zoomButtonPressed,
            ]}
          >
            <Feather name="plus" size={20} color={sedad.white} />
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  viewer: {
    flex: 1,
    backgroundColor: sedad.navy,
  },
  imageStage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  image: {
    overflow: 'visible',
  },
  scene: {
    width: '100%',
    height: '100%',
    borderRadius: 0,
  },
  closeButton: {
    position: 'absolute',
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 22,
    backgroundColor: 'rgba(255,255,255,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
  },
  closeButtonPressed: {
    opacity: 0.7,
  },
  zoomControls: {
    position: 'absolute',
    left: spacing[4],
    right: spacing[4],
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: spacing[3],
    zIndex: 2,
  },
  zoomButton: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 24,
    backgroundColor: 'rgba(21,47,70,0.86)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.35)',
  },
  zoomButtonPressed: {
    opacity: 0.65,
  },
});
