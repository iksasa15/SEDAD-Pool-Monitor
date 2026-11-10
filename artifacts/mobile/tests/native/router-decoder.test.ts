import { getStateFromPath } from 'expo-router/build/react-navigation/core/getStateFromPath';
import { getPathFromState } from 'expo-router/build/react-navigation/core/getPathFromState';

const options = { screens: { Home: 'home', Alert: 'alert/:id', Login: 'login' } };

describe('real Router URL parsing under the native Jest/Metro-style transformer', () => {
  it('preserves alert IDs, names, and encoded login return state', () => {
    const state = getStateFromPath(
      '/alert/fixture-alert?responder=Sam+Example&state=a%2Bb%2Fc%3D&return=%2Fhome', options);
    expect(state?.routes[0]).toMatchObject({
      name: 'Alert',
      params: { id: 'fixture-alert', responder: 'Sam Example', state: 'a+b/c=', return: '/home' },
    });
    expect(getStateFromPath(getPathFromState(state!, options), options)?.routes[0].params)
      .toEqual(state?.routes[0].params);
  });

  it('handles malformed links without throwing and keeps navigation usable', () => {
    expect(() => getStateFromPath('/home?message=%E0%A4%A&valid=ok', options)).not.toThrow();
    expect(getStateFromPath('/home?message=%E0%A4%A&valid=ok', options)?.routes[0].params)
      .toMatchObject({ valid: 'ok' });
    expect(getStateFromPath('/login', options)?.routes[0].name).toBe('Login');
  });
});
