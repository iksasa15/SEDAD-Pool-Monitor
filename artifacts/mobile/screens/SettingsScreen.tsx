import { useState } from 'react';
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import * as Clipboard from 'expo-clipboard';
import { AppScreen } from '@/components/AppScreen';
import {
  SettingsActionModal,
  type EmergencyContact,
  type EmergencyContactDraft,
  type MemberFormValues,
  type SettingsDialog,
} from '@/components/SettingsActionModal';
import { ScreenHeader } from '@/components/ScreenHeader';
import { useAppData } from '@/context/AppContext';
import { sedad, spacing } from '@/constants/colors';

type SettingRowProps = {
  label: string;
  icon: ComponentProps<typeof Feather>['name'];
  onPress: () => void;
  detail?: string;
  switchValue?: boolean;
  onSwitchChange?: () => void;
};

type HouseholdMember = MemberFormValues & { id: string };

const initialMembers: HouseholdMember[] = [
  {
    id: 'member-omar',
    name: 'Omar Al Salem',
    email: 'omar.alsalem@example.com',
    role: 'Family Member',
  },
  {
    id: 'member-lina',
    name: 'Lina Al Salem',
    email: 'lina.alsalem@example.com',
    role: 'Family Member',
  },
];

const initialEmergencyContacts: EmergencyContact[] = [
  {
    id: 'contact-sara',
    name: 'Sara Al Salem',
    phone: '+966 50 000 0101',
    relation: 'Pool owner',
  },
  {
    id: 'contact-omar',
    name: 'Omar Al Salem',
    phone: '+966 50 000 0102',
    relation: 'Family member',
  },
];

