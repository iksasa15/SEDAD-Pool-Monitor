import { useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { router } from 'expo-router';
import type { ComponentProps } from 'react';
import { AppScreen } from '@/components/AppScreen';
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

function SettingRow({
  label,
  icon,
  onPress,
  detail,
  switchValue,
  onSwitchChange,
}: SettingRowProps) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={typeof switchValue === 'boolean' ? undefined : onPress}
      testID={`setting-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
      style={({ pressed }) => [styles.settingRow, pressed && styles.pressed]}
    >
      <View style={styles.rowLeft}>
        <Feather name={icon} size={16} color={sedad.muted} />
        <Text style={styles.rowLabel}>{label}</Text>
      </View>
      {typeof switchValue === 'boolean' ? (
        <Switch
          accessibilityLabel={label}
          accessibilityRole="switch"
          onValueChange={onSwitchChange}
          trackColor={{ false: sedad.line, true: sedad.blue }}
          thumbColor={sedad.white}
          value={switchValue}
        />
      ) : (
        <View style={styles.rowRight}>
          {detail ? <Text style={styles.rowDetail}>{detail}</Text> : null}
          {!detail ? <Feather name="chevron-right" size={17} color={sedad.muted} /> : null}
        </View>
      )}
    </Pressable>
  );
}

function GroupTitle({ children }: { children: string }) {
  return <Text style={styles.groupTitle}>{children}</Text>;
}

export function SettingsScreen() {
  const { notifications, twoStep, toggleNotifications, toggleTwoStep } = useAppData();
  const [members, setMembers] = useState(['Omar', 'Lina']);

  const showInfo = (title: string, message: string) => Alert.alert(title, message);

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
            label="Notifications"
            icon="bell"
            switchValue={notifications}
            onSwitchChange={toggleNotifications}
            onPress={toggleNotifications}
          />
        </View>

        <View style={styles.group}>
          <GroupTitle>Members</GroupTitle>
          {members.map((member) => (
            <MemberRow
              key={member}
              name={member}
              onRemove={() =>
                Alert.alert('Remove family member?', `${member} Al Salem will be removed from this local preview.`, [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: 'Remove',
                    style: 'destructive',
                    onPress: () =>
                      setMembers((current) =>
                        current.filter((name) => name !== member),
                      ),
                  },
                ])
              }
            />
          ))}
          <SettingRow
            label="Create invite code"
            icon="user-plus"
            detail="＋"
            onPress={() => showInfo('Invite code', 'Your family invite code is 482916.')}
          />
        </View>

        <View style={styles.group}>
          <GroupTitle>Emergency</GroupTitle>
          <SettingRow
            label="Emergency contacts"
            icon="phone"
            detail="2 contacts ›"
            onPress={() => showInfo('Emergency contacts', 'Two household emergency contacts are set in this preview.')}
          />
        </View>

        <View style={styles.group}>
          <GroupTitle>Privacy and security</GroupTitle>
          <SettingRow
            label="Viewing history"
            icon="clock"
            onPress={() => router.push('/(tabs)/history')}
          />
          <SettingRow
            label="Connected devices"
            icon="smartphone"
            onPress={() => showInfo('Connected devices', 'No Raspberry Pi or real sensors are connected.')}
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
    </AppScreen>
  );
}

function MemberRow({ name, onRemove }: { name: string; onRemove: () => void }) {
  return (
    <View style={styles.member}>
      <Text style={styles.memberName}>
        {name} Al Salem <Text style={styles.memberType}>· Family Member</Text>
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={onRemove}
        testID={`member-${name.toLowerCase()}`}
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
  rowDetail: {
    color: sedad.muted,
    fontSize: 10,
  },
  member: {
    minHeight: 42,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing[1],
  },
  memberName: {
    flex: 1,
    color: sedad.ink,
    fontSize: 11,
  },
  memberType: {
    color: sedad.muted,
    fontSize: 10,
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
