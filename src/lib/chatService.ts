import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  arrayUnion,
  arrayRemove,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import { encryptMessageText } from './e2ee';
import {
  checkDeviceLockConflict,
  DeviceProtocolError,
  ensurePersistentDeviceId,
  getDeviceIdSync,
  getDeviceInfoFromBrowser,
  releaseDeviceLockOnAccountDelete,
  verifyAndBindDeviceLock,
} from './deviceProtocol';
import type {
  CallRecord,
  Conversation,
  ConversationMember,
  Message,
  MessageType,
  NotificationItem,
  PollOption,
  StatusPost,
  UserProfile,
  UserSettings,
} from '../types/chat';

export function normalizePhoneKey(phone: string): string {
  const digits = phone.replace(/[^0-9]/g, '');
  if (digits.startsWith('0')) return '62' + digits.slice(1);
  return digits;
}

export function sanitizeUsername(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '')
    .slice(0, 30);
}

export function getDeviceId(): string {
  return getDeviceIdSync();
}

export function getDeviceInfo(): { deviceId: string; deviceName: string; platform: string } {
  return getDeviceInfoFromBrowser();
}

const CLOUDINARY_STORAGE_KEY = 'pk_chat_cloudinary_cfg';

export function getCloudinaryConfig(): { cloudName: string; uploadPreset: string; fromEnv: boolean } {
  const envCloud = ((import.meta as any).env?.VITE_CLOUDINARY_CLOUD_NAME || '').trim();
  const envPreset = ((import.meta as any).env?.VITE_CLOUDINARY_UPLOAD_PRESET || '').trim();
  if (envCloud && envPreset) {
    return { cloudName: envCloud, uploadPreset: envPreset, fromEnv: true };
  }
  try {
    const raw = localStorage.getItem(CLOUDINARY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.cloudName && parsed?.uploadPreset) {
        return {
          cloudName: String(parsed.cloudName).trim(),
          uploadPreset: String(parsed.uploadPreset).trim(),
          fromEnv: false,
        };
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return { cloudName: '', uploadPreset: '', fromEnv: false };
}

export function saveCloudinaryConfig(cloudName: string, uploadPreset: string) {
  const c = cloudName.trim();
  const p = uploadPreset.trim();
  if (!c || !p) {
    localStorage.removeItem(CLOUDINARY_STORAGE_KEY);
    return;
  }
  localStorage.setItem(CLOUDINARY_STORAGE_KEY, JSON.stringify({ cloudName: c, uploadPreset: p }));
}

export async function hashPasswordClient(password: string): Promise<string> {
  const enc = new TextEncoder();
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const saltHex = Array.from(saltBytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: 100000, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  const hashHex = Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('');
  return `pbkdf2:${saltHex}:${hashHex}`;
}

export async function verifyPasswordClient(password: string, storedHash: string): Promise<boolean> {
  if (!storedHash.startsWith('pbkdf2:')) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3) return false;
  const [, saltHex, expectedHex] = parts;
  const saltMatches = saltHex.match(/.{1,2}/g);
  if (!saltMatches) return false;
  const saltBytes = new Uint8Array(saltMatches.map((h) => parseInt(h, 16)));
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: 100000, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  const actualHex = Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('');
  return actualHex === expectedHex;
}

export class StaticUploadConfigError extends Error {
  code = 'STATIC_HOSTING_NEEDS_CLOUDINARY';
  constructor(message: string) {
    super(message);
    this.name = 'StaticUploadConfigError';
  }
}

const EXT_MIME_LOOKUP: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  avif: 'image/avif',
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  '3gp': 'video/3gpp',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  pdf: 'application/pdf',
};

function inferMediaMime(file: File | Blob, filename: string): string {
  const raw = (file.type || '').split(';')[0].trim().toLowerCase();
  if (raw && raw !== 'application/octet-stream') return raw;
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  return EXT_MIME_LOOKUP[ext] || raw || 'application/octet-stream';
}

async function compressImageIfNeeded(
  file: File | Blob,
  filename: string,
  mimeType: string
): Promise<{ blob: Blob; filename: string; mimeType: string }> {
  const compressible = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/avif'];
  if (!compressible.includes(mimeType) || file.size <= 700 * 1024) {
    return { blob: file, filename, mimeType };
  }
  try {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('read failed'));
      reader.readAsDataURL(file);
    });
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('decode failed'));
      el.src = dataUrl;
    });
    const maxDim = 1600;
    let w = img.naturalWidth || img.width;
    let h = img.naturalHeight || img.height;
    if (w > maxDim || h > maxDim) {
      if (w >= h) {
        h = Math.round((h * maxDim) / w);
        w = maxDim;
      } else {
        w = Math.round((w * maxDim) / h);
        h = maxDim;
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { blob: file, filename, mimeType };
    ctx.drawImage(img, 0, 0, w, h);
    const compressed = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.84)
    );
    if (compressed && compressed.size < file.size) {
      const nextName = filename.replace(/\.[^.]+$/, '') + '.jpg';
      return { blob: compressed, filename: nextName, mimeType: 'image/jpeg' };
    }
  } catch {
    // Fallback to original file if canvas decode fails (e.g., HEIC)
  }
  return { blob: file, filename, mimeType };
}