function SettingRow({
  label,
  icon,
  onPress,
  detail,
  switchValue,
  onSwitchChange,
}: SettingRowProps) {
  const isSwitch = typeof switchValue === 'boolean';
  const rowContent = (
    <>
      <View style={styles.rowLeft}>
        <Feather name={icon} size={16} color={sedad.muted} />
        <Text style={styles.rowLabel}>{label}</Text>
      </View>
      {isSwitch ? (
        <View style={styles.switchRight}>
          <Text style={styles.rowDetail}>{switchValue ? 'On' : 'Off'}</Text>
          <Switch
            accessibilityLabel={`${label}, ${switchValue ? 'On' : 'Off'}`}
            accessibilityRole="switch"
            accessibilityState={{ checked: switchValue }}
            onValueChange={onSwitchChange}
            testID={`setting-toggle-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
            trackColor={{ false: sedad.line, true: sedad.blue }}
            thumbColor={sedad.white}
            value={switchValue}
          />
        </View>
      ) : (
        <View style={styles.rowRight}>
          {detail ? <Text style={styles.rowDetail}>{detail}</Text> : null}
          {!detail ? <Feather name="chevron-right" size={17} color={sedad.muted} /> : null}
        </View>
      )}
    </>
  );

  if (isSwitch) {
    return (
      <View
        testID={`setting-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
        style={styles.settingRow}
      >
        {rowContent}
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={`Opens ${label.toLowerCase()}`}
      onPress={onPress}
      testID={`setting-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
      style={({ pressed }) => [styles.settingRow, pressed && styles.pressed]}
    >
      {rowContent}
    </Pressable>
  );
}

function GroupTitle({ children }: { children: string }) {
  return <Text style={styles.groupTitle}>{children}</Text>;
}

export function SettingsScreen() {
  const {
    notificationPreferences,
    twoStep,
    toggleNotificationPreference,
    toggleTwoStep,
    raiseSafetyNet,
    lowerSafetyNet,
    safetyNetDeviceStatus,
  } = useAppData();
  const [members, setMembers] = useState<HouseholdMember[]>(initialMembers);
  const [emergencyContacts, setEmergencyContacts] = useState<EmergencyContact[]>(
    initialEmergencyContacts,
  );
  const [dialog, setDialog] = useState<SettingsDialog | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<'idle' | 'copied' | 'failed'>('idle');

  const showInfo = (title: string, message: string) => Alert.alert(title, message);
  const createInviteCode = () => {
    const code = String(Math.floor(100_000 + Math.random() * 900_000));
    setCopyFeedback('idle');
    setDialog({ kind: 'invite', code });
  };
  const copyInviteCode = async (code: string) => {
    try {
      await Clipboard.setStringAsync(code);
      setCopyFeedback('copied');
    } catch {
      setCopyFeedback('failed');
    }
  };
  const removeMember = (member: string) => {
    setMembers((current) => current.filter((item) => item.id !== member));
    setDialog(null);
  };
  const addMember = (member: MemberFormValues) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
    setMembers((current) => [...current, { ...member, id }]);
    setDialog(null);
  };
  const openContactForm = (contact?: EmergencyContact) => {
    setDialog({ kind: 'contact-form', contact: contact ?? null });
  };
  const saveEmergencyContact = (
    contact: EmergencyContactDraft,
    contactId?: string,
  ) => {
    if (contactId) {
      setEmergencyContacts((current) =>
        current.map((item) =>
          item.id === contactId ? { ...item, ...contact } : item,
        ),
      );
    } else {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
      setEmergencyContacts((current) => [
        ...current,
        { ...contact, id, relation: 'Emergency contact' },
      ]);
    }
    setDialog({ kind: 'emergency-contacts' });
  };
  const deleteEmergencyContact = (contactId: string) => {
    setEmergencyContacts((current) =>
      current.filter((contact) => contact.id !== contactId),
    );
    setDialog({ kind: 'emergency-contacts' });
  };

  return (
    <AppScreen backgroundColor={sedad.white}>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <ScreenHeader
          title="Settings"
          subtitle="Family pool · Account and preferences"
          initials="SA"
          onAvatarPress={() => showInfo('Account', 'Sara Al Salem · Owner')}
        />

        <View style={styles.group}>
          <GroupTitle>Account</GroupTitle>
          <SettingRow
            label="Sara Al Salem"
            icon="user"
            detail="Owner"
            onPress={() => showInfo('Account', 'Sara Al Salem · Owner')}
          />
        </View>

        <View style={styles.group}>
          <GroupTitle>Preferences</GroupTitle>
          <SettingRow
            label="Emergency alerts"
            icon="bell"
            switchValue={notificationPreferences.emergencyAlerts}
            onSwitchChange={() => toggleNotificationPreference('emergencyAlerts')}
            onPress={() => toggleNotificationPreference('emergencyAlerts')}
          />
          <SettingRow
            label="Safety Net updates"
            icon="shield"
            switchValue={notificationPreferences.safetyNetUpdates}
            onSwitchChange={() => toggleNotificationPreference('safetyNetUpdates')}
            onPress={() => toggleNotificationPreference('safetyNetUpdates')}
          />
          <SettingRow
            label="Water condition alerts"
            icon="droplet"
            switchValue={notificationPreferences.waterConditionAlerts}
            onSwitchChange={() => toggleNotificationPreference('waterConditionAlerts')}
            onPress={() =>
              toggleNotificationPreference('waterConditionAlerts')
            }
          />
        </View>

        <View style={styles.group}>
          <GroupTitle>Members</GroupTitle>
          {members.map((member) => (
            <MemberRow
              key={member.id}
              member={member}
              onRemove={() =>
                setDialog({
                  kind: 'remove-member',
                  memberId: member.id,
                  memberName: member.name,
                })
              }
            />
          ))}
          <SettingRow
            label="Add member"
            icon="plus"
            detail="＋"
            onPress={() => setDialog({ kind: 'add-member' })}
          />
          <SettingRow
            label="Create invite code"
            icon="user-plus"
            detail="＋"
            onPress={createInviteCode}
          />
        </View>

        <View style={styles.group}>
          <GroupTitle>Emergency</GroupTitle>
          <SettingRow
            label="Emergency contacts"
            icon="phone"
            detail={`${emergencyContacts.length} ${
              emergencyContacts.length === 1 ? 'contact' : 'contacts'
            } ›`}
            onPress={() => setDialog({ kind: 'emergency-contacts' })}
          />
        </View>

        <View style={styles.group}>
          <GroupTitle>Privacy and security</GroupTitle>
          <SettingRow
            label="Viewing history"
            icon="clock"
            onPress={() => setDialog({ kind: 'viewing-history' })}
          />
          <SettingRow
            label="Connected devices"
            icon="smartphone"
            onPress={() => setDialog({ kind: 'connected-devices' })}
          />
          <SettingRow
            label="Two-step verification"
            icon="lock"
            switchValue={twoStep}
            onSwitchChange={toggleTwoStep}
            onPress={toggleTwoStep}
          />
          <Text style={styles.note}>No photos or video are stored</Text>
        </View>

        <View style={styles.group}>
          <GroupTitle>About</GroupTitle>
          <SettingRow
            label="About SEDAD"
            icon="info"
            detail="1.0.0 ›"
            onPress={() => showInfo('About SEDAD', 'SEDAD Smart Pool · Version 1.0.0')}
          />
        </View>
      </ScrollView>
      <SettingsActionModal
        dialog={dialog}
        copyFeedback={copyFeedback}
        emergencyContacts={emergencyContacts}
        safetyNetDeviceStatus={safetyNetDeviceStatus}
        onRaiseNet={raiseSafetyNet}
        onLowerNet={lowerSafetyNet}
        onClose={() => setDialog(null)}
        onCopyInvite={(code) => void copyInviteCode(code)}
        onAddMember={addMember}
        onConfirmRemoval={removeMember}
        onOpenContactForm={openContactForm}
        onSaveContact={saveEmergencyContact}
        onCancelContactAction={() => setDialog({ kind: 'emergency-contacts' })}
        onRequestDeleteContact={(contact) =>
          setDialog({ kind: 'delete-contact', contact })
        }
        onConfirmDeleteContact={deleteEmergencyContact}
      />
    </AppScreen>
  );
}

function MemberRow({
  member,
  onRemove,
}: {
  member: HouseholdMember;
  onRemove: () => void;
}) {
  return (
    <View style={styles.member}>
      <View style={styles.memberInfo}>
        <Text numberOfLines={1} style={styles.memberName}>
          {member.name} <Text style={styles.memberType}>· {member.role}</Text>
        </Text>
        <Text numberOfLines={1} style={styles.memberEmail}>
          {member.email}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Remove ${member.name}`}
        accessibilityHint={`Opens confirmation to remove ${member.name} from the family pool`}
        onPress={onRemove}
        testID={`member-remove-${member.id}`}
        style={({ pressed }) => [styles.removeButton, pressed && styles.pressed]}
      >
        <Text style={styles.removeText}>Remove</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    flexGrow: 1,
    paddingHorizontal: spacing[5],
    paddingTop: spacing[1],
    paddingBottom: spacing[3],
    gap: spacing[2],
  },
  group: {
    gap: spacing[1],
  },
  groupTitle: {
    color: sedad.muted,
    fontSize: 9,
    fontWeight: '600',
    letterSpacing: 1.4,
    textTransform: 'uppercase',
    lineHeight: 14,
  },
  settingRow: {
    width: '100%',
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: sedad.line,
    paddingVertical: spacing[1],
  },
  rowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    flex: 1,
  },
  rowLabel: {
    color: sedad.ink,
    fontSize: 12,
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1],
  },
  switchRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1],
  },
  rowDetail: {
    color: sedad.muted,
    fontSize: 10,
  },
  member: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing[2],
  },
  memberInfo: {
    flex: 1,
    gap: 2,
  },
  memberName: {
    color: sedad.ink,
    fontSize: 11,
  },
  memberType: {
    color: sedad.muted,
    fontSize: 10,
  },
  memberEmail: {
    color: sedad.muted,
    fontSize: 9,
  },
  removeButton: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: spacing[2],
  },
  removeText: {
    color: sedad.muted,
    fontSize: 10,
  },
  note: {
    color: sedad.muted,
    fontSize: 9,
    marginTop: spacing[1],
  },
  pressed: {
    opacity: 0.65,
  },
});
