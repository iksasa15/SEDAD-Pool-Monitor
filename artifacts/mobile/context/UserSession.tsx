import { createContext, useContext } from 'react';

export type UserSession = {
  userId: string;
  name: string;
  role: string;
  signOut: () => Promise<void>;
};
export const UserSessionContext = createContext<UserSession | null>(null);
export function useUserSession() {
  return useContext(UserSessionContext);
}
