import { supabase } from './supabase';

export interface UsernameAuthResult {
  user: { id: string; email?: string };
  session: { access_token: string; refresh_token: string };
}

async function usernameAuth(
  action: 'register' | 'login',
  username: string,
  password: string,
  displayName?: string
): Promise<UsernameAuthResult> {
  const { data, error } = await supabase.functions.invoke('username-auth', {
    body: { action, username, password, displayName },
  });

  if (error) {
    const detail = (data as any)?.error;
    throw new Error(detail || error.message || 'Autentikasi gagal.');
  }
  if (!data?.session?.access_token || !data?.session?.refresh_token || !data?.user?.id) {
    throw new Error(data?.error || 'Server tidak mengembalikan sesi login yang valid.');
  }

  const { error: sessionError } = await supabase.auth.setSession({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  });
  if (sessionError) throw sessionError;

  return data as UsernameAuthResult;
}

export function registerWithUsername(username: string, password: string, displayName: string) {
  return usernameAuth('register', username, password, displayName);
}

export function loginWithUsername(username: string, password: string) {
  return usernameAuth('login', username, password);
}
