import { deleteDoc, doc, getDoc, runTransaction, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import type { DeviceLock } from '../types/chat';

const DEVICE_ID_KEY = 'pk_chat_device_id';
const DEVICE_LOCK_KEY = 'pk_chat_device_lock';
const SAVED_ACCOUNTS_KEY = 'darxchat_saved_accounts';
const IDB_NAME = 'pk_chat_protocol_db';
const IDB_STORE = 'kv';
const CACHE_NAME = 'pk-chat-device-protocol';
const CACHE_ID_URL = '/__pk_device_id__';
const CACHE_LOCK_URL = '/__pk_device_lock__';

export interface LocalDeviceLock {
  uid: string;
  accountHint: string;
}

export interface RememberedDeviceAccount {
  uid: string;
  identifier: string;
  displayName: string;
  photoURL?: string;
}

/** Store account labels only. Passwords and authentication tokens are never stored here. */
export function getRememberedDeviceAccounts(): RememberedDeviceAccount[] {
  try {
    const raw = localStorage.getItem(SAVED_ACCOUNTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.uid === 'string' && typeof item.identifier === 'string')
      .slice(0, 2);
  } catch {
    return [];
  }
}

export function rememberDeviceAccount(account: RememberedDeviceAccount): RememberedDeviceAccount[] {
  const accounts = getRememberedDeviceAccounts().filter((item) => item.uid !== account.uid);
  const next = [account, ...accounts].slice(0, 2);
  try {
    localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(next));
  } catch {
    // Remembering an account is optional if storage is unavailable.
  }
  return next;
}

export class DeviceProtocolError extends Error {
  code: string;
  accountHint?: string;

  constructor(message: string, accountHint?: string) {
    super(message);
    this.name = 'DeviceProtocolError';
    this.code = 'device-locked-other-account';
    this.accountHint = accountHint;
  }
}

export function maskAccountHint(username?: string, email?: string): string {
  const raw = (username || '').trim().replace(/^@/, '');
  if (raw.length >= 3) {
    return `@${raw.slice(0, 2)}${'*'.repeat(Math.min(4, Math.max(2, raw.length - 3)))}${raw.slice(-1)}`.slice(0, 40);
  }
  const mail = (email || '').trim();
  if (mail.includes('@') && !mail.endsWith('@pkchat.local')) {
    const [local, domain] = mail.split('@');
    const maskedLocal = local.length > 2 ? `${local.slice(0, 2)}***` : `${local[0] || 'u'}***`;
    return `${maskedLocal}@${domain}`.slice(0, 40);
  }
  return 'akun terdaftar';
}

function readCookie(name: string): string | null {
  try {
    const parts = document.cookie ? document.cookie.split('; ') : [];
    for (const part of parts) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      if (part.slice(0, idx) === name) {
        return decodeURIComponent(part.slice(idx + 1));
      }
    }
  } catch {
    // Ignore cookie read error
  }
  return null;
}

function writeCookie(name: string, value: string, maxAgeSeconds = 315360000) {
  try {
    document.cookie = `${name}=${encodeURIComponent(value)}; max-age=${maxAgeSeconds}; path=/; SameSite=Lax`;
  } catch {
    // Ignore cookie write error
  }
}

function deleteCookie(name: string) {
  try {
    document.cookie = `${name}=; max-age=0; path=/; SameSite=Lax`;
  } catch {
    // Ignore cookie delete error
  }
}

function openIdb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') {
        resolve(null);
        return;
      }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const database = req.result;
        if (!database.objectStoreNames.contains(IDB_STORE)) {
          database.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet<T = string>(key: string): Promise<T | null> {
  const database = await openIdb();
  if (!database) return null;
  return new Promise((resolve) => {
    try {
      const tx = database.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(null);
      tx.oncomplete = () => database.close();
    } catch {
      resolve(null);
    }
  });
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const database = await openIdb();
  if (!database) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = database.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.put(value, key);
      tx.oncomplete = () => {
        database.close();
        resolve();
      };
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbDelete(key: string): Promise<void> {
  const database = await openIdb();
  if (!database) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = database.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.delete(key);
      tx.oncomplete = () => {
        database.close();
        resolve();
      };
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function cacheGet(url: string): Promise<string | null> {
  try {
    if (typeof caches === 'undefined') return null;
    const cache = await caches.open(CACHE_NAME);
    const res = await cache.match(url);
    if (!res) return null;
    return (await res.text()).trim() || null;
  } catch {
    return null;
  }
}

async function cacheSet(url: string, value: string): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(CACHE_NAME);
    await cache.put(url, new Response(value, { headers: { 'Content-Type': 'text/plain' } }));
  } catch {
    // Ignore cache write error
  }
}

async function cacheDelete(url: string): Promise<void> {
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open(CACHE_NAME);
    await cache.delete(url);
  } catch {
    // Ignore cache delete error
  }
}

function isValidDeviceToken(val: string | null | undefined): val is string {
  return Boolean(val && /^dev_[a-zA-Z0-9_-]{8,100}$/.test(val));
}

