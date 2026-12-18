import React, { useEffect, useState } from 'react';
import { AtSign, Lock, User as UserIcon, ShieldCheck } from 'lucide-react';
import { sanitizeUsername } from '../lib/chatService';
import {
  ensurePersistentDeviceId,
  verifyAndBindDeviceLock,
  getRememberedDeviceAccounts,
  rememberDeviceAccount,
  type RememberedDeviceAccount,
} from '../lib/deviceProtocol';
import { loginWithUsername, registerWithUsername } from '../lib/supabaseAuth';
import { supabase } from '../lib/supabase';
import { PKLogo } from './PKLogo';
import { PWAInstallButton } from './PWAInstallButton';
import { useToast } from './ToastProvider';

interface AuthViewProps {
  firebaseUser: any;
  needsOnboarding: boolean;
  deviceLockError?: string | null;
  onClearDeviceLockError?: () => void;
  onOnboardingComplete: () => void;
}

export const AuthView: React.FC<AuthViewProps> = ({
  deviceLockError,
  onClearDeviceLockError,
  onOnboardingComplete,
}) => {
  const { showToast } = useToast();
  const [tab, setTab] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [accounts, setAccounts] = useState<RememberedDeviceAccount[]>([]);

  useEffect(() => {
    ensurePersistentDeviceId().catch(() => {});
    setAccounts(getRememberedDeviceAccounts());
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (loading) return;
    const clean = sanitizeUsername(username);
    if (clean.length < 3) {
      showToast('Username minimal 3 karakter (huruf kecil, angka, atau _).', 'error');
      return;
    }
    if (password.length < 6) {
      showToast('Kata sandi minimal 6 karakter.', 'error');
      return;
    }
    setLoading(true);
    onClearDeviceLockError?.();
    try {
      if (tab === 'register') {
        const name = displayName.trim() || clean;
        const result = await registerWithUsername(clean, password, name);
        try {
          await verifyAndBindDeviceLock(result.user.id, clean);
        } catch (error) {
          await supabase.auth.signOut();
          throw error;
        }
        setAccounts(rememberDeviceAccount({ uid: result.user.id, identifier: clean, displayName: name }));
        showToast('Akun DarxChat berhasil dibuat.', 'success');
      } else {
        const result = await loginWithUsername(clean, password);
        try {
          await verifyAndBindDeviceLock(result.user.id, clean);
        } catch (error) {
          await supabase.auth.signOut();
          throw error;
        }
        setAccounts(rememberDeviceAccount({ uid: result.user.id, identifier: clean, displayName: clean }));
        showToast('Berhasil masuk ke DarxChat.', 'success');
      }
      setPassword('');
      onOnboardingComplete();
    } catch (error: any) {
      showToast(error?.message || 'Autentikasi gagal. Periksa username dan kata sandi.', 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="h-dvh w-full overflow-y-auto bg-slate-50 dark:bg-[#0B1014] flex items-center justify-center p-3 sm:p-6">
      <div className="w-full max-w-md rounded-3xl bg-white dark:bg-[#111820] border border-slate-200 dark:border-slate-800 shadow-sm p-5 sm:p-7">
        <div className="flex justify-center mb-5"><PKLogo size={42} /></div>
        <h1 className="text-center text-2xl font-bold text-slate-900 dark:text-white">DarxChat</h1>
        <p className="mt-2 text-center text-sm text-slate-600 dark:text-slate-400">
          Chat, status, serta panggilan suara dan video.
        </p>
        <div className="mt-6 grid grid-cols-2 gap-2 rounded-xl bg-slate-100 dark:bg-slate-900 p-1">
          <button type="button" onClick={() => setTab('login')} className={`rounded-lg py-2 text-sm font-semibold ${tab === 'login' ? 'bg-white dark:bg-slate-800 text-blue-600 shadow-sm' : 'text-slate-500'}`}>Masuk</button>
          <button type="button" onClick={() => setTab('register')} className={`rounded-lg py-2 text-sm font-semibold ${tab === 'register' ? 'bg-white dark:bg-slate-800 text-blue-600 shadow-sm' : 'text-slate-500'}`}>Daftar</button>
        </div>
        {deviceLockError && <p className="mt-4 rounded-xl bg-rose-50 p-3 text-xs text-rose-700">{deviceLockError}</p>}
        <form onSubmit={submit} className="mt-5 space-y-4">
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
            Username
            <span className="relative mt-1.5 block">
              <AtSign className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input required minLength={3} maxLength={24} autoCapitalize="none" autoCorrect="off" value={username} onChange={e => setUsername(sanitizeUsername(e.target.value))} placeholder="username_anda" className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 py-3 pl-10 pr-3 text-sm text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-blue-500" />
            </span>
          </label>
          {tab === 'register' && <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
            Nama tampilan
            <span className="relative mt-1.5 block">
              <UserIcon className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input required maxLength={80} value={displayName} onChange={e => setDisplayName(e.target.value)} placeholder="Nama Anda" className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 py-3 pl-10 pr-3 text-sm text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-blue-500" />
            </span>
          </label>}
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
            Kata sandi
            <span className="relative mt-1.5 block">
              <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input required type="password" minLength={6} maxLength={128} autoComplete={tab === 'register' ? 'new-password' : 'current-password'} value={password} onChange={e => setPassword(e.target.value)} placeholder="Minimal 6 karakter" className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 py-3 pl-10 pr-3 text-sm text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-blue-500" />
            </span>
          </label>
          {accounts.length > 0 && tab === 'login' && <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3">
            <p className="mb-2 text-[11px] font-semibold text-slate-500">USERNAME YANG PERNAH DIPAKAI DI PERANGKAT</p>
            <div className="flex flex-wrap gap-2">{accounts.map(account => <button key={account.uid} type="button" onClick={() => setUsername(account.identifier)} className="rounded-lg border px-3 py-2 text-xs dark:border-slate-700">{account.displayName || account.identifier}</button>)}</div>
            <p className="mt-2 text-[10px] text-slate-500">Hanya username yang diingat. Kata sandi tidak disimpan.</p>
          </div>}
          <button type="submit" disabled={loading} className="w-full rounded-xl bg-blue-600 py-3 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">{loading ? 'Memproses...' : tab === 'login' ? 'Masuk ke DarxChat' : 'Buat Akun DarxChat'}</button>
        </form>
        <div className="mt-4 flex items-center justify-center gap-2 text-[11px] text-slate-500"><ShieldCheck className="h-4 w-4" /> Kata sandi ditangani Supabase Auth, bukan disimpan aplikasi.</div>
        <div className="mt-4"><PWAInstallButton compact /></div>
      </div>
    </div>
  );
};
