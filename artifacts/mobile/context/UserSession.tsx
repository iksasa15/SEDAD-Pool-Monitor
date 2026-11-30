import { createContext, useContext } from 'react';

export type UserSession = {
  userId: string;
  name: string;
  role: string;
  setName: (name: string) => void;
  signOut: () => Promise<void>;
};

export const UserSessionContext = createContext<UserSession | null>(null);

export function useUserSession() {
  return useContext(UserSessionContext);
}