import { useState, type ReactNode } from 'react';
import { Feather } from '@expo/vector-icons';
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { radius, sedad, spacing } from '@/constants/colors';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';
import type { PoolDevice } from '@workspace/api-client-react';
import { DeviceConnectionSettings } from '@/components/DeviceConnectionSettings';

export type MemberRole = 'Family Member' | 'Caregiver' | 'Guest';

export type MemberFormValues = {
  name: string;
  email: string;
  role: MemberRole;
};

export type EmergencyContact = {
  id: string;
  name: string;
  phone: string;
  relation: string;
};

export type EmergencyContactDraft = Pick<EmergencyContact, 'name' | 'phone'>;

export type SettingsDialog =
  | { kind: 'invite'; code: string }
  | { kind: 'add-member' }
  | { kind: 'edit-member'; member: MemberFormValues & { id: string } }
  | { kind: 'remove-member'; memberId: string; memberName: string }
  | { kind: 'emergency-contacts' }
  | { kind: 'contact-form'; contact: EmergencyContact | null }
  | { kind: 'delete-contact'; contact: EmergencyContact }
  | { kind: 'viewing-history' }
  | { kind: 'connected-devices' };

type SettingsActionModalProps = {
  dialog: SettingsDialog | null;
  copyFeedback: 'idle' | 'copied' | 'failed';
  statusNotice?: ReactNode;
  saving?: boolean;
  showEmptyState?: boolean;
  emergencyContacts: EmergencyContact[];
  poolDevices: PoolDevice[];
  safetyNetDeviceStatus: 'Online' | 'Offline' | 'Raised' | 'Lowered';
  onRaiseNet: () => void;
  onLowerNet: () => void;
  onClose: () => void;
  onCopyInvite: (code: string) => void;
  onAddMember: (member: MemberFormValues) => void;
  onUpdateMember: (memberId: string, member: MemberFormValues) => void;
  onConfirmRemoval: (memberId: string) => void;
  onOpenContactForm: (contact?: EmergencyContact) => void;
  onSaveContact: (contact: EmergencyContactDraft, contactId?: string) => void;
  onCancelContactAction: () => void;
  onRequestDeleteContact: (contact: EmergencyContact) => void;
  onConfirmDeleteContact: (contactId: string) => void;
};

const memberRoles: MemberRole[] = ['Family Member', 'Caregiver', 'Guest'];

const cameraSessions = [
  { name: 'Sara Al Salem', time: 'Today · 11:16 AM', duration: '2 min 14 sec' },
  { name: 'Omar Al Salem', time: 'Today · 9:41 AM', duration: '48 sec' },
  { name: 'Sara Al Salem', time: 'Yesterday · 4:18 PM', duration: '1 min 2 sec' },
];

function getTitle(dialog: SettingsDialog): string {
  switch (dialog.kind) {
    case 'invite':
      return 'Invite family member';
    case 'add-member':
      return 'Add family member';
    case 'edit-member':
      return 'Edit family member';
    case 'remove-member':
      return 'Remove family member?';
    case 'emergency-contacts':
      return 'Emergency contacts';
    case 'contact-form':
      return dialog.contact ? 'Edit emergency contact' : 'Add emergency contact';
    case 'delete-contact':
      return 'Delete emergency contact?';
    case 'viewing-history':
      return 'Viewing history';
    case 'connected-devices':
      return 'Connected devices';
  }
}

