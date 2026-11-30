
import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import * as Clipboard from 'expo-clipboard';
import { useQueryClient } from '@tanstack/react-query';
import {
  customFetch,
  getGetEmergencyContactsQueryKey,
  getGetFamilyMembersQueryKey,
  useCreateEmergencyContact,
  useCreateFamilyMember,
  useDeleteEmergencyContact,
  useDeleteFamilyMember,
  useGetEmergencyContacts,
  useGetFamilyMembers,
  useUpdateEmergencyContact,
  useUpdateFamilyMember,
} from '@workspace/api-client-react';
import type {
  EmergencyContact as ApiEmergencyContact,
  FamilyMember as ApiFamilyMember,
} from '@workspace/api-client-react';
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
import { showSaveError } from '@/utils/showSaveError';
import { ApiDataNotice } from '@/components/ApiDataNotice';
import { useUserSession } from '@/context/UserSession';

type SettingRowProps = {
  label: string;
  icon: ComponentProps<typeof Feather>['name'];
  onPress: () => void;
  detail?: string;
  switchValue?: boolean;
  onSwitchChange?: () => void;
};

type HouseholdMember = MemberFormValues & { id: string };

function isApiUnavailableError(error: unknown): boolean {
  if (error && typeof error === 'object' && 'status' in error) {
    return Number((error as { status: unknown }).status) >= 500;
  }
  return true;
}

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
  const session = useUserSession();
  const {
    notificationPreferences,
    twoStep,
    toggleNotificationPreference,
    toggleTwoStep,
    raiseSafetyNet,
    lowerSafetyNet,
    safetyNetDeviceStatus,
    poolDevices,
    poolDevicesLoading,
    poolDevicesError,
    poolDevicesUsingMock,
    poolDevicesSaving,
    refreshPoolDevices,
  } = useAppData();

  const queryClient = useQueryClient();

  const familyMembersQuery = useGetFamilyMembers({
    query: { queryKey: getGetFamilyMembersQueryKey(), retry: 2, refetchOnMount: 'always' },
  });

  const emergencyContactsQuery = useGetEmergencyContacts({
    query: { queryKey: getGetEmergencyContactsQueryKey(), retry: 2, refetchOnMount: 'always' },
  });

  const createFamilyMemberMutation = useCreateFamilyMember();
  const updateFamilyMemberMutation = useUpdateFamilyMember();
  const deleteFamilyMemberMutation = useDeleteFamilyMember();
  const createEmergencyContactMutation = useCreateEmergencyContact();
  const updateEmergencyContactMutation = useUpdateEmergencyContact();
  const deleteEmergencyContactMutation = useDeleteEmergencyContact();

  const [dialog, setDialog] = useState<SettingsDialog | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<'idle' | 'copied' | 'failed'>('idle');

  const [nameModalVisible, setNameModalVisible] = useState(false);
  const [nameDraft, setNameDraft] = useState(session?.name ?? '');
  const [nameSaving, setNameSaving] = useState(false);

  const members: HouseholdMember[] =
    familyMembersQuery.data?.map(({ id, name, email, role }) => ({
      id,
      name,
      email,
      role,
    })) ??
    (familyMembersQuery.isError && isApiUnavailableError(familyMembersQuery.error)
      ? initialMembers
      : []);

  const emergencyContacts: EmergencyContact[] =
    emergencyContactsQuery.data?.map(({ id, name, phone, relation }) => ({
      id,
      name,
      phone,
      relation,
    })) ??
    (emergencyContactsQuery.isError &&
    isApiUnavailableError(emergencyContactsQuery.error)
      ? initialEmergencyContacts
      : []);

  const membersSaving =
    createFamilyMemberMutation.isPending ||
    updateFamilyMemberMutation.isPending ||
    deleteFamilyMemberMutation.isPending;

  const contactsSaving =
    createEmergencyContactMutation.isPending ||
    updateEmergencyContactMutation.isPending ||
    deleteEmergencyContactMutation.isPending;

  const memberNotice = (
    <ApiDataNotice
      resource="members"
      loading={familyMembersQuery.isLoading}
      saving={membersSaving}
      error={familyMembersQuery.isError}
      hasData={familyMembersQuery.data !== undefined}
      usingMock={!familyMembersQuery.data && isApiUnavailableError(familyMembersQuery.error)}
      onRetry={() => void familyMembersQuery.refetch()}
    />
  );

  const contactNotice = (
    <ApiDataNotice
      resource="emergency contacts"
      loading={emergencyContactsQuery.isLoading}
      saving={contactsSaving}
      error={emergencyContactsQuery.isError}
      hasData={emergencyContactsQuery.data !== undefined}
      usingMock={!emergencyContactsQuery.data && isApiUnavailableError(emergencyContactsQuery.error)}
      onRetry={() => void emergencyContactsQuery.refetch()}
    />
  );

  const deviceNotice = (
    <ApiDataNotice
      resource="connected devices"
      loading={poolDevicesLoading}
      saving={poolDevicesSaving}
      error={poolDevicesError}
      hasData={poolDevices.length > 0 && !poolDevicesUsingMock}
      usingMock={poolDevicesUsingMock}
      onRetry={() => void refreshPoolDevices()}
    />
  );

  const memberDialog =
    dialog?.kind === 'add-member' ||
    dialog?.kind === 'edit-member' ||
    dialog?.kind === 'remove-member';

  const contactDialog =
    dialog?.kind === 'emergency-contacts' ||
    dialog?.kind === 'contact-form' ||
    dialog?.kind === 'delete-contact';

  const deviceDialog = dialog?.kind === 'connected-devices';

  const showInfo = (title: string, message: string) =>
    Alert.alert(title, message);

  const showRequestError = (error: unknown) => {
    const message =
      error instanceof Error ? error.message : 'Please try again.';

    showSaveError(
      'Changes were not saved',
      `The server could not confirm this change. Check your connection and try again.\n\n${message}`,
    );
  };

  const openNameEditor = () => {
    setNameDraft(session?.name ?? '');
    setNameModalVisible(true);
  };

  const saveAccountName = async () => {
    const trimmedName = nameDraft.trim();

    if (!trimmedName) {
      Alert.alert('Name required', 'Please enter your name.');
      return;
    }

    if (!session?.userId) {
      Alert.alert('Session unavailable', 'Please sign in again and try again.');
      return;
    }

    if (trimmedName === session.name) {
      setNameModalVisible(false);
      return;
    }

    setNameSaving(true);

    try {
      const updatedUser = await customFetch<{ name: string }>(
        `/api/users/${session.userId}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ name: trimmedName }),
          responseType: 'json',
        },
      );

      if (!updatedUser?.name) {
        throw new Error('The server did not return the updated account name.');
      }

      session.setName(updatedUser.name);
      setNameDraft(updatedUser.name);
      setNameModalVisible(false);

      Alert.alert('Name updated', 'Your account name has been updated successfully.');
    } catch (error) {
      showRequestError(error);
    } finally {
      setNameSaving(false);
    }
  };

  const copyInviteCode = async (code: string) => {
    try {
      await Clipboard.setStringAsync(code);
      setCopyFeedback('copied');
    } catch {
      setCopyFeedback('failed');
    }
  };

  const addMember = async (member: MemberFormValues) => {
    try {
      const created = await createFamilyMemberMutation.mutateAsync({
        data: member,
      });

      queryClient.setQueryData<ApiFamilyMember[]>(
        familyMembersQuery.queryKey,
        (current) => [...(current ?? []), created],
      );

      setDialog(null);
      await queryClient.invalidateQueries({ queryKey: familyMembersQuery.queryKey });
    } catch (error) {
      showRequestError(error);
    }
  };

  const updateMember = async (
    memberId: string,
    member: MemberFormValues,
  ) => {
    try {
      const updated = await updateFamilyMemberMutation.mutateAsync({
        id: memberId,
        data: member,
      });

      queryClient.setQueryData<ApiFamilyMember[]>(
        familyMembersQuery.queryKey,
        (current) =>
          (current ?? []).map((item) =>
            item.id === memberId ? updated : item,
          ),
      );

      setDialog(null);
      await queryClient.invalidateQueries({ queryKey: familyMembersQuery.queryKey });
    } catch (error) {
      showRequestError(error);
    }
  };

  const removeMember = async (memberId: string) => {
    try {
      await deleteFamilyMemberMutation.mutateAsync({ id: memberId });

      queryClient.setQueryData<ApiFamilyMember[]>(
        familyMembersQuery.queryKey,
        (current) => current?.filter((item) => item.id !== memberId) ?? [],
      );

      setDialog(null);
      await queryClient.invalidateQueries({ queryKey: familyMembersQuery.queryKey });
    } catch (error) {
      showRequestError(error);
    }
  };

  const openContactForm = (contact?: EmergencyContact) => {
    setDialog({ kind: 'contact-form', contact: contact ?? null });
  };

  const saveEmergencyContact = async (
    contact: EmergencyContactDraft,
    contactId?: string,
  ) => {
    try {
      if (contactId) {
        const updated = await updateEmergencyContactMutation.mutateAsync({
          id: contactId,
          data: contact,
        });

        queryClient.setQueryData<ApiEmergencyContact[]>(
          emergencyContactsQuery.queryKey,
          (current) =>
            (current ?? []).map((item) =>
              item.id === contactId ? updated : item,
            ),
        );
      } else {
        const input = {
          ...contact,
          relation: 'Emergency contact',
          priority: emergencyContacts.length + 1,
        };

        const created = await createEmergencyContactMutation.mutateAsync({
          data: input,
        });

        queryClient.setQueryData<ApiEmergencyContact[]>(
          emergencyContactsQuery.queryKey,
          (current) => [...(current ?? []), created],
        );
      }

      setDialog({ kind: 'emergency-contacts' });
      await queryClient.invalidateQueries({ queryKey: emergencyContactsQuery.queryKey });
    } catch (error) {
      showRequestError(error);
    }
  };

  const deleteEmergencyContact = async (contactId: string) => {
    try {
      await deleteEmergencyContactMutation.mutateAsync({ id: contactId });

      queryClient.setQueryData<ApiEmergencyContact[]>(
        emergencyContactsQuery.queryKey,
        (current) => current?.filter((contact) => contact.id !== contactId) ?? [],
      );

      setDialog({ kind: 'emergency-contacts' });
      await queryClient.invalidateQueries({ queryKey: emergencyContactsQuery.queryKey });
    } catch (error) {
      showRequestError(error);
    }
  };

  const initials =
    session?.name
      ?.trim()
      .split(/\s+/)
      .map((part) => part[0])
      .slice(0, 2)
      .join('')
      .toUpperCase() || 'SA';

  return (
    <AppScreen backgroundColor={sedad.white}>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <ScreenHeader
          title="Settings"
          subtitle="Family pool · Account and preferences"
          initials={initials}
          onAvatarPress={openNameEditor}
        />

        <View style={styles.group}>
          <GroupTitle>Account</GroupTitle>
          <SettingRow
            label={session?.name ?? 'Account'}
            icon="user"
            detail="Edit"
            onPress={openNameEditor}
          />
          <SettingRow
            label="Sign out"
            icon="log-out"
            onPress={() => {
              void session?.signOut();
            }}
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
            onPress={() => toggleNotificationPreference('waterConditionAlerts')}
          />
        </View>

        <View style={styles.group}>
          <GroupTitle>Members</GroupTitle>
          {memberNotice}
          {members.map((member) => (
            <MemberRow
              key={member.id}
              member={member}
              onEdit={() =>
                setDialog({
                  kind: 'edit-member',
                  member: {
                    id: member.id,
                    name: member.name,
                    email: member.email,
                    role: member.role,
                  },
                })
              }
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
        </View>

        <View style={styles.group}>
          <GroupTitle>Emergency</GroupTitle>
          <SettingRow
            label="Emergency contacts"
            icon="phone"
            detail={emergencyContactsQuery.isLoading ? 'Loading…' : `${emergencyContacts.length} ${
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
            onPress={() => {
              setDialog({ kind: 'connected-devices' });
              void refreshPoolDevices();
            }}
          />
          <SettingRow
            label="Two-step verification (demo)"
            icon="lock"
            switchValue={twoStep}
            onSwitchChange={toggleTwoStep}
            onPress={toggleTwoStep}
          />
          <Text style={styles.note}>
            Demo preference only. Account MFA is not configured or enforced.
          </Text>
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
        statusNotice={memberDialog ? memberNotice : contactDialog ? contactNotice : deviceDialog ? deviceNotice : null}
        saving={memberDialog ? membersSaving : contactDialog ? contactsSaving : deviceDialog && poolDevicesSaving}
        showEmptyState={contactDialog
          ? emergencyContactsQuery.isSuccess
          : !poolDevicesLoading && !poolDevicesError}
        emergencyContacts={emergencyContacts}
        poolDevices={poolDevices}
        safetyNetDeviceStatus={safetyNetDeviceStatus}
        onRaiseNet={raiseSafetyNet}
        onLowerNet={lowerSafetyNet}
        onClose={() => setDialog(null)}
        onCopyInvite={(code) => void copyInviteCode(code)}
        onAddMember={addMember}
        onUpdateMember={updateMember}
        onConfirmRemoval={removeMember}
        onOpenContactForm={openContactForm}
        onSaveContact={saveEmergencyContact}
        onCancelContactAction={() => setDialog({ kind: 'emergency-contacts' })}
        onRequestDeleteContact={(contact) =>
          setDialog({ kind: 'delete-contact', contact })
        }
        onConfirmDeleteContact={deleteEmergencyContact}
      />

      <Modal
        visible={nameModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!nameSaving) setNameModalVisible(false);
        }}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Edit account name</Text>
            <Text style={styles.modalDescription}>
              Enter the name you want displayed on your SEDAD account.
            </Text>

            <TextInput
              accessibilityLabel="Account name"
              autoCapitalize="words"
              autoCorrect={false}
              editable={!nameSaving}
              maxLength={100}
              onChangeText={setNameDraft}
              onSubmitEditing={() => void saveAccountName()}
              placeholder="Enter your name"
              placeholderTextColor={sedad.muted}
              returnKeyType="done"
              style={styles.nameInput}
              testID="account-name-input"
              value={nameDraft}
            />

            <View style={styles.modalActions}>
              <Pressable
                accessibilityRole="button"
                disabled={nameSaving}
                onPress={() => setNameModalVisible(false)}
                style={({ pressed }) => [
                  styles.modalButton,
                  styles.cancelButton,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.cancelButtonText}>Cancel</Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                disabled={nameSaving}
                onPress={() => void saveAccountName()}
                testID="save-account-name"
                style={({ pressed }) => [
                  styles.modalButton,
                  styles.saveButton,
                  (pressed || nameSaving) && styles.pressed,
                ]}
              >
                {nameSaving ? (
                  <ActivityIndicator size="small" color={sedad.white} />
                ) : (
                  <Text style={styles.saveButtonText}>Save</Text>
                )}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </AppScreen>
  );
}

function MemberRow({
  member,
  onEdit,
  onRemove,
}: {
  member: HouseholdMember;
  onEdit: () => void;
  onRemove: () => void;
}) {
  return (
    <View style={styles.member}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Edit ${member.name}`}
        accessibilityHint="Opens the family member form"
        onPress={onEdit}
        style={styles.memberInfo}
        testID={`member-edit-${member.id}`}
      >
        <Text numberOfLines={1} style={styles.memberName}>
          {member.name} <Text style={styles.memberType}>· {member.role}</Text>
        </Text>
        <Text numberOfLines={1} style={styles.memberEmail}>
          {member.email}
        </Text>
      </Pressable>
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
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing[5],
  },
  modalCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: sedad.white,
    borderRadius: 16,
    padding: spacing[5],
    gap: spacing[3],
  },
  modalTitle: {
    color: sedad.ink,
    fontSize: 18,
    fontWeight: '700',
  },
  modalDescription: {
    color: sedad.muted,
    fontSize: 12,
    lineHeight: 19,
  },
  nameInput: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: sedad.line,
    borderRadius: 9,
    paddingHorizontal: spacing[3],
    color: sedad.ink,
    fontSize: 14,
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing[2],
    marginTop: spacing[2],
  },
  modalButton: {
    minWidth: 90,
    minHeight: 42,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 9,
    paddingHorizontal: spacing[3],
  },
  cancelButton: {
    backgroundColor: sedad.line,
  },
  cancelButtonText: {
    color: sedad.ink,
    fontSize: 12,
    fontWeight: '600',
  },
  saveButton: {
    backgroundColor: sedad.blue,
  },
  saveButtonText: {
    color: sedad.white,
    fontSize: 12,
    fontWeight: '600',
  },
});