export async function uploadMediaFile(
  file: File | Blob,
  customName?: string
): Promise<{ url: string; name: string; mimeType: string; size: number }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Anda harus masuk untuk mengunggah media');

  const rawFilename = customName || (file instanceof File ? file.name : 'media.webm');
  const rawMime = inferMediaMime(file, rawFilename);
  const prepared = await compressImageIfNeeded(file, rawFilename, rawMime);
  const uploadBlob = prepared.blob;
  const filename = prepared.filename;
  const mimeType = prepared.mimeType;

  if (uploadBlob.size > 30 * 1024 * 1024) {
    throw new Error('Ukuran file maksimal 30 MB');
  }

  // 1. Direct browser upload to free Cloudinary unsigned preset (works 100% on Cloudflare Pages)
  const cloudCfg = getCloudinaryConfig();
  if (cloudCfg.cloudName && cloudCfg.uploadPreset) {
    const form = new FormData();
    form.append('file', uploadBlob, filename);
    form.append('upload_preset', cloudCfg.uploadPreset);
    const cloudRes = await fetch(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudCfg.cloudName)}/auto/upload`,
      { method: 'POST', body: form }
    );
    const cloudData = await cloudRes.json();
    if (!cloudRes.ok || !cloudData.secure_url) {
      throw new Error(cloudData?.error?.message || 'Gagal mengunggah media ke Cloudinary');
    }
    return {
      url: cloudData.secure_url,
      name: filename,
      mimeType,
      size: uploadBlob.size,
    };
  }

  // 2. Express backend upload (raw binary first, avoiding Base64 overhead)
  const token = await user.getIdToken();
  const baseUrl = (((import.meta as any).env?.VITE_UPLOAD_API_URL as string) || '').replace(/\/$/, '');

  let res = await fetch(`${baseUrl}/api/upload-raw`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      Authorization: `Bearer ${token}`,
      'X-File-Name': encodeURIComponent(filename),
      'X-File-Mime': mimeType,
    },
    body: uploadBlob,
  });

  if (res.status === 404) {
    const dataBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Gagal membaca file'));
      reader.readAsDataURL(uploadBlob);
    });
    res = await fetch(`${baseUrl}/api/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ filename, mimeType, dataBase64 }),
    });
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new StaticUploadConfigError(
      'Hosting statis (Cloudflare Pages) memerlukan Cloudinary gratis atau URL media langsung untuk unggah foto & video.'
    );
  }

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Gagal mengunggah media');
  }
  return data;
}