export function SettingsActionModal({
  dialog,
  copyFeedback,
  statusNotice,
  saving = false,
  showEmptyState = true,
  emergencyContacts,
  poolDevices,
  safetyNetDeviceStatus,
  onRaiseNet,
  onLowerNet,
  onClose,
  onCopyInvite,
  onAddMember,
  onUpdateMember,
  onConfirmRemoval,
  onOpenContactForm,
  onSaveContact,
  onCancelContactAction,
  onRequestDeleteContact,
  onConfirmDeleteContact,
}: SettingsActionModalProps) {
  if (!dialog) return null;

  const title = getTitle(dialog);
  const cameraDevice = poolDevices.find((device) => device.type === 'Camera');
  const controllerDevice = poolDevices.find(
    (device) => device.type === 'Raspberry Pi',
  );
  const safetyNetDevice = poolDevices.find(
    (device) => device.type === 'Safety Net',
  );
  const cameraStatus = cameraDevice?.status === 'Online' ? 'Online' : 'Offline';
  const controllerStatus =
    controllerDevice?.status === 'Online' ? 'Online' : 'Not connected';

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close dialog"
          onPress={onClose}
          style={styles.backdrop}
        />
        <View
          accessibilityViewIsModal
          style={styles.card}
          testID="settings-action-modal"
        >
          <View style={styles.header}>
            <Text style={styles.title}>{title}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Close ${title}`}
              onPress={onClose}
              testID="settings-modal-close"
              style={({ pressed }) => [
                styles.closeButton,
                pressed && styles.pressed,
              ]}
            >
              <Feather name="x" size={19} color={sedad.muted} />
            </Pressable>
          </View>

          <KeyboardAwareScrollViewCompat
            bottomOffset={24}
            contentContainerStyle={styles.body}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            style={styles.modalScroll}
          >
            {statusNotice}
            {dialog.kind === 'invite' ? (
              <View style={styles.section}>
                <Text style={styles.description}>
                  Share this six-digit code with a family member.
                </Text>
                <View style={styles.codeBox}>
                  <Text
                    accessibilityLabel={`Invitation code ${dialog.code}`}
                    selectable
                    style={styles.code}
                  >
                    {dialog.code}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Copy invitation code"
                  accessibilityHint="Copies the six-digit code to the clipboard"
                  onPress={() => onCopyInvite(dialog.code)}
                  testID="settings-invite-copy"
                  style={({ pressed }) => [
                    styles.primaryButton,
                    pressed && styles.pressed,
                  ]}
                >
                  <Feather
                    name={copyFeedback === 'copied' ? 'check' : 'copy'}
                    size={15}
                    color={sedad.white}
                  />
                  <Text style={styles.primaryButtonText}>
                    {copyFeedback === 'copied' ? 'Copied' : 'Copy'}
                  </Text>
                </Pressable>
                {copyFeedback !== 'idle' ? (
                  <Text
                    accessibilityLiveRegion="polite"
                    style={[
                      styles.feedback,
                      copyFeedback === 'failed' && styles.errorFeedback,
                    ]}
                  >
                    {copyFeedback === 'copied'
                      ? 'Invitation code copied.'
                      : 'Could not copy the code. Select it to copy manually.'}
                  </Text>
                ) : null}
              </View>
            ) : null}

            {dialog.kind === 'remove-member' ? (
              <View style={styles.section}>
                <Text style={styles.description}>
                  {dialog.memberName} will be removed from your family pool.
                </Text>
                <View style={styles.actions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Cancel member removal"
                    onPress={onClose}
                    style={({ pressed }) => [
                      styles.secondaryButton,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.secondaryButtonText}>Cancel</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Confirm removal of ${dialog.memberName}`}
                    disabled={saving}
                    accessibilityState={{ disabled: saving }}
                    onPress={() => onConfirmRemoval(dialog.memberId)}
                    testID="confirm-remove-member"
                    style={({ pressed }) => [
                      styles.dangerButton,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.dangerButtonText}>Remove</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {dialog.kind === 'add-member' || dialog.kind === 'edit-member' ? (
              <AddMemberForm
                saving={saving}
                member={
                  dialog.kind === 'edit-member' ? dialog.member : undefined
                }
                isEditing={dialog.kind === 'edit-member'}
                onSave={
                  dialog.kind === 'edit-member'
                    ? (member) => onUpdateMember(dialog.member.id, member)
                    : onAddMember
                }
              />
            ) : null}

            {dialog.kind === 'emergency-contacts' ? (
              <View style={styles.contactList}>
                {showEmptyState && emergencyContacts.length === 0 ? (
                  <Text style={styles.description}>
                    No emergency contacts yet.
                  </Text>
                ) : null}
                {emergencyContacts.map((contact) => (
                  <View
                    key={contact.id}
                    style={styles.contactCard}
                    testID={`emergency-contact-${contact.id}`}
                  >
                    <View
                      accessible
                      accessibilityLabel={`${contact.name}, ${contact.phone}, ${contact.relation}`}
                      style={styles.contactInfo}
                    >
                      <View style={styles.infoIcon}>
                        <Feather name="phone" size={16} color={sedad.blue} />
                      </View>
                      <View style={styles.infoCopy}>
                        <Text style={styles.infoTitle}>{contact.name}</Text>
                        <Text style={styles.infoDetail}>{contact.phone}</Text>
                        <Text style={styles.infoMeta}>{contact.relation}</Text>
                      </View>
                    </View>
                    <View style={styles.contactActions}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Edit ${contact.name}`}
                        onPress={() => onOpenContactForm(contact)}
                        style={({ pressed }) => [
                          styles.contactAction,
                          pressed && styles.pressed,
                        ]}
                        testID={`edit-contact-${contact.id}`}
                      >
                        <Text style={styles.contactActionText}>Edit</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Delete ${contact.name}`}
                        onPress={() => onRequestDeleteContact(contact)}
                        style={({ pressed }) => [
                          styles.contactAction,
                          pressed && styles.pressed,
                        ]}
                        testID={`delete-contact-${contact.id}`}
                      >
                        <Text
                          style={[
                            styles.contactActionText,
                            styles.contactDeleteText,
                          ]}
                        >
                          Delete
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                ))}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Add emergency contact"
                  onPress={() => onOpenContactForm()}
                  style={({ pressed }) => [
                    styles.primaryButton,
                    pressed && styles.pressed,
                  ]}
                  testID="add-emergency-contact"
                >
                  <Feather name="plus" size={16} color={sedad.white} />
                  <Text style={styles.primaryButtonText}>Add contact</Text>
                </Pressable>
              </View>
            ) : null}

            {dialog.kind === 'contact-form' ? (
              <EmergencyContactForm
                saving={saving}
                contact={dialog.contact}
                onCancel={onCancelContactAction}
                onSave={(contact) =>
                  onSaveContact(contact, dialog.contact?.id)
                }
              />
            ) : null}

            {dialog.kind === 'delete-contact' ? (
              <View style={styles.section}>
                <Text style={styles.description}>
                  Delete {dialog.contact.name} ({dialog.contact.phone}) from
                  emergency contacts?
                </Text>
                <View style={styles.actions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Cancel contact deletion"
                    onPress={onCancelContactAction}
                    style={({ pressed }) => [
                      styles.secondaryButton,
                      pressed && styles.pressed,
                    ]}
                    testID="cancel-delete-contact"
                  >
                    <Text style={styles.secondaryButtonText}>Cancel</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Confirm deletion of ${dialog.contact.name}`}
                    disabled={saving}
                    accessibilityState={{ disabled: saving }}
                    onPress={() => onConfirmDeleteContact(dialog.contact.id)}
                    style={({ pressed }) => [
                      styles.dangerButton,
                      pressed && styles.pressed,
                    ]}
                    testID="confirm-delete-contact"
                  >
                    <Text style={styles.dangerButtonText}>Delete</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {dialog.kind === 'viewing-history' ? (
              <View style={styles.list}>
                {cameraSessions.map((session) => (
                  <View
                    key={`${session.name}-${session.time}`}
                    accessible
                    accessibilityLabel={`${session.name}, viewed ${session.time}, ${session.duration}`}
                    style={styles.infoRow}
                  >
                    <View style={styles.infoIcon}>
                      <Feather name="video" size={16} color={sedad.blue} />
                    </View>
                    <View style={styles.infoCopy}>
                      <Text style={styles.infoTitle}>{session.name}</Text>
                      <Text style={styles.infoDetail}>{session.time}</Text>
                      <Text style={styles.infoMeta}>
                        Camera view · {session.duration}
                      </Text>
                    </View>
                  </View>
                ))}
                <Text style={styles.note}>No photos or video are stored.</Text>
              </View>
            ) : null}

            {dialog.kind === 'connected-devices' ? (
              <View style={styles.list}>
                {showEmptyState && poolDevices.length === 0 ? (
                  <Text style={styles.description}>
                    No connected devices are available.
                  </Text>
                ) : null}
                {cameraDevice ? (
                  <>
                <View
                  accessible
                  accessibilityLabel={`Garden camera, ${cameraStatus}`}
                  style={styles.deviceRow}
                >
                  <View style={styles.deviceLeft}>
                    <Feather name="camera" size={17} color={sedad.blue} />
                    <View style={styles.infoCopy}>
                      <Text style={styles.infoTitle}>Garden camera</Text>
                      <Text style={styles.infoMeta}>Mock preview device</Text>
                    </View>
                  </View>
                  <View
                    style={[
                      styles.statusPill,
                      cameraStatus === 'Online'
                        ? styles.onlinePill
                        : styles.offlinePill,
                    ]}
                  >
                    <Text
                      style={[
                        styles.statusText,
                        cameraStatus === 'Online'
                          ? styles.onlineText
                          : styles.offlineText,
                      ]}
                    >
                      {cameraStatus}
                    </Text>
                  </View>
                </View>
                  </>
                ) : null}
                {controllerDevice ? (
                  <>
                <View
                  accessible
                  accessibilityLabel={`Raspberry Pi, ${controllerStatus}`}
                  style={styles.deviceRow}
                >
                  <View style={styles.deviceLeft}>
                    <Feather name="server" size={17} color={sedad.blue} />
                    <View style={styles.infoCopy}>
                      <Text style={styles.infoTitle}>Raspberry Pi</Text>
                      <Text style={styles.infoMeta}>No hardware connected</Text>
                    </View>
                  </View>
                  <View
                    style={[
                      styles.statusPill,
                      controllerStatus === 'Online'
                        ? styles.onlinePill
                        : styles.offlinePill,
                    ]}
                  >
                    <Text
                      style={[
                        styles.statusText,
                        controllerStatus === 'Online'
                          ? styles.onlineText
                          : styles.offlineText,
                      ]}
                    >
                      {controllerStatus}
                    </Text>
                  </View>
                </View>
                  </>
                ) : null}
                {safetyNetDevice ? (
                  <>
                <View
                  accessible
                  accessibilityLabel={`Safety Net, ${safetyNetDevice?.status ?? safetyNetDeviceStatus}`}
                  style={styles.deviceRow}
                  testID="connected-device-safety-net"
                >
                  <View style={styles.deviceLeft}>
                    <Feather name="shield" size={17} color={sedad.blue} />
                    <View style={styles.infoCopy}>
                      <Text style={styles.infoTitle}>Safety Net</Text>
                      <Text style={styles.infoMeta}>Mock pool safety device</Text>
                    </View>
                  </View>
                  <View
                    style={[
                      styles.statusPill,
                      safetyNetDevice?.status === 'Offline'
                        ? styles.offlinePill
                        : safetyNetDeviceStatus === 'Online'
                          ? styles.onlinePill
                          : styles.warningPill,
                    ]}
                  >
                    <Text
                      style={[
                        styles.statusText,
                        safetyNetDevice?.status === 'Offline'
                          ? styles.offlineText
                          : safetyNetDeviceStatus === 'Online'
                            ? styles.onlineText
                            : styles.warningText,
                      ]}
                    >
                      {safetyNetDeviceStatus}
                    </Text>
                  </View>
                </View>
                <View style={styles.netActions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Raise Net"
                    disabled={saving}
                    accessibilityHint="Sets Safety Net status to Raised"
                    accessibilityState={{
                      disabled: saving,
                      selected: safetyNetDeviceStatus === 'Raised',
                    }}
                    onPress={onRaiseNet}
                    testID="raise-safety-net"
                    style={({ pressed }) => [
                      styles.netAction,
                      safetyNetDeviceStatus === 'Raised' &&
                        styles.netActionSelected,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Feather name="arrow-up" size={14} color={sedad.blue} />
                    <Text
                      style={[
                        styles.netActionText,
                        safetyNetDeviceStatus === 'Raised' &&
                          styles.netActionTextSelected,
                      ]}
                    >
                      Raise Net
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Lower Net"
                    disabled={saving}
                    accessibilityHint="Sets Safety Net status to Lowered"
                    accessibilityState={{
                      disabled: saving,
                      selected: safetyNetDeviceStatus === 'Lowered',
                    }}
                    onPress={onLowerNet}
                    testID="lower-safety-net"
                    style={({ pressed }) => [
                      styles.netAction,
                      safetyNetDeviceStatus === 'Lowered' &&
                        styles.netActionSelected,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Feather name="arrow-down" size={14} color={sedad.blue} />
                    <Text
                      style={[
                        styles.netActionText,
                        safetyNetDeviceStatus === 'Lowered' &&
                          styles.netActionTextSelected,
                      ]}
                    >
                      Lower Net
                    </Text>
                  </Pressable>
                </View>
                  </>
                ) : null}
                <DeviceConnectionSettings devices={poolDevices} />
              </View>
            ) : null}
          </KeyboardAwareScrollViewCompat>
        </View>
      </View>
    </Modal>
  );
}

function AddMemberForm({
  member,
  isEditing,
  saving,
  onSave,
}: {
  member?: MemberFormValues;
  isEditing: boolean;
  saving: boolean;
  onSave: (member: MemberFormValues) => void;
}) {
  const [name, setName] = useState(member?.name ?? '');
  const [email, setEmail] = useState(member?.email ?? '');
  const [role, setRole] = useState<MemberRole | null>(member?.role ?? null);
  const trimmedEmail = email.trim();
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail);
  const canSave = !saving && name.trim().length > 0 && validEmail && role !== null;

  const saveMember = () => {
    if (!canSave || !role) return;
    onSave({
      name: name.trim(),
      email: trimmedEmail.toLowerCase(),
      role,
    });
  };

  return (
    <View style={styles.section}>
      <Text style={styles.description}>
        {isEditing
          ? 'Update this family member.'
          : 'Add a member to your family pool.'}
      </Text>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>Member name</Text>
        <TextInput
          accessibilityLabel="Member name"
          autoCapitalize="words"
          autoCorrect={false}
          onChangeText={setName}
          placeholder="Enter member name"
          placeholderTextColor={sedad.muted}
          returnKeyType="next"
          style={styles.input}
          testID="member-name-input"
          value={name}
        />
      </View>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>Email</Text>
        <TextInput
          accessibilityLabel="Member email"
          autoCapitalize="none"
          autoComplete="email"
          autoCorrect={false}
          keyboardType="email-address"
          onChangeText={setEmail}
          placeholder="name@example.com"
          placeholderTextColor={sedad.muted}
          returnKeyType="done"
          style={styles.input}
          testID="member-email-input"
          value={email}
        />
        {trimmedEmail.length > 0 && !validEmail ? (
          <Text style={styles.fieldError}>Enter a valid email address.</Text>
        ) : null}
      </View>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>Role</Text>
        <View style={styles.roleOptions}>
          {memberRoles.map((item) => {
            const selected = role === item;
            return (
              <Pressable
                key={item}
                accessibilityRole="radio"
                accessibilityLabel={item}
                accessibilityState={{ checked: selected }}
                onPress={() => setRole(item)}
                style={({ pressed }) => [
                  styles.roleOption,
                  selected && styles.roleOptionSelected,
                  pressed && styles.pressed,
                ]}
                testID={`member-role-${item.toLowerCase().replace(/\s+/g, '-')}`}
              >
                <Text
                  style={[
                    styles.roleOptionText,
                    selected && styles.roleOptionTextSelected,
                  ]}
                >
                  {item}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={isEditing ? 'Save member changes' : 'Save new member'}
        accessibilityState={{ disabled: !canSave }}
        disabled={!canSave}
        onPress={saveMember}
        style={({ pressed }) => [
          styles.primaryButton,
          !canSave && styles.disabledButton,
          pressed && styles.pressed,
        ]}
        testID={isEditing ? 'save-member-changes' : 'save-member'}
      >
        <Text style={styles.primaryButtonText}>
          {isEditing ? 'Save changes' : 'Save'}
        </Text>
      </Pressable>
    </View>
  );
}

function EmergencyContactForm({
  contact,
  saving,
  onSave,
  onCancel,
}: {
  contact: EmergencyContact | null;
  saving: boolean;
  onSave: (contact: EmergencyContactDraft) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(contact?.name ?? '');
  const [phone, setPhone] = useState(contact?.phone ?? '');
  const trimmedName = name.trim();
  const trimmedPhone = phone.trim();
  const phoneDigits = trimmedPhone.replace(/\D/g, '').length;
  const validPhone = phoneDigits >= 7 && phoneDigits <= 15;
  const canSave = !saving && trimmedName.length > 0 && validPhone;

  const saveContact = () => {
    if (!canSave) return;
    onSave({ name: trimmedName, phone: trimmedPhone });
  };

  return (
    <View style={styles.section}>
      <Text style={styles.description}>
        {contact
          ? 'Update this emergency contact.'
          : 'Add a name and phone number for this contact.'}
      </Text>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>Contact name</Text>
        <TextInput
          accessibilityLabel="Contact name"
          autoCapitalize="words"
          autoCorrect={false}
          onChangeText={setName}
          placeholder="Enter contact name"
          placeholderTextColor={sedad.muted}
          returnKeyType="next"
          style={styles.input}
          testID="emergency-contact-name-input"
          value={name}
        />
      </View>

      <View style={styles.field}>
        <Text style={styles.fieldLabel}>Phone number</Text>
        <TextInput
          accessibilityLabel="Contact phone number"
          autoComplete="tel"
          autoCorrect={false}
          keyboardType="phone-pad"
          maxLength={24}
          onChangeText={setPhone}
          placeholder="+966 5X XXX XXXX"
          placeholderTextColor={sedad.muted}
          returnKeyType="done"
          style={styles.input}
          testID="emergency-contact-phone-input"
          value={phone}
        />
        {trimmedPhone.length > 0 && !validPhone ? (
          <Text style={styles.fieldError}>
            Enter a phone number with 7–15 digits.
          </Text>
        ) : null}
      </View>

      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cancel contact changes"
          onPress={onCancel}
          style={({ pressed }) => [
            styles.secondaryButton,
            pressed && styles.pressed,
          ]}
          testID="cancel-emergency-contact"
        >
          <Text style={styles.secondaryButtonText}>Cancel</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={contact ? 'Save contact changes' : 'Save contact'}
          accessibilityState={{ disabled: !canSave }}
          disabled={!canSave}
          onPress={saveContact}
          style={({ pressed }) => [
            styles.primaryButton,
            styles.formSaveButton,
            !canSave && styles.disabledButton,
            pressed && styles.pressed,
          ]}
          testID="save-emergency-contact"
        >
          <Text style={styles.primaryButtonText}>Save</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing[5],
    backgroundColor: 'rgba(21, 47, 70, 0.42)',
  },
  backdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  card: {
    width: '100%',
    maxWidth: 380,
    maxHeight: '82%',
    overflow: 'hidden',
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: sedad.line,
    backgroundColor: sedad.white,
    padding: spacing[5],
  },
  header: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing[2],
    marginBottom: spacing[3],
  },
  title: {
    flex: 1,
    color: sedad.ink,
    fontSize: 18,
    fontWeight: '600',
  },
  closeButton: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    gap: spacing[3],
  },
  modalScroll: {
    flexGrow: 0,
  },
  section: {
    gap: spacing[3],
  },
  description: {
    color: sedad.muted,
    fontSize: 12,
    lineHeight: 18,
  },
  field: {
    gap: spacing[1],
  },
  fieldLabel: {
    color: sedad.muted,
    fontSize: 10,
    fontWeight: '500',
  },
  input: {
    minHeight: 46,
    borderWidth: 1,
    borderColor: sedad.line,
    borderRadius: radius.control,
    backgroundColor: sedad.white,
    color: sedad.ink,
    paddingHorizontal: spacing[3],
    fontSize: 12,
  },
  fieldError: {
    color: sedad.danger,
    fontSize: 10,
  },
  roleOptions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing[2],
  },
  roleOption: {
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: sedad.line,
    borderRadius: radius.control,
    paddingHorizontal: spacing[3],
  },
  roleOptionSelected: {
    borderColor: sedad.blue,
    backgroundColor: sedad.wash,
  },
  roleOptionText: {
    color: sedad.muted,
    fontSize: 10,
  },
  roleOptionTextSelected: {
    color: sedad.blue,
    fontWeight: '600',
  },
  disabledButton: {
    opacity: 0.45,
  },
  codeBox: {
    minHeight: 72,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.control,
    borderWidth: 1,
    borderColor: sedad.line,
    backgroundColor: sedad.paper,
  },
  code: {
    color: sedad.ink,
    fontSize: 25,
    fontWeight: '600',
    letterSpacing: 5,
  },
  primaryButton: {
    minHeight: 46,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[2],
    borderRadius: radius.control,
    backgroundColor: sedad.blue,
    paddingHorizontal: spacing[4],
  },
  primaryButtonText: {
    color: sedad.white,
    fontSize: 12,
    fontWeight: '600',
  },
  feedback: {
    color: sedad.safe,
    fontSize: 11,
    textAlign: 'center',
  },
  errorFeedback: {
    color: sedad.danger,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing[2],
    marginTop: spacing[1],
  },
  secondaryButton: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.control,
    borderWidth: 1,
    borderColor: sedad.line,
    paddingHorizontal: spacing[4],
  },
  secondaryButtonText: {
    color: sedad.ink,
    fontSize: 12,
    fontWeight: '500',
  },
  dangerButton: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.control,
    backgroundColor: sedad.danger,
    paddingHorizontal: spacing[4],
  },
  dangerButtonText: {
    color: sedad.white,
    fontSize: 12,
    fontWeight: '600',
  },
  list: {
    gap: spacing[1],
  },
  contactList: {
    gap: spacing[2],
  },
  contactCard: {
    gap: spacing[1],
    borderBottomWidth: 1,
    borderBottomColor: sedad.line,
    paddingBottom: spacing[2],
  },
  contactInfo: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
  },
  contactActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing[1],
  },
  contactAction: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: spacing[2],
  },
  contactActionText: {
    color: sedad.blue,
    fontSize: 10,
    fontWeight: '500',
  },
  contactDeleteText: {
    color: sedad.danger,
  },
  formSaveButton: {
    minWidth: 96,
  },
  infoRow: {
    minHeight: 70,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: sedad.line,
    paddingVertical: spacing[2],
  },
  infoIcon: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 18,
    backgroundColor: sedad.wash,
  },
  infoCopy: {
    flex: 1,
    gap: 2,
  },
  infoTitle: {
    color: sedad.ink,
    fontSize: 12,
    fontWeight: '600',
  },
  infoDetail: {
    color: sedad.ink,
    fontSize: 11,
  },
  infoMeta: {
    color: sedad.muted,
    fontSize: 10,
  },
  note: {
    color: sedad.muted,
    fontSize: 10,
    marginTop: spacing[2],
  },
  deviceRow: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: sedad.line,
    paddingVertical: spacing[2],
  },
  deviceLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
  },
  statusPill: {
    maxWidth: 100,
    borderRadius: 14,
    paddingHorizontal: spacing[2],
    paddingVertical: spacing[1],
  },
  onlinePill: {
    backgroundColor: sedad.safeBg,
  },
  offlinePill: {
    backgroundColor: sedad.dangerBg,
  },
  warningPill: {
    backgroundColor: sedad.warningBg,
  },
  netActions: {
    flexDirection: 'row',
    gap: spacing[2],
    paddingTop: spacing[2],
    paddingBottom: spacing[1],
  },
  netAction: {
    flex: 1,
    minHeight: 40,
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
  netActionSelected: {
    borderColor: sedad.blue,
    backgroundColor: sedad.wash,
  },
  netActionText: {
    color: sedad.muted,
    fontSize: 11,
    fontWeight: '500',
  },
  netActionTextSelected: {
    color: sedad.blue,
    fontWeight: '600',
  },
  statusText: {
    fontSize: 9,
    fontWeight: '600',
    textAlign: 'center',
  },
  onlineText: {
    color: sedad.safe,
  },
  offlineText: {
    color: sedad.danger,
  },
  warningText: {
    color: sedad.warning,
  },
  pressed: {
    opacity: 0.65,
  },
});
