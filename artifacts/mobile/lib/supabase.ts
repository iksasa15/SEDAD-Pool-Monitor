import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import { Platform } from 'react-native';

const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

/** Supabase Auth for sign-up/sign-in with email confirmation. Null when not configured. */
export const supabase = url && key
  ? createClient(url, key, {
      auth: {
        storage: AsyncStorage,
        autoRefreshToken: true,
        persistSession: true,
        // Confirmation links are opened in the mail app, not handled inside this app.
        detectSessionInUrl: Platform.OS === 'web',
      },
    })
  : null;