function persistDeviceIdSync(id: string) {
  try {
    localStorage.setItem(DEVICE_ID_KEY, id);
  } catch {
    // Ignore
  }
  writeCookie(DEVICE_ID_KEY, id);
}

async function persistDeviceIdAllLayers(id: string): Promise<void> {
  persistDeviceIdSync(id);
  await Promise.all([idbSet('device_id', id), cacheSet(CACHE_ID_URL, id)]);
  try {
    if (navigator.storage?.persist) {
      navigator.storage.persist().catch(() => {});
    }
  } catch {
    // Ignore
  }
}

export function getDeviceIdSync(): string {
  try {
    const ls = localStorage.getItem(DEVICE_ID_KEY);
    if (isValidDeviceToken(ls)) {
      writeCookie(DEVICE_ID_KEY, ls);
      return ls;
    }
  } catch {
    // Ignore
  }
  const ck = readCookie(DEVICE_ID_KEY);
  if (isValidDeviceToken(ck)) {
    persistDeviceIdSync(ck);
    return ck;
  }
  const fresh = 'dev_' + crypto.randomUUID().replace(/-/g, '');
  persistDeviceIdSync(fresh);
  void Promise.all([idbSet('device_id', fresh), cacheSet(CACHE_ID_URL, fresh)]);
  return fresh;
}

export async function ensurePersistentDeviceId(): Promise<string> {
  let ls: string | null = null;
  try {
    ls = localStorage.getItem(DEVICE_ID_KEY);
  } catch {
    ls = null;
  }
  const ck = readCookie(DEVICE_ID_KEY);
  const [idb, cached] = await Promise.all([
    idbGet<string>('device_id'),
    cacheGet(CACHE_ID_URL),
  ]);

  // Prefer durable storage layers if localStorage was wiped, otherwise keep existing valid ID
  const existing =
    (isValidDeviceToken(idb) && idb) ||
    (isValidDeviceToken(cached) && cached) ||
    (isValidDeviceToken(ck) && ck) ||
    (isValidDeviceToken(ls) && ls) ||
    null;

  if (existing) {
    await persistDeviceIdAllLayers(existing);
    return existing;
  }

  const fresh = 'dev_' + crypto.randomUUID().replace(/-/g, '');
  await persistDeviceIdAllLayers(fresh);
  return fresh;
}

export function getDeviceInfoFromBrowser(deviceId?: string): {
  deviceId: string;
  deviceName: string;
  platform: string;
} {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isAndroid = /Android/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isMobile = isAndroid || isIOS;
  let browser = 'Browser';
  if (/Chrome/i.test(ua) && !/Edg/i.test(ua)) browser = 'Chrome';
  else if (/Safari/i.test(ua) && !/Chrome/i.test(ua)) browser = 'Safari';
  else if (/Firefox/i.test(ua)) browser = 'Firefox';
  else if (/Edg/i.test(ua)) browser = 'Edge';

  const platform = isAndroid ? 'Android' : isIOS ? 'iOS' : 'Web Desktop';
  const deviceName = `${platform} · ${browser}${isMobile ? ' Mobile' : ''}`.slice(0, 120);
  return {
    deviceId: deviceId || getDeviceIdSync(),
    deviceName,
    platform,
  };
}

export function getLocalDeviceLockSync(): LocalDeviceLock | null {
  try {
    const raw = localStorage.getItem(DEVICE_LOCK_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.uid) {
        return {
          uid: String(parsed.uid),
          accountHint: String(parsed.accountHint || ''),
        };
      }
    }
  } catch {
    // Ignore
  }
  return null;
}

export async function getLocalDeviceLock(): Promise<LocalDeviceLock | null> {
  const syncVal = getLocalDeviceLockSync();
  const [idbVal, cacheVal] = await Promise.all([
    idbGet<LocalDeviceLock>('device_lock'),
    cacheGet(CACHE_LOCK_URL),
  ]);

  let resolved: LocalDeviceLock | null = syncVal;
  if (!resolved && idbVal?.uid) resolved = idbVal;
  if (!resolved && cacheVal) {
    try {
      const parsed = JSON.parse(cacheVal);
      if (parsed?.uid) {
        resolved = { uid: String(parsed.uid), accountHint: String(parsed.accountHint || '') };
      }
    } catch {
      // Ignore
    }
  }
  if (resolved) {
    await setLocalDeviceLock(resolved);
  }
  return resolved;
}

export async function setLocalDeviceLock(lock: LocalDeviceLock): Promise<void> {
  const json = JSON.stringify(lock);
  try {
    localStorage.setItem(DEVICE_LOCK_KEY, json);
  } catch {
    // Ignore
  }
  writeCookie(DEVICE_LOCK_KEY, lock.uid);
  await Promise.all([idbSet('device_lock', lock), cacheSet(CACHE_LOCK_URL, json)]);
}

