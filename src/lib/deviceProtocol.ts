import { deleteDoc, doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import type { DeviceLock } from '../types/chat';

const DEVICE_ID_KEY = 'pk_chat_device_id';
const DEVICE_LOCK_KEY = 'pk_chat_device_lock';
const IDB_NAME = 'pk_chat_protocol_db';
const IDB_STORE = 'kv';
const CACHE_NAME = 'pk-chat-device-protocol';
const CACHE_ID_URL = '/__pk_device_id__';
const CACHE_LOCK_URL = '/__pk_device_lock__';

export interface LocalDeviceLock {
  uid: string;
  accountHint: string;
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
 * Checks if the current device is already bound to a different active PK Chat account.
 * Does NOT create a lock if unlocked (safe before onboarding completes).
 */
export async function checkDeviceLockConflict(uid: string): Promise<{
  conflict: boolean;
  deviceId: string;
  boundUid?: string;
  accountHint?: string;
}> {
  const deviceId = await ensurePersistentDeviceId();
  const lockRef = doc(db, 'deviceLocks', deviceId);

  try {
    const lockSnap = await getDoc(lockRef);
    if (!lockSnap.exists()) {
      return { conflict: false, deviceId };
    }

    const data = lockSnap.data() as DeviceLock;
    if (data.boundUid === uid) {
      await setLocalDeviceLock({ uid, accountHint: data.accountHint || '' });
      return { conflict: false, deviceId, boundUid: uid, accountHint: data.accountHint };
    }

    // Verify whether the bound account still exists in /users
    const boundUserSnap = await getDoc(doc(db, 'users', data.boundUid));
    if (boundUserSnap.exists()) {
      const hint = data.accountHint || '';
      await setLocalDeviceLock({ uid: data.boundUid, accountHint: hint });
      return { conflict: true, deviceId, boundUid: data.boundUid, accountHint: hint };
    }

    // Bound user was deleted or database was wiped -> release stale lock
    await deleteDoc(lockRef).catch(() => {});
    await clearLocalDeviceLock();
    return { conflict: false, deviceId };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `deviceLocks/${deviceId}`);
  }
}

/**
 * Enforces the 1-Device-1-Account protocol in Firestore and binds this deviceId exclusively to `uid`.
 * Throws DeviceProtocolError if another active account owns this device.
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

  const lockSnap = await getDoc(lockRef);
  if (lockSnap.exists()) {
    const data = lockSnap.data() as DeviceLock;
    if (data.boundUid !== uid) {
      const boundUserSnap = await getDoc(doc(db, 'users', data.boundUid));
      if (boundUserSnap.exists()) {
        const existingHint = data.accountHint || '';
        await setLocalDeviceLock({ uid: data.boundUid, accountHint: existingHint });
        throw new DeviceProtocolError(
          `Protokol 1 Perangkat 1 Akun: Perangkat ini sudah terikat permanen ke akun ${existingHint || 'lain'}. Satu perangkat hanya dapat dipakai untuk 1 akun PK Chat.`,
          existingHint
        );
      }
      // Stale lock (user was deleted/wiped) -> remove before claiming
      await deleteDoc(lockRef);
    } else {
      // Same bound UID: refresh metadata
      const finalHint = hint !== 'akun terdaftar' ? hint : data.accountHint || hint;
      await updateDoc(lockRef, {
        accountHint: finalHint,
        deviceName: info.deviceName,
        platform: info.platform,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
      await setLocalDeviceLock({ uid, accountHint: finalHint });
      return { deviceId, accountHint: finalHint };
    }
  }

  try {
    await setDoc(lockRef, {
      deviceId,
      boundUid: uid,
      accountHint: hint,
      deviceName: info.deviceName,
      platform: info.platform,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await setLocalDeviceLock({ uid, accountHint: hint });
    return { deviceId, accountHint: hint };
  } catch (err: any) {
    // Re-check in case of concurrent tab race
    const raceSnap = await getDoc(lockRef).catch(() => null);
    if (raceSnap?.exists() && raceSnap.data().boundUid !== uid) {
      const raceHint = raceSnap.data().accountHint || '';
      await setLocalDeviceLock({ uid: raceSnap.data().boundUid, accountHint: raceHint });
      throw new DeviceProtocolError(
        `Protokol 1 Perangkat 1 Akun: Perangkat ini sudah terikat ke akun ${raceHint || 'lain'}.`,
        raceHint
      );
    }
    handleFirestoreError(err, OperationType.WRITE, `deviceLocks/${deviceId}`);
  }
}

export async function releaseDeviceLockOnAccountDelete(uid: string): Promise<void> {
  const deviceId = await ensurePersistentDeviceId();
  try {
    const lockRef = doc(db, 'deviceLocks', deviceId);
    const snap = await getDoc(lockRef);
    if (snap.exists() && snap.data().boundUid === uid) {
      await deleteDoc(lockRef);
    }
  } catch {
    // Ignore if lock doesn't exist or already deleted
  }
  await clearLocalDeviceLock();
}
