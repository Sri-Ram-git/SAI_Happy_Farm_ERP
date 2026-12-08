import { db } from '../config/firebase';

export interface UserProfile {
  uid: string;
  active: boolean;
  email: string;
  role: string;
  farmIds: string[];
  name?: string;
  createdat?: any;
  createdAt?: any;
}

function normalizeUserProfile(uid: string, raw: any): UserProfile {
  const farmIds = Array.isArray(raw.farmIds)
    ? raw.farmIds
    : Array.isArray(raw.farmID)
      ? raw.farmID
      : [];
  const createdat = raw.createdat ?? raw.createdAt ?? raw.created_at ?? null;
  return {
    uid,
    active: raw.active === true,
    email: raw.email ?? '',
    role: raw.role ?? null,
    farmIds,
    name: raw.name ?? raw.email ?? '',
    createdat,
    createdAt: createdat,
  };
}

export async function getUserProfile(uid: string): Promise<UserProfile | null> {
  try {
    const snap = await db.collection('users').doc(uid).get();
    if (!snap.exists) return null;
    return normalizeUserProfile(uid, snap.data());
  } catch (err: any) {
    console.error('[UserProfile] FIRESTORE ERROR:', err.code, err.message);
    throw err;
  }
}

/**
 * Live subscription to the signed-in user's profile document. Role, active and
 * farm-assignment changes made by an admin reach the client immediately, so
 * route guards and dashboards always evaluate current permissions.
 * `onProfile(null)` means the document no longer exists.
 */
export function subscribeToUserProfile(
  uid: string,
  onProfile: (profile: UserProfile | null) => void,
  onError: (err: any) => void,
): () => void {
  return db.collection('users').doc(uid).onSnapshot(
    (snap: any) => onProfile(snap.exists ? normalizeUserProfile(uid, snap.data()) : null),
    (err: any) => onError(err),
  );
}
