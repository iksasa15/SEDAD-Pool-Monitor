import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import type { SafetyNetDeviceStatus } from '@/context/AppContext';
import { radius, sedad, spacing } from '@/constants/colors';

type SafetyNetControlModalProps = {
  visible: boolean;
  status: SafetyNetDeviceStatus;
  onRaise: () => void;
  onLower: () => void;
  onClose: () => void;
};

export function SafetyNetControlModal({
  visible,
  status,
  onRaise,
  onLower,
  onClose,
}: SafetyNetControlModalProps) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close Safety Net controls"
          onPress={onClose}
          style={styles.backdrop}
          testID="safety-net-modal-backdrop"
        />
        <View
          accessible
          accessibilityViewIsModal
          accessibilityLabel="Safety Net controls"
          style={styles.card}
          testID="safety-net-control-modal"
        >
          <View style={styles.header}>
            <View style={styles.heading}>
              <Text style={styles.title}>Safety Net controls</Text>
              <Text style={styles.subtitle}>Set the current net position</Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close Safety Net controls"
              hitSlop={8}
              onPress={onClose}
              style={({ pressed }) => [
                styles.closeButton,
                pressed && styles.pressed,
              ]}
              testID="safety-net-modal-close"
            >
              <Feather name="x" size={18} color={sedad.ink} />
            </Pressable>
          </View>

          <View style={styles.statusRow}>
            <Text style={styles.statusLabel}>Current status</Text>
            <Text
              style={[
                styles.statusValue,
                status === 'Raised' && styles.raisedStatus,
                status === 'Lowered' && styles.loweredStatus,
              ]}
              testID="safety-net-modal-status"
            >
              {status}
            </Text>
          </View>

          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Raise Net"
              accessibilityHint="Sets Safety Net status to Raised"
              accessibilityState={{ selected: status === 'Raised' }}
              onPress={onRaise}
              style={({ pressed }) => [
                styles.action,
                status === 'Raised' && styles.actionSelected,
                pressed && styles.pressed,
              ]}
              testID="safety-net-modal-raise"
            >
              <Feather name="arrow-up" size={15} color={sedad.blue} />
              <Text
                style={[
                  styles.actionText,
                  status === 'Raised' && styles.actionTextSelected,
                ]}
              >
                Raise Net
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Lower Net"
              accessibilityHint="Sets Safety Net status to Lowered"
              accessibilityState={{ selected: status === 'Lowered' }}
              onPress={onLower}
              style={({ pressed }) => [
                styles.action,
                status === 'Lowered' && styles.actionSelected,
                pressed && styles.pressed,
              ]}
              testID="safety-net-modal-lower"
            >
              <Feather name="arrow-down" size={15} color={sedad.blue} />
              <Text
                style={[
                  styles.actionText,
                  status === 'Lowered' && styles.actionTextSelected,
                ]}
              >
                Lower Net
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing[5],
  },
  backdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(21, 47, 70, 0.34)',
  },
  card: {
    zIndex: 1,
    elevation: 4,
    width: '100%',
    maxWidth: 360,
    gap: spacing[4],
    borderRadius: radius.card,
    backgroundColor: sedad.white,
    padding: spacing[5],
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing[3],
  },
  heading: {
    flex: 1,
    gap: spacing[1],
  },
  title: {
    color: sedad.ink,
    fontSize: 16,
    fontWeight: '600',
  },
  subtitle: {
    color: sedad.muted,
    fontSize: 11,
  },
  closeButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 18,
    backgroundColor: sedad.wash,
  },
  statusRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing[2],
    borderRadius: radius.control,
    backgroundColor: sedad.paper,
    paddingHorizontal: spacing[3],
  },
  statusLabel: {
    color: sedad.muted,
    fontSize: 11,
  },
  statusValue: {
    color: sedad.ink,
    fontSize: 12,
    fontWeight: '600',
  },
  raisedStatus: {
    color: sedad.warning,
  },
  loweredStatus: {
    color: sedad.safe,
  },
  actions: {
    flexDirection: 'row',
    gap: spacing[2],
  },
  action: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[1],
    borderWidth: 1,
    borderColor: sedad.line,
    borderRadius: radius.control,
    backgroundColor: sedad.white,
    paddingHorizontal: spacing[2],
  },
  actionSelected: {
    borderColor: sedad.blue,
    backgroundColor: sedad.wash,
  },
  actionText: {
    color: sedad.muted,
    fontSize: 11,
    fontWeight: '500',
  },
  actionTextSelected: {
    color: sedad.blue,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.65,
  },
});
