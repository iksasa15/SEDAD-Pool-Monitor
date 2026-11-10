import { Alert, Platform } from 'react-native';
import { act, cleanup, fireEvent, waitFor } from '@testing-library/react-native';
import {
  getGetEmergencyContactsQueryKey,
  getGetFamilyMembersQueryKey,
  getGetPoolDevicesQueryKey,
} from '@workspace/api-client-react';
import { showSaveError } from '@/utils/showSaveError';
import { installTransport, mountSettings, member, contact } from './harness';

describe.each(['ios', 'android'] as const)('%s Settings native save feedback', (platform) => {
  let alert: jest.SpyInstance;
  let mounted: Awaited<ReturnType<typeof mountSettings>> | undefined;
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', platform);
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(async () => {
    await cleanup();
    mounted?.client.clear();
    mounted = undefined;
    jest.restoreAllMocks();
  });

  test('save errors use native Alert with the original message', () => {
    showSaveError('Not saved', 'Please retry the change.');
    expect(alert).toHaveBeenCalledWith('Not saved', 'Please retry the change.');
  });

  test.each(['create', 'edit', 'delete'] as const)(
    'member %s disables its pending control and reports failure without a locally saved change',
    async (action) => {
      const api = installTransport();
      const method = action === 'create' ? 'POST' : action === 'edit' ? 'PATCH' : 'DELETE';
      const path = `/api/family-members${action === 'create' ? '' : `/${member.id}`}`;
      const pending = api.hold(method, path);
      mounted = await mountSettings();
      const view = mounted;
      if (action === 'create') {
        await fireEvent.press(view.getByTestId('setting-add-member'));
        await fireEvent.changeText(view.getByTestId('member-name-input'), 'Unsaved native member');
        await fireEvent.changeText(view.getByTestId('member-email-input'), 'unsaved@example.test');
        await fireEvent.press(view.getByTestId('member-role-family-member'));
      } else if (action === 'edit') {
        await fireEvent.press(view.getByLabelText(`Edit ${member.name}`));
        await fireEvent.changeText(view.getByTestId('member-name-input'), 'Unsaved edited member');
      } else {
        await fireEvent.press(view.getByLabelText(`Remove ${member.name}`));
      }
      const id = action === 'create' ? 'save-member' :
        action === 'edit' ? 'save-member-changes' : 'confirm-remove-member';
      const submission = fireEvent.press(view.getByTestId(id));
      await waitFor(() => {
        expect(api.calls).toContainEqual(expect.objectContaining({ method, path }));
        expect(view.getByTestId(id)).toBeDisabled();
        expect(view.getByTestId(id).props.accessibilityState.disabled).toBe(true);
      });
      if (action !== 'delete') {
        expect(api.calls.find((call) => call.method === method)?.body).toMatchObject({
          name: action === 'create' ? 'Unsaved native member' : 'Unsaved edited member',
          role: 'Family Member',
        });
      }
      await act(async () => { pending.reject(new Error('Native transport failure')); });
      await submission;
      await waitFor(() => expect(alert).toHaveBeenCalledWith(
        'Changes were not saved', expect.stringContaining('Native transport failure'),
      ));
      expect(view.getByTestId('settings-action-modal')).toBeTruthy();
      expect(view.client.getQueryData(getGetFamilyMembersQueryKey())).toEqual([member]);
      await waitFor(() => expect(view.getByTestId(id)).not.toBeDisabled());
      if (action !== 'delete') {
        expect(view.getByTestId('member-name-input').props.value).toContain('Unsaved');
      }
    },
  );

  test.each(['create', 'edit', 'delete'] as const)(
    'contact %s disables its pending control and reports failure without a locally saved change',
    async (action) => {
      const api = installTransport();
      const method = action === 'create' ? 'POST' : action === 'edit' ? 'PATCH' : 'DELETE';
      const path = `/api/emergency-contacts${action === 'create' ? '' : `/${contact.id}`}`;
      const pending = api.hold(method, path);
      mounted = await mountSettings();
      const view = mounted;
      await fireEvent.press(view.getByTestId('setting-emergency-contacts'));
      if (action === 'create') {
        await fireEvent.press(view.getByTestId('add-emergency-contact'));
        await fireEvent.changeText(view.getByTestId('emergency-contact-name-input'), 'Unsaved native contact');
        await fireEvent.changeText(view.getByTestId('emergency-contact-phone-input'), '+966500000088');
      } else if (action === 'edit') {
        await fireEvent.press(view.getByTestId(`edit-contact-${contact.id}`));
        await fireEvent.changeText(view.getByTestId('emergency-contact-name-input'), 'Unsaved edited contact');
      } else {
        await fireEvent.press(view.getByTestId(`delete-contact-${contact.id}`));
      }
      const id = action === 'delete' ? 'confirm-delete-contact' : 'save-emergency-contact';
      const submission = fireEvent.press(view.getByTestId(id));
      await waitFor(() => {
        expect(api.calls).toContainEqual(expect.objectContaining({ method, path }));
        expect(view.getByTestId(id)).toBeDisabled();
        expect(view.getByTestId(id).props.accessibilityState.disabled).toBe(true);
      });
      await act(async () => { pending.reject(new Error('Native transport failure')); });
      await submission;
      await waitFor(() => expect(alert).toHaveBeenCalledWith(
        'Changes were not saved', expect.stringContaining('Native transport failure'),
      ));
      expect(view.client.getQueryData(getGetEmergencyContactsQueryKey())).toEqual([contact]);
      await waitFor(() => expect(view.getByTestId(id)).not.toBeDisabled());
      if (action !== 'delete') {
        expect(view.getByTestId('emergency-contact-name-input').props.value).toContain('Unsaved');
      }
    },
  );

  test.each([
    { initial: 'Lowered', target: 'Raised', button: 'raise-safety-net' },
    { initial: 'Raised', target: 'Lowered', button: 'lower-safety-net' },
  ] as const)('failed $target control restores $initial and re-enables both controls', async ({ initial, target, button }) => {
    const api = installTransport(initial);
    const path = '/api/pool/devices/native-net/safety-net-actions';
    const pending = api.hold('POST', path);
    mounted = await mountSettings();
    const view = mounted;
    const saved = view.client.getQueryData(getGetPoolDevicesQueryKey());
    await fireEvent.press(view.getByTestId('setting-connected-devices'));
    await fireEvent.press(view.getByTestId(button));
    await waitFor(() => {
      expect(api.calls).toContainEqual({ method: 'POST', path, body: { status: target } });
      for (const id of ['raise-safety-net', 'lower-safety-net']) {
        expect(view.getByTestId(id)).toBeDisabled();
        expect(view.getByTestId(id).props.accessibilityState.disabled).toBe(true);
      }
      expect(view.current().safetyNetDeviceStatus).toBe(target);
    });
    await act(async () => { pending.reject(new Error('Device save failed')); });
    await waitFor(() => {
      expect(alert).toHaveBeenCalledWith('Safety Net change was not saved', 'Device save failed');
      expect(view.current().safetyNetDeviceStatus).toBe(initial);
      expect(view.getByTestId('connected-device-safety-net').props.accessibilityLabel).toBe(`Safety Net, ${initial}`);
    });
    expect(view.client.getQueryData(getGetPoolDevicesQueryKey())).toEqual(saved);
    expect(view.getByTestId('raise-safety-net')).not.toBeDisabled();
    expect(view.getByTestId('lower-safety-net')).not.toBeDisabled();
  });

  test('failed automatic device PATCH restores confirmed state without a phantom device save', async () => {
    const api = installTransport();
    const path = '/api/pool/devices/native-net';
    const pending = api.hold('PATCH', path);
    const testAlert = {
      id: 'native-alert', alertType: 'Possible drowning detected', riskScore: 92,
      time: 'Test time', occurredAt: '2026-01-01T00:00:00.000Z',
      status: 'Active', response: null, category: 'Test',
    };
    api.overrides.set('POST /api/alerts/test', () => {
      api.responses.set('GET /api/alerts', [testAlert]);
      return testAlert;
    });
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mounted = await mountSettings();
    const view = mounted;
    const saved = view.client.getQueryData(getGetPoolDevicesQueryKey());
    let triggered!: Promise<void>;
    await act(() => { triggered = view.current().triggerEmergencyAlert(); });
    await waitFor(() => {
      expect(api.calls).toContainEqual({ method: 'PATCH', path, body: { status: 'Raised' } });
      expect(view.current().safetyNetDeviceStatus).toBe('Raised');
      expect(view.current().poolDevicesSaving).toBe(true);
    });
    await act(async () => { pending.reject(new Error('Automatic device save failed')); await triggered; });
    await waitFor(() => expect(view.current().safetyNetDeviceStatus).toBe('Lowered'));
    expect(view.client.getQueryData(getGetPoolDevicesQueryKey())).toEqual(saved);
    expect(warning).toHaveBeenCalledWith(
      'Could not update the Safety Net for the saved alert.', expect.any(Error),
    );
    expect(view.current().poolDevicesSaving).toBe(false);
  });
});