export async function clearLocalDeviceLock(): Promise<void> {
  try {
    localStorage.removeItem(DEVICE_LOCK_KEY);
  } catch {
    // Ignore
  }
  deleteCookie(DEVICE_LOCK_KEY);
  await Promise.all([idbDelete('device_lock'), cacheDelete(CACHE_LOCK_URL)]);
}

/**
 * Reads the server-side account bindings for this device.
 * A device may be linked to at most two distinct accounts.
 */
function getBoundUids(data: DeviceLock & { boundUids?: string[] }): string[] {
  const values = Array.isArray(data.boundUids) ? data.boundUids : data.boundUid ? [data.boundUid] : [];
  return [...new Set(values.filter((value) => typeof value === 'string' && value.length > 0))];
}

export async function checkDeviceLockConflict(uid: string): Promise<{
  conflict: boolean;
  deviceId: string;
  boundUid?: string;
  accountHint?: string;
  boundUids?: string[];
}> {
  const deviceId = await ensurePersistentDeviceId();
  const lockRef = doc(db, 'deviceLocks', deviceId);
  try {
    const lockSnap = await getDoc(lockRef);
    if (!lockSnap.exists()) return { conflict: false, deviceId, boundUids: [] };
    const data = lockSnap.data() as DeviceLock & { boundUids?: string[] };
    const boundUids = getBoundUids(data);
    if (boundUids.includes(uid)) {
      await setLocalDeviceLock({ uid, accountHint: data.accountHint || '' });
      return { conflict: false, deviceId, boundUid: uid, accountHint: data.accountHint, boundUids };
    }
    if (boundUids.length >= 2) {
      const otherUid = boundUids[0];
      await setLocalDeviceLock({ uid: otherUid, accountHint: data.accountHint || '' });
      return { conflict: true, deviceId, boundUid: otherUid, accountHint: data.accountHint || 'akun lain', boundUids };
    }
    return { conflict: false, deviceId, boundUid: boundUids[0], accountHint: data.accountHint, boundUids };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `deviceLocks/${deviceId}`);
  }
}

/**
 * Atomically binds an account to this device. The Firestore transaction and
 * security rules enforce a maximum of two unique account UIDs per device.
 */
export async function verifyAndBindDeviceLock(
  uid: string,
  username?: string,
  email?: string
): Promise<{ deviceId: string; accountHint: string }> {
  const deviceId = await ensurePersistentDeviceId();
  const info = getDeviceInfoFromBrowser(deviceId);
  const lockRef = doc(db, 'deviceLocks', deviceId);
  const hint = maskAccountHint(username, email);
  try {
    const finalHint = await runTransaction(db, async (transaction) => {
      const lockSnap = await transaction.get(lockRef);
      if (!lockSnap.exists()) {
        transaction.set(lockRef, {
          deviceId,
          boundUid: uid,
          boundUids: [uid],
          accountHint: hint,
          deviceName: info.deviceName,
          platform: info.platform,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return hint;
      }
      const data = lockSnap.data() as DeviceLock & { boundUids?: string[] };
      const boundUids = getBoundUids(data);
      if (boundUids.includes(uid)) {
        const nextHint = hint !== 'akun terdaftar' ? hint : data.accountHint || hint;
        transaction.update(lockRef, {
          boundUids,
          accountHint: nextHint,
          deviceName: info.deviceName,
          platform: info.platform,
          updatedAt: serverTimestamp(),
        });
        return nextHint;
      }
      if (boundUids.length >= 2) {
        throw new DeviceProtocolError(
          `Batas 2 akun per perangkat tercapai. Hapus salah satu akun dari perangkat ini sebelum menambahkan akun lain.`,
          data.accountHint || ''
        );
      }
      const nextUids = [...boundUids, uid];
      transaction.update(lockRef, {
        boundUids: nextUids,
        accountHint: data.accountHint || hint,
        deviceName: info.deviceName,
        platform: info.platform,
        updatedAt: serverTimestamp(),
      });
      return hint;
    });
    await setLocalDeviceLock({ uid, accountHint: finalHint });
    return { deviceId, accountHint: finalHint };
  } catch (err: any) {
    if (err instanceof DeviceProtocolError) throw err;
    handleFirestoreError(err, OperationType.WRITE, `deviceLocks/${deviceId}`);
    throw err;
  }
}

export async function releaseDeviceLockOnAccountDelete(uid: string): Promise<void> {
  const deviceId = await ensurePersistentDeviceId();
  try {
    const lockRef = doc(db, 'deviceLocks', deviceId);
    await runTransaction(db, async (transaction) => {
      const snap = await transaction.get(lockRef);
      if (!snap.exists()) return;
      const data = snap.data() as DeviceLock & { boundUids?: string[] };
      const boundUids = getBoundUids(data);
      if (!boundUids.includes(uid)) return;
      const remaining = boundUids.filter((boundUid) => boundUid !== uid);
      if (remaining.length === 0) {
        transaction.delete(lockRef);
      } else {
        transaction.update(lockRef, {
          boundUids: remaining,
          boundUid: remaining[0],
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch {
    // Ignore if lock doesn't exist or is already released.
  }
  await clearLocalDeviceLock();
}