export async function checkUsernameAvailable(username: string): Promise<boolean> {
  const clean = sanitizeUsername(username);
  if (clean.length < 3) return false;
  const path = `usernames/${clean}`;
  try {
    const snap = await getDoc(doc(db, 'usernames', clean));
    return !snap.exists();
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function findUserExactForAdd(rawQuery: string, myUid: string): Promise<UserProfile | null> {
  const trimmed = rawQuery.trim();
  if (!trimmed) return null;

  // 1. Exact phone number match via opt-in phoneDirectory/{phoneKey}
  const digitsOnly = trimmed.replace(/[^0-9]/g, '');
  if (digitsOnly.length >= 6 && /^[0-9+\-\s]+$/.test(trimmed)) {
    const key = normalizePhoneKey(trimmed);
    try {
      const phoneSnap = await getDoc(doc(db, 'phoneDirectory', key));
      if (phoneSnap.exists()) {
        const uid = phoneSnap.data().uid;
        if (uid && uid !== myUid) {
          const userSnap = await getDoc(doc(db, 'users', uid));
          if (userSnap.exists()) return userSnap.data() as UserProfile;
        }
      }
    } catch {
      // Not found
    }
    return null;
  }

  // 2. Exact @username match via usernames/{username}
  const cleanUsername = sanitizeUsername(trimmed.replace(/^@/, ''));
  if (cleanUsername.length < 3) return null;

  try {
    const unameSnap = await getDoc(doc(db, 'usernames', cleanUsername));
    if (unameSnap.exists()) {
      const uid = unameSnap.data().uid;
      if (uid && uid !== myUid) {
        const userSnap = await getDoc(doc(db, 'users', uid));
        if (userSnap.exists()) return userSnap.data() as UserProfile;
      }
    }
  } catch {
    // Not found
  }
  return null;
}

export async function addUserToContacts(
  myUid: string,
  user: UserProfile,
  aliasName?: string
) {
  const finalAlias = (aliasName || user.displayName || user.username).trim().slice(0, 80);
  try {
    await setDoc(doc(db, 'users', myUid, 'contacts', user.uid), {
      ownerUid: myUid,
      contactUid: user.uid,
      aliasName: finalAlias,
      username: user.username,
      displayName: user.displayName,
      photoURL: user.photoURL || '',
      addedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${myUid}/contacts/${user.uid}`);
  }
}

export async function saveUserOnboarding(params: {
  uid: string;
  email: string;
  username: string;
  displayName: string;
  bio: string;
  phone: string;
  phoneSearchable: boolean;
  photoURL: string;
  e2eePublicKey?: string;
  passwordHash?: string;
  otpVerified: boolean;
}) {
  const cleanUsername = sanitizeUsername(params.username);
  if (cleanUsername.length < 3) {
    throw new Error('Username minimal 3 karakter huruf kecil, angka, atau garis bawah.');
  }

  // Enforce 1-Device-1-Account Protocol BEFORE writing profile/username documents
  const persistentDeviceId = await ensurePersistentDeviceId();
  const lockCheck = await checkDeviceLockConflict(params.uid);
  if (lockCheck.conflict) {
    throw new DeviceProtocolError(
      `Protokol 1 Perangkat 1 Akun: Perangkat ini sudah terikat permanen ke akun ${lockCheck.accountHint || 'lain'}. Satu perangkat hanya dapat dipakai untuk 1 akun PK Chat.`,
      lockCheck.accountHint
    );
  }

  // Claim username
  const usernameRef = doc(db, 'usernames', cleanUsername);
  const existingUsername = await getDoc(usernameRef);
  if (existingUsername.exists() && existingUsername.data().uid !== params.uid) {
    throw new Error('Username sudah digunakan oleh pengguna lain.');
  }

  try {
    await setDoc(usernameRef, {
      uid: params.uid,
      username: cleanUsername,
      displayName: params.displayName.trim(),
      photoURL: params.photoURL || '',
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `usernames/${cleanUsername}`);
  }

  try {
    await setDoc(doc(db, 'users', params.uid), {
      uid: params.uid,
      username: cleanUsername,
      displayName: params.displayName.trim(),
      bio: params.bio.trim(),
      photoURL: params.photoURL || '',
      isOnline: true,
      lastSeen: serverTimestamp(),
      showOnlineStatus: true,
      showLastSeen: true,
      showProfilePhoto: true,
      e2eePublicKey: params.e2eePublicKey || '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${params.uid}`);
  }

  try {
    await setDoc(doc(db, 'users', params.uid, 'private', 'info'), {
      uid: params.uid,
      email: params.email || '',
      phone: params.phone.trim(),
      phoneSearchable: params.phoneSearchable,
      otpVerified: params.otpVerified,
      ...(params.passwordHash ? { passwordHash: params.passwordHash } : {}),
      twoFactorEnabled: false,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${params.uid}/private/info`);
  }

  if (params.phoneSearchable && params.phone.trim().length >= 6) {
    const phoneKey = normalizePhoneKey(params.phone);
    try {
      await setDoc(doc(db, 'phoneDirectory', phoneKey), {
        uid: params.uid,
        phoneKey,
        username: cleanUsername,
        displayName: params.displayName.trim(),
        photoURL: params.photoURL || '',
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `phoneDirectory/${phoneKey}`);
    }
  }

  const defaultSettings: UserSettings = {
    uid: params.uid,
    theme: 'system',
    fontSize: 'medium',
    readReceipts: true,
    lastSeenVisibility: 'everyone',
    profilePhotoVisibility: 'everyone',
    onlineVisibility: 'everyone',
    notifyMessages: true,
    notifyGroups: true,
    notifyCalls: true,
    notifyStatuses: true,
    notificationSound: true,
    disappearingDefaultSeconds: 0,
  };

  try {
    await setDoc(doc(db, 'users', params.uid, 'settings', 'preferences'), {
      ...defaultSettings,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${params.uid}/settings/preferences`);
  }

  const dev = getDeviceInfoFromBrowser(persistentDeviceId);
  try {
    await setDoc(doc(db, 'users', params.uid, 'devices', dev.deviceId), {
      uid: params.uid,
      deviceId: dev.deviceId,
      deviceName: dev.deviceName,
      platform: dev.platform,
      verified: params.otpVerified,
      lastActiveAt: serverTimestamp(),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${params.uid}/devices/${dev.deviceId}`);
  }

  try {
    await verifyAndBindDeviceLock(params.uid, cleanUsername, params.email);
  } catch (lockErr) {
    // Rollback partial onboarding documents if device lock lost race
    await deleteDoc(doc(db, 'users', params.uid, 'devices', dev.deviceId)).catch(() => {});
    await deleteDoc(doc(db, 'users', params.uid, 'settings', 'preferences')).catch(() => {});
    await deleteDoc(doc(db, 'users', params.uid, 'private', 'info')).catch(() => {});
    await deleteDoc(doc(db, 'users', params.uid)).catch(() => {});
    await deleteDoc(doc(db, 'usernames', cleanUsername)).catch(() => {});
    throw lockErr;
  }
}

export async function getOrCreatePrivateConversation(
  myProfile: UserProfile,
  peerProfile: UserProfile,
  defaultDisappearingSeconds = 0
): Promise<string> {
  const sorted = [myProfile.uid, peerProfile.uid].sort();
  const convId = `priv_${sorted[0]}_${sorted[1]}`;
  const convRef = doc(db, 'conversations', convId);

  try {
    const snap = await getDoc(convRef);
    if (!snap.exists()) {
      await setDoc(convRef, {
        id: convId,
        type: 'private',
        memberUids: sorted,
        adminUids: sorted,
        createdBy: myProfile.uid,
        disappearingSeconds: defaultDisappearingSeconds,
        onlyAdminsCanSend: false,
        onlyAdminsCanEditInfo: false,
        lastMessageText: '',
        lastMessageType: 'text',
        lastMessageSenderUid: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await setDoc(doc(db, 'conversations', convId, 'members', myProfile.uid), {
        convId,
        uid: myProfile.uid,
        role: 'admin',
        pinned: false,
        archived: false,
        mutedUntil: 0,
        unreadCount: 0,
        joinedAt: serverTimestamp(),
      });

      await setDoc(doc(db, 'conversations', convId, 'members', peerProfile.uid), {
        convId,
        uid: peerProfile.uid,
        role: 'admin',
        pinned: false,
        archived: false,
        mutedUntil: 0,
        unreadCount: 0,
        joinedAt: serverTimestamp(),
      });
    }
    return convId;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `conversations/${convId}`);
  }
}

export async function getOrCreateSavedMessagesConversation(myProfile: UserProfile): Promise<string> {
  const convId = `self_${myProfile.uid}`;
  const convRef = doc(db, 'conversations', convId);
  try {
    const snap = await getDoc(convRef);
    if (!snap.exists()) {
      await setDoc(convRef, {
        id: convId,
        type: 'private',
        title: 'Catatan Tersimpan',
        memberUids: [myProfile.uid],
        adminUids: [myProfile.uid],
        createdBy: myProfile.uid,
        disappearingSeconds: 0,
        onlyAdminsCanSend: false,
        onlyAdminsCanEditInfo: false,
        lastMessageText: '',
        lastMessageType: 'text',
        lastMessageSenderUid: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'conversations', convId, 'members', myProfile.uid), {
        convId,
        uid: myProfile.uid,
        role: 'admin',
        pinned: false,
        archived: false,
        mutedUntil: 0,
        unreadCount: 0,
        joinedAt: serverTimestamp(),
      });
    }
    return convId;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `conversations/${convId}`);
  }
}

export async function createGroupConversation(params: {
  myProfile: UserProfile;
  title: string;
  description: string;
  memberUids: string[];
  photoURL?: string;
  isPublicGroup?: boolean;
}): Promise<string> {
  const convId = `grp_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  const uniqueMembers = Array.from(new Set([params.myProfile.uid, ...params.memberUids])).slice(0, 50);
  const convRef = doc(db, 'conversations', convId);

  try {
    await setDoc(convRef, {
      id: convId,
      type: 'group',
      memberUids: uniqueMembers,
      adminUids: [params.myProfile.uid],
      title: params.title.trim().slice(0, 100),
      description: params.description.trim().slice(0, 400),
      photoURL: params.photoURL || '',
      createdBy: params.myProfile.uid,
      disappearingSeconds: 0,
      onlyAdminsCanSend: false,
      onlyAdminsCanEditInfo: true,
      isPublicGroup: Boolean(params.isPublicGroup),
      lastMessageText: `${params.myProfile.displayName} membuat grup ini`,
      lastMessageType: 'system',
      lastMessageSenderUid: params.myProfile.uid,
      lastMessageAt: serverTimestamp(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    for (const memberUid of uniqueMembers) {
      await setDoc(doc(db, 'conversations', convId, 'members', memberUid), {
        convId,
        uid: memberUid,
        role: memberUid === params.myProfile.uid ? 'admin' : 'member',
        pinned: false,
        archived: false,
        mutedUntil: 0,
        unreadCount: memberUid === params.myProfile.uid ? 0 : 1,
        joinedAt: serverTimestamp(),
      });
    }

    const sysMsgId = `msg_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
    await setDoc(doc(db, 'conversations', convId, 'messages', sysMsgId), {
      id: sysMsgId,
      convId,
      senderUid: params.myProfile.uid,
      senderName: params.myProfile.displayName,
      type: 'system',
      text: `${params.myProfile.displayName} membuat grup "${params.title.trim()}"`,
      deletedForAll: false,
      deletedForUids: [],
      starredByUids: [],
      reactions: {},
      deliveredToUids: [params.myProfile.uid],
      readByUids: [params.myProfile.uid],
      createdAt: serverTimestamp(),
    });

    return convId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `conversations/${convId}`);
  }
}

export async function sendMessage(params: {
  conv: Conversation;
  sender: UserProfile;
  peerProfile?: UserProfile | null;
  type: MessageType;
  text?: string;
  mediaUrl?: string;
  mediaName?: string;
  mediaSize?: number;
  mediaMime?: string;
  replyTo?: Message | null;
  forwardedFrom?: string;
  pollQuestion?: string;
  pollOptions?: PollOption[];
  pollAllowMultiple?: boolean;
  mentions?: string[];
}) {
  const msgId = `msg_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const msgPath = `conversations/${params.conv.id}/messages/${msgId}`;

  let plainText = params.text || '';
  let encryptedPayload: string | undefined;
  let iv: string | undefined;

  if (
    params.conv.type === 'private' &&
    params.type === 'text' &&
    plainText &&
    params.peerProfile?.e2eePublicKey
  ) {
    const enc = await encryptMessageText(
      params.sender.uid,
      params.peerProfile.e2eePublicKey,
      plainText
    );
    if (enc.encryptedPayload && enc.iv) {
      encryptedPayload = enc.encryptedPayload;
      iv = enc.iv;
    }
  }

  const expiresAt =
    params.conv.disappearingSeconds > 0
      ? Date.now() + params.conv.disappearingSeconds * 1000
      : undefined;

  const payload: Record<string, any> = {
    id: msgId,
    convId: params.conv.id,
    senderUid: params.sender.uid,
    senderName: params.sender.displayName,
    type: params.type,
    text: encryptedPayload ? '[Terenkripsi End-to-End]' : plainText.slice(0, 4000),
    deletedForAll: false,
    deletedForUids: [],
    starredByUids: [],
    reactions: {},
    deliveredToUids: [params.sender.uid],
    readByUids: [params.sender.uid],
    createdAt: serverTimestamp(),
  };

  if (encryptedPayload && iv) {
    payload.encryptedPayload = encryptedPayload;
    payload.iv = iv;
  }
  if (params.mediaUrl) payload.mediaUrl = params.mediaUrl;
  if (params.mediaName) payload.mediaName = params.mediaName;
  if (typeof params.mediaSize === 'number') payload.mediaSize = params.mediaSize;
  if (params.mediaMime) payload.mediaMime = params.mediaMime;
  if (params.replyTo) {
    payload.replyToId = params.replyTo.id;
    payload.replyToSender = params.replyTo.senderName;
    payload.replyToPreview = (params.replyTo.text || `[${params.replyTo.type}]`).slice(0, 180);
  }
  if (params.forwardedFrom) payload.forwardedFrom = params.forwardedFrom;
  if (params.pollQuestion && params.pollOptions) {
    payload.pollQuestion = params.pollQuestion;
    payload.pollOptions = params.pollOptions;
    payload.pollAllowMultiple = Boolean(params.pollAllowMultiple);
    payload.pollVotes = {};
  }
  if (params.mentions && params.mentions.length > 0) {
    payload.mentions = params.mentions.slice(0, 20);
  }
  if (expiresAt) payload.expiresAt = expiresAt;

  try {
    await setDoc(doc(db, 'conversations', params.conv.id, 'messages', msgId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, msgPath);
  }

  const previewMap: Record<MessageType, string> = {
    text: encryptedPayload ? 'Pesan terenkripsi' : plainText.slice(0, 100),
    image: 'Foto',
    video: 'Video',
    document: `Dokumen: ${params.mediaName || 'File'}`,
    audio: `Audio: ${params.mediaName || 'Audio'}`,
    voice: 'Pesan suara',
    sticker: 'Stiker',
    gif: 'GIF',
    poll: `Polling: ${params.pollQuestion || ''}`,
    system: plainText.slice(0, 100),
  };

  try {
    await updateDoc(doc(db, 'conversations', params.conv.id), {
      lastMessageText: (previewMap[params.type] || 'Pesan baru').slice(0, 280),
      lastMessageType: params.type,
      lastMessageSenderUid: params.sender.uid,
      lastMessageAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `conversations/${params.conv.id}`);
  }

  // Increment unreadCount for other members & create mention/message notifications
  for (const memberUid of params.conv.memberUids) {
    if (memberUid === params.sender.uid) continue;
    try {
      await updateDoc(doc(db, 'conversations', params.conv.id, 'members', memberUid), {
        unreadCount: increment(1),
      });
    } catch {
      // Member doc may not exist if user removed
    }

    const isMentioned = params.mentions?.includes(memberUid);
    if (isMentioned || params.conv.type === 'private') {
      const notifId = `ntf_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      try {
        await setDoc(doc(db, 'users', memberUid, 'notifications', notifId), {
          uid: memberUid,
          type: isMentioned ? 'mention' : params.conv.type === 'group' ? 'group' : 'message',
          title: (isMentioned
            ? `${params.sender.displayName} menyebut Anda`
            : params.conv.type === 'group'
            ? `${params.conv.title || 'Grup'}`
            : params.sender.displayName
          ).slice(0, 120),
          body: (previewMap[params.type] || 'Pesan baru').slice(0, 280),
          refId: params.conv.id,
          isRead: false,
          createdAt: serverTimestamp(),
        });
      } catch {
        // Non-blocking notification
      }
    }
  }

  return msgId;
}

export async function toggleMessageReaction(
  convId: string,
  msg: Message,
  myUid: string,
  emoji: string
) {
  const nextReactions = { ...(msg.reactions || {}) };
  if (nextReactions[myUid] === emoji) {
    delete nextReactions[myUid];
  } else {
    nextReactions[myUid] = emoji;
  }
  try {
    await updateDoc(doc(db, 'conversations', convId, 'messages', msg.id), {
      reactions: nextReactions,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `conversations/${convId}/messages/${msg.id}`);
  }
}

export async function toggleStarMessage(convId: string, msg: Message, myUid: string) {
  const isStarred = msg.starredByUids?.includes(myUid);
  try {
    await updateDoc(doc(db, 'conversations', convId, 'messages', msg.id), {
      starredByUids: isStarred ? arrayRemove(myUid) : arrayUnion(myUid),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `conversations/${convId}/messages/${msg.id}`);
  }
}

export async function editMessageText(
  convId: string,
  msgId: string,
  newText: string,
  conv: Conversation,
  myUid: string,
  peerProfile?: UserProfile | null
) {
  let encryptedPayload: string | undefined;
  let iv: string | undefined;
  if (conv.type === 'private' && peerProfile?.e2eePublicKey) {
    const enc = await encryptMessageText(myUid, peerProfile.e2eePublicKey, newText);
    encryptedPayload = enc.encryptedPayload;
    iv = enc.iv;
  }
  try {
    await updateDoc(doc(db, 'conversations', convId, 'messages', msgId), {
      text: encryptedPayload ? '[Terenkripsi End-to-End]' : newText.slice(0, 4000),
      ...(encryptedPayload && iv ? { encryptedPayload, iv } : {}),
      editedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `conversations/${convId}/messages/${msgId}`);
  }
}

export async function deleteMessageForAll(convId: string, msgId: string) {
  try {
    await updateDoc(doc(db, 'conversations', convId, 'messages', msgId), {
      deletedForAll: true,
      text: 'Pesan ini telah dihapus',
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `conversations/${convId}/messages/${msgId}`);
  }
}

export async function deleteMessageForMe(convId: string, msgId: string, myUid: string) {
  try {
    await updateDoc(doc(db, 'conversations', convId, 'messages', msgId), {
      deletedForUids: arrayUnion(myUid),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `conversations/${convId}/messages/${msgId}`);
  }
}

export async function voteOnPoll(
  convId: string,
  msg: Message,
  optionId: string,
  myUid: string
) {
  const votes: Record<string, string[]> = { ...(msg.pollVotes || {}) };
  if (!msg.pollAllowMultiple) {
    for (const key of Object.keys(votes)) {
      votes[key] = (votes[key] || []).filter((u) => u !== myUid);
    }
  }
  const current = votes[optionId] || [];
  if (current.includes(myUid)) {
    votes[optionId] = current.filter((u) => u !== myUid);
  } else {
    votes[optionId] = [...current, myUid];
  }
  try {
    await updateDoc(doc(db, 'conversations', convId, 'messages', msg.id), {
      pollVotes: votes,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `conversations/${convId}/messages/${msg.id}`);
  }
}

export async function markConversationRead(
  convId: string,
  myUid: string,
  messages: Message[],
  sendReadReceipts: boolean
) {
  try {
    await updateDoc(doc(db, 'conversations', convId, 'members', myUid), {
      unreadCount: 0,
      lastReadAt: serverTimestamp(),
    });
  } catch {
    // Ignore if member doc missing
  }

  for (const m of messages) {
    const needsDelivered = !m.deliveredToUids?.includes(myUid);
    const needsRead = sendReadReceipts && !m.readByUids?.includes(myUid);
    if (m.senderUid !== myUid && (needsDelivered || needsRead)) {
      try {
        await updateDoc(doc(db, 'conversations', convId, 'messages', m.id), {
          ...(needsDelivered ? { deliveredToUids: arrayUnion(myUid) } : {}),
          ...(needsRead ? { readByUids: arrayUnion(myUid) } : {}),
        });
      } catch {
        // Ignore individual receipt failures
      }
    }
  }
}

export async function createStatusPost(params: {
  author: UserProfile;
  type: 'text' | 'image' | 'video';
  caption: string;
  mediaUrl?: string;
  bgColor?: string;
  emoji?: string;
  privacy: 'all' | 'contacts' | 'except';
  contactUids: string[];
  hiddenFromUids: string[];
}) {
  const statusId = `sts_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  const hidden = params.privacy === 'except' ? params.hiddenFromUids.slice(0, 50) : [];
  let allowedUids: string[] = [];
  if (params.privacy === 'contacts') {
    allowedUids = Array.from(new Set([params.author.uid, ...params.contactUids])).slice(0, 50);
  } else if (params.privacy === 'except') {
    allowedUids = Array.from(
      new Set([params.author.uid, ...params.contactUids.filter((u) => !hidden.includes(u))])
    ).slice(0, 50);
  }

  const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
  try {
    await setDoc(doc(db, 'statuses', statusId), {
      id: statusId,
      authorUid: params.author.uid,
      authorName: (params.author.displayName || 'Pengguna').slice(0, 80),
      authorUsername: (params.author.username || '').slice(0, 30),
      authorPhoto: (params.author.photoURL || '').slice(0, 1000),
      type: params.type,
      mediaUrl: (params.mediaUrl || '').slice(0, 2000),
      caption: params.caption.slice(0, 500),
      bgColor: (params.bgColor || '#059669').slice(0, 40),
      emoji: (params.emoji || '').slice(0, 20),
      privacy: params.privacy,
      allowedUids,
      hiddenFromUids: hidden,
      viewerCount: 0,
      expiresAt,
      createdAt: serverTimestamp(),
    });
    return statusId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `statuses/${statusId}`);
  }
}

export async function recordStatusView(status: StatusPost, viewer: UserProfile) {
  if (status.authorUid === viewer.uid) return;
  const viewRef = doc(db, 'statuses', status.id, 'views', viewer.uid);
  try {
    const existing = await getDoc(viewRef);
    if (!existing.exists()) {
      await setDoc(viewRef, {
        statusId: status.id,
        authorUid: status.authorUid,
        viewerUid: viewer.uid,
        viewerName: viewer.displayName,
        viewerPhoto: viewer.photoURL || '',
        viewedAt: serverTimestamp(),
      });
      await updateDoc(doc(db, 'statuses', status.id), {
        viewerCount: increment(1),
      });
    }
  } catch {
    // Non-blocking view receipt
  }
}

export async function createCallDoc(params: {
  caller: UserProfile;
  callee: UserProfile;
  type: 'audio' | 'video';
}): Promise<string> {
  const callId = `call_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  try {
    await setDoc(doc(db, 'calls', callId), {
      id: callId,
      callerUid: params.caller.uid,
      callerName: params.caller.displayName,
      callerPhoto: params.caller.photoURL || '',
      calleeUid: params.callee.uid,
      calleeName: params.callee.displayName,
      calleePhoto: params.callee.photoURL || '',
      participantUids: [params.caller.uid, params.callee.uid],
      type: params.type,
      status: 'ringing',
      durationSeconds: 0,
      startedAt: serverTimestamp(),
    });
    return callId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `calls/${callId}`);
  }
}

export async function updateCallDoc(
  callId: string,
  status: CallRecord['status'],
  durationSeconds = 0
) {
  try {
    await updateDoc(doc(db, 'calls', callId), {
      status,
      durationSeconds,
      ...(status === 'ended' || status === 'missed' || status === 'rejected'
        ? { endedAt: serverTimestamp() }
        : {}),
    });
  } catch {
    // Call doc might already be in terminal state
  }
}

export async function sendCallSignal(params: {
  callId: string;
  senderUid: string;
  targetUid: string;
  type: 'offer' | 'answer' | 'ice-candidate';
  payload: unknown;
}) {
  const signalId = `sig_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  try {
    const serialized = JSON.stringify(params.payload);
    if (serialized.length > 15900) return;
    await setDoc(doc(db, 'calls', params.callId, 'signals', signalId), {
      id: signalId,
      callId: params.callId,
      senderUid: params.senderUid,
      targetUid: params.targetUid,
      type: params.type,
      payload: serialized,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking signaling packet
  }
}

export async function setTypingStatus(
  convId: string,
  uid: string,
  displayName: string,
  isTyping: boolean
) {
  try {
    await setDoc(doc(db, 'conversations', convId, 'typing', uid), {
      convId,
      uid,
      displayName: (displayName || 'Pengguna').slice(0, 80),
      isTyping,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking typing indicator
  }
}

export function playNotificationChime(type: 'message' | 'call' = 'message') {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    if (type === 'call') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, ctx.currentTime);
      osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.14);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
      osc.start();
      osc.stop(ctx.currentTime + 0.46);
    } else {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      gain.gain.setValueAtTime(0.05, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
      osc.start();
      osc.stop(ctx.currentTime + 0.17);
    }
  } catch {
    // Ignore autoplay restriction before user interaction
  }
}

export async function updateMemberConversationPref(
  convId: string,
  uid: string,
  patch: Partial<Pick<ConversationMember, 'pinned' | 'archived' | 'mutedUntil' | 'unreadCount'>>
) {
  try {
    await updateDoc(doc(db, 'conversations', convId, 'members', uid), patch);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `conversations/${convId}/members/${uid}`);
  }
}

export async function markAllNotificationsRead(uid: string, items: NotificationItem[]) {
  const unread = items.filter((n) => !n.isRead);
  await Promise.all(
    unread.map((n) =>
      updateDoc(doc(db, 'users', uid, 'notifications', n.id), { isRead: true }).catch(() => {})
    )
  );
}

export async function clearAllNotifications(uid: string, items: NotificationItem[]) {
  await Promise.all(
    items.map((n) =>
      deleteDoc(doc(db, 'users', uid, 'notifications', n.id)).catch(() => {})
    )
  );
}

export function sendBrowserNotification(title: string, body: string, tag?: string) {
  try {
    if (
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'granted' &&
      document.hidden
    ) {
      new Notification(title, {
        body,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        tag,
      });
    }
  } catch {
    // Ignore browser notification errors in restricted contexts
  }
}

export async function deleteAccountData(uid: string, username?: string) {
  await releaseDeviceLockOnAccountDelete(uid);

  const persistentId = await ensurePersistentDeviceId();
  try {
    await deleteDoc(doc(db, 'users', uid, 'devices', persistentId));
  } catch {
    // ignore
  }

  if (username) {
    try {
      await deleteDoc(doc(db, 'usernames', username));
    } catch {
      // ignore
    }
  }
  try {
    await deleteDoc(doc(db, 'users', uid, 'private', 'info'));
  } catch {
    // ignore
  }
  try {
    await deleteDoc(doc(db, 'users', uid, 'settings', 'preferences'));
  } catch {
    // ignore
  }
  try {
    await deleteDoc(doc(db, 'users', uid));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}`);
  }
}
