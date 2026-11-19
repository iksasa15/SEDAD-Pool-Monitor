import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Feather } from '@expo/vector-icons';
import Svg, { Circle, Ellipse, G, Path, Rect } from 'react-native-svg';
import { radius, sedad, spacing } from '@/constants/colors';

type PoolStatus = 'Safe' | 'Warning' | 'Danger' | 'Unknown';
export type PoolSceneDataLabel = 'LIVE' | 'API' | 'DEMO' | 'UNVERIFIED';

type PoolSceneProps = {
  status?: PoolStatus;
  dataLabel?: PoolSceneDataLabel;
  onExpand?: () => void;
  showExpand?: boolean;
  style?: StyleProp<ViewStyle>;
};

export function PoolScene({
  status = 'Unknown',
  dataLabel = 'UNVERIFIED',
  onExpand,
  showExpand = true,
  style,
}: PoolSceneProps) {
  const alert = status === 'Danger';

  const sceneContent = (
    <>
      <Svg
        style={StyleSheet.absoluteFill}
        viewBox="0 0 340 450"
        preserveAspectRatio="none"
      >
        <Rect width="340" height="450" fill={sedad.tile} />
        <Path
          d="M0 45h340M0 90h340M0 135h340M0 180h340M0 225h340M0 270h340M0 315h340M0 360h340M0 405h340M45 0v450M90 0v450M135 0v450M180 0v450M225 0v450M270 0v450M315 0v450"
          stroke={sedad.white}
          strokeOpacity={0.35}
          strokeWidth={1}
        />
        <Rect x={39} y={35} width={262} height={380} rx={42} fill={sedad.white} />
        <Rect x={47} y={43} width={246} height={364} rx={34} fill={sedad.water} />
        <Path
          d="M70 95q50-20 105 0t95 0M60 165q50-20 105 0t110 0M60 240q50-20 105 0t110 0M60 315q50-20 105 0t110 0M75 370q50-20 100 0t90 0"
          stroke={sedad.white}
          strokeOpacity={0.3}
          strokeWidth={2}
          fill="none"
        />
        <Path
          d="M90 42v35m16-35v35M90 55h16M90 66h16"
          stroke={sedad.muted}
          strokeWidth={3}
        />
        <G transform="translate(121 174) rotate(-20)">
          <Ellipse rx={9} ry={21} fill={sedad.blue} />
          <Circle cy={-25} r={8} fill={sedad.skin} />
          <Path
            d="m-8-10-15 12m31-12 15 12M-5 20l-7 22m17-22 7 22"
            stroke={sedad.skin}
            strokeWidth={5}
          />
        </G>
        <G transform="translate(222 297) rotate(24)">
          <Ellipse rx={8} ry={18} fill={sedad.white} />
          <Circle cy={-23} r={7} fill={sedad.skin} />
          <Path
            d="m-7-9-13 13m27-13 13 13M-4 17l-6 18m14-18 6 18"
            stroke={sedad.skin}
            strokeWidth={5}
          />
        </G>
        <Path
          d="M314 68q-20-25 6-43 24 16 8 45M17 368q-20-25 6-43 24 16 8 45"
          fill={sedad.blue}
          fillOpacity={0.55}
        />
      </Svg>

      <View style={styles.top}>
        <View style={styles.livePill}>
          <View style={styles.liveDot} />
          <Text style={styles.liveText}>{dataLabel} · {status.toUpperCase()}</Text>
        </View>
        {showExpand ? (
          <View pointerEvents="none" style={styles.expand}>
            <Feather name="maximize" size={16} color={sedad.ink} />
          </View>
        ) : null}
      </View>

      <View style={[styles.detection, styles.firstDetection, alert && styles.alertDetection]}>
        <Text style={[styles.detectionLabel, alert && styles.alertDetectionLabel]}>
          {alert ? 'Check swimmer' : 'Swimmer 01'}
        </Text>
      </View>
      <View style={[styles.detection, styles.secondDetection]}>
        <Text style={styles.detectionLabel}>Swimmer 02</Text>
      </View>
      <Text style={styles.cameraLabel}>GARDEN CAMERA</Text>
    </>
  );

  const sceneStyle = [styles.scene, style];

  return onExpand ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Open full-screen camera viewer"
      accessibilityHint="Opens camera controls with pinch-to-zoom."
      onPress={onExpand}
      testID="camera-expand"
      style={sceneStyle}
    >
      {sceneContent}
    </Pressable>
  ) : (
    <View
      accessibilityLabel="Mock garden camera view showing the family pool"
      style={sceneStyle}
    >
      {sceneContent}
    </View>
  );
}

const styles = StyleSheet.create({
  scene: {
    height: 270,
    overflow: 'hidden',
    borderRadius: radius.card,
    backgroundColor: sedad.tile,
    position: 'relative',
  },
  top: {
    position: 'absolute',
    top: spacing[3],
    left: spacing[3],
    right: spacing[3],
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  livePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1],
    backgroundColor: sedad.white,
    paddingVertical: 5,
    paddingHorizontal: spacing[2],
    borderRadius: 20,
  },
  liveDot: {
    height: 6,
    width: 6,
    borderRadius: 3,
    backgroundColor: sedad.safe,
  },
  liveText: {
    color: sedad.ink,
    fontSize: 9,
    fontWeight: '600',
    letterSpacing: 0.4,
  },
  expand: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: sedad.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
  detection: {
    position: 'absolute',
    width: '21%',
    height: '20%',
    borderWidth: 1,
    borderColor: sedad.safe,
    borderRadius: 5,
  },
  firstDetection: {
    left: '26%',
    top: '30%',
  },
  secondDetection: {
    left: '57%',
    top: '58%',
  },
  detectionLabel: {
    position: 'absolute',
    top: -16,
    left: -1,
    overflow: 'hidden',
    color: sedad.white,
    backgroundColor: sedad.safe,
    fontSize: 7,
    paddingHorizontal: 4,
    paddingVertical: 2,
    borderRadius: 3,
  },
  alertDetection: {
    borderColor: sedad.danger,
  },
  alertDetectionLabel: {
    backgroundColor: sedad.danger,
  },
  cameraLabel: {
    position: 'absolute',
    bottom: spacing[3],
    left: spacing[3],
    color: sedad.ink,
    backgroundColor: sedad.white,
    borderRadius: 6,
    overflow: 'hidden',
    paddingHorizontal: spacing[2],
    paddingVertical: 5,
    fontSize: 8,
    letterSpacing: 1,
  },
  pressed: {
    opacity: 0.75,
  },
});
