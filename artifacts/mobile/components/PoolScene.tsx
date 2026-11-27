import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import Svg, { Path, Rect } from "react-native-svg";
import { radius, sedad, spacing } from "@/constants/colors";

type PoolStatus = "Safe" | "Warning" | "Danger" | "Unknown";
export type PoolSceneDataLabel = "LIVE" | "API" | "DEMO" | "UNVERIFIED";

type PoolSceneProps = {
  status?: PoolStatus;
  dataLabel?: PoolSceneDataLabel;
  onExpand?: () => void;
  showExpand?: boolean;
  style?: StyleProp<ViewStyle>;
};

export function PoolScene({
  status = "Unknown",
  onExpand,
  showExpand = true,
  style,
}: PoolSceneProps) {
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
        <Rect
          x={39}
          y={35}
          width={262}
          height={380}
          rx={42}
          fill={sedad.white}
        />
        <Rect
          x={47}
          y={43}
          width={246}
          height={364}
          rx={34}
          fill={sedad.water}
        />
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
        <Path
          d="M314 68q-20-25 6-43 24 16 8 45M17 368q-20-25 6-43 24 16 8 45"
          fill={sedad.blue}
          fillOpacity={0.55}
        />
      </Svg>

      <View style={styles.top}>
        <View style={styles.statusPill}>
          <View style={styles.statusDot} />
          <Text style={styles.statusText}>
            POOL STATUS · {status.toUpperCase()}
          </Text>
        </View>

        {showExpand ? (
          <View pointerEvents="none" style={styles.expand}>
            <Feather name="maximize" size={16} color={sedad.ink} />
          </View>
        ) : null}
      </View>

      <View style={styles.unavailable}>
        <View style={styles.unavailableIcon}>
          <Feather name="video-off" size={25} color={sedad.muted} />
        </View>
        <Text style={styles.unavailableTitle}>Camera Feed Unavailable</Text>
        <Text style={styles.unavailableDescription}>
          Live camera monitoring is not connected yet.
        </Text>
      </View>

      <Text style={styles.cameraLabel}>ILLUSTRATIVE POOL VIEW</Text>
    </>
  );

  const sceneStyle = [styles.scene, style];

  return onExpand ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Open pool view"
      accessibilityHint="Opens the expanded pool view."
      onPress={onExpand}
      testID="camera-expand"
      style={sceneStyle}
    >
      {sceneContent}
    </Pressable>
  ) : (
    <View
      accessibilityLabel="Illustrative pool view. Camera feed is unavailable."
      style={sceneStyle}
    >
      {sceneContent}
    </View>
  );
}

const styles = StyleSheet.create({
  scene: {
    height: 270,
    overflow: "hidden",
    borderRadius: radius.card,
    backgroundColor: sedad.tile,
    position: "relative",
  },
  top: {
    position: "absolute",
    top: spacing[3],
    left: spacing[3],
    right: spacing[3],
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing[1],
    backgroundColor: sedad.white,
    paddingVertical: 5,
    paddingHorizontal: spacing[2],
    borderRadius: 20,
  },
  statusDot: {
    height: 6,
    width: 6,
    borderRadius: 3,
    backgroundColor: sedad.muted,
  },
  statusText: {
    color: sedad.ink,
    fontSize: 9,
    fontWeight: "600",
    letterSpacing: 0.4,
  },
  expand: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: sedad.white,
    alignItems: "center",
    justifyContent: "center",
  },
  unavailable: {
    position: "absolute",
    top: "35%",
    left: 15,
    right: 15,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: sedad.white,
    padding: spacing[3],
    borderRadius: radius.card,
  },
  unavailableIcon: {
    marginBottom: spacing[2],
  },
  unavailableTitle: {
    color: sedad.ink,
    fontSize: 13,
    fontWeight: "700",
    textAlign: "center",
  },
  unavailableDescription: {
    color: sedad.muted,
    fontSize: 10,
    textAlign: "center",
    marginTop: spacing[1],
  },
  cameraLabel: {
    position: "absolute",
    bottom: spacing[3],
    left: spacing[3],
    color: sedad.ink,
    backgroundColor: sedad.white,
    borderRadius: 6,
    overflow: "hidden",
    paddingHorizontal: spacing[2],
    paddingVertical: 5,
    fontSize: 8,
    letterSpacing: 1,
  },
});
