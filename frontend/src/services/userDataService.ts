import { getApiBaseUrl } from '../config/api';
import { auth, db } from '../config/firebase';

export interface UserDoc {
  uid: string;
  email: string;
  role: string;
  farmIds: string[];
  active: boolean;
  name: string;
  createdat?: any;
  createdAt?: any;
}

export async function getUserByUid(uid: string, options?: { source?: 'server' | 'cache' | 'default' }): Promise<UserDoc | null> {
  const doc = await db.collection('users').doc(uid).get(options);
  if (!doc.exists) return null;
  const data = doc.data();
  const createdat = data.createdat ?? data.createdAt ?? data.created_at ?? null;
  return {
    uid,
    email: data.email ?? '',
    role: data.role ?? '',
    farmIds: Array.isArray(data.farmIds) ? data.farmIds : Array.isArray(data.farmID) ? data.farmID : [],
    active: data.active === true,
    name: data.name ?? data.email ?? '',
    createdat,
    createdAt: createdat,
  };
}

// SEC-22: Firestore rules only let supervisors read profiles that share an assigned farm,
// so non-admin list queries must be constrained by farmIds or Firestore rejects them.
async function getScopedUserQueries(): Promise<any[]> {
  const uid = auth.currentUser?.uid;
  const me = uid ? await getUserByUid(uid) : null;
  if (!me || me.role === 'admin') return [db.collection('users')];
  const farmIds = me.farmIds.filter(Boolean);
  const queries: any[] = [];
  for (let i = 0; i < farmIds.length; i += 30) {
    queries.push(db.collection('users').where('farmIds', 'array-contains-any', farmIds.slice(i, i + 30)));
  }
  return queries;
}

async function getScopedUserDocs(): Promise<any[]> {
  const queries = await getScopedUserQueries();
  const snaps = await Promise.all(queries.map((q) => q.get()));
  const byId = new Map<string, any>();
  snaps.forEach((snap: any) => snap.docs.forEach((doc: any) => byId.set(doc.id, doc)));
  return Array.from(byId.values());
}

export async function getAllUsers(): Promise<UserDoc[]> {
  const docs = await getScopedUserDocs();
  return docs.map((doc: any) => {
    const data = doc.data();
    const createdat = data.createdat ?? data.createdAt ?? data.created_at ?? null;
    return {
      uid: doc.id,
      email: data.email ?? '',
      role: data.role ?? '',
      farmIds: Array.isArray(data.farmIds) ? data.farmIds : Array.isArray(data.farmID) ? data.farmID : [],
      active: data.active === true,
      name: data.name ?? data.email ?? '',
      createdat,
      createdAt: createdat,
    };
  });
}

export async function getUsersByRole(role: string): Promise<UserDoc[]> {
  const snap = await db.collection('users').where('role', '==', role).get();
  return snap.docs.map((doc: any) => {
    const data = doc.data();
    const createdat = data.createdat ?? data.createdAt ?? data.created_at ?? null;
    return {
      uid: doc.id,
      email: data.email ?? '',
      role: data.role ?? '',
      farmIds: Array.isArray(data.farmIds) ? data.farmIds : Array.isArray(data.farmID) ? data.farmID : [],
      active: data.active === true,
      name: data.name ?? data.email ?? '',
      createdat,
      createdAt: createdat,
    };
  });
}

export async function getActiveFarmers(): Promise<UserDoc[]> {
  // SEC-22: filter role/active client-side so the farm-scoped query needs no composite index.
  const docs = (await getScopedUserDocs()).filter((doc: any) => {
    const data = doc.data();
    return data.role === 'farmer' && data.active === true;
  });
  return docs.map((doc: any) => {
    const data = doc.data();
    const createdat = data.createdat ?? data.createdAt ?? data.created_at ?? null;
    return {
      uid: doc.id,
      email: data.email ?? '',
      role: 'farmer',
      farmIds: Array.isArray(data.farmIds) ? data.farmIds : Array.isArray(data.farmID) ? data.farmID : [],
      active: true,
      name: data.name ?? data.email ?? '',
      createdat,
      createdAt: createdat,
    };
  });
}

/**
 * Error from the backend API. `fields` carries per-field validation messages;
 * `unreachable` means the request never got a response (network/CORS/server down).
 */
export class ApiError extends Error {
  status: number;
  fields: Record<string, string>;
  unreachable: boolean;
  constructor(message: string, status = 0, fields: Record<string, string> = {}, unreachable = false) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.fields = fields;
    this.unreachable = unreachable;
  }
}

/**
 * Authenticated call to the admin API. A 401 means the backend rejected this session
 * (expired, revoked or deactivated): the user is signed out so they must re-authenticate.
 */
async function adminApiRequest<T = any>(method: string, path: string, body: unknown, fallbackMessage: string): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new ApiError('Your session has ended. Please sign in again.', 401);

  const baseUrl = getApiBaseUrl();
  const idToken = await user.getIdToken();

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Cannot reach the server. Check your connection and try again; if it persists, the backend service may be down.', 0, {}, true);
  }

  const data: any = await response.json().catch(() => null);

  if (response.status === 401) {
    try { await auth.signOut(); } catch { /* already signed out */ }
    throw new ApiError('Your session has expired. Please sign in again.', 401);
  }
  if (!response.ok) {
    const message = data?.error?.message || data?.message || `${fallbackMessage} (HTTP ${response.status})`;
    throw new ApiError(message, response.status, data?.error?.fields || {});
  }
  return (data?.data ?? data) as T;
}

export async function updateUserStatus(uid: string, active: boolean): Promise<void> {
  try {
    await adminApiRequest('PATCH', `/api/v1/admin/users/${encodeURIComponent(uid)}/status`, { active }, 'Failed to update user status');
  } catch (err) {
    // Only when the backend cannot be reached at all do we fall back to a direct write
    // (still enforced by Firestore rules: admin only). A backend *rejection* (e.g. last
    // active admin, self-deactivation) is a business-rule decision and must never be bypassed.
    if (!(err instanceof ApiError) || !err.unreachable) throw err;
    if (!active && uid === auth.currentUser?.uid) throw err;
    console.warn('[userDataService] Backend unreachable; applying status change directly in Firestore');
    await db.collection('users').doc(uid).update({ active, updatedAt: new Date().toISOString() });
  }
}

export async function deleteUserAccount(uid: string): Promise<void> {
  await adminApiRequest('DELETE', `/api/v1/admin/users/${encodeURIComponent(uid)}`, undefined, 'Failed to delete user account');
}

export function subscribeToAllUsers(callback: (users: UserDoc[]) => void): () => void {
  // SEC-22: one listener per farm-scoped query (single listener for admins), merged by uid.
  let cancelled = false;
  const unsubs: Array<() => void> = [];
  getScopedUserQueries().then((queries) => {
    if (cancelled) return;
    const docsByQuery: any[][] = queries.map(() => []);
    if (queries.length === 0) callback([]);
    queries.forEach((q, idx) => {
      unsubs.push(q.onSnapshot(
        (snap: any) => {
          docsByQuery[idx] = snap.docs;
          const byId = new Map<string, any>();
          docsByQuery.forEach((docs) => docs.forEach((doc: any) => byId.set(doc.id, doc)));
          emit(Array.from(byId.values()));
        },
        (err: any) => {
          console.error('[userDataService] subscribeToAllUsers error:', err.message || err);
        },
      ));
    });
  }).catch((err: any) => {
    console.error('[userDataService] subscribeToAllUsers error:', err.message || err);
  });

  function emit(docs: any[]) {
      const users = docs.map((doc: any) => {
        const data = doc.data();
        return {
          uid: doc.id,
          email: data.email ?? '',
          role: data.role ?? '',
          farmIds: Array.isArray(data.farmIds) ? data.farmIds : Array.isArray(data.farmID) ? data.farmID : [],
          active: data.active === true,
          name: data.name ?? data.email ?? '',
          createdAt: data.createdAt,
        };
      });
      callback(users);
  }

  return () => {
    cancelled = true;
    unsubs.forEach((unsub) => unsub());
  };
}

export interface CreateFarmerPayload {
  name: string;
  email: string;
  phone_no: string;
  password: string;
  farmName: string;
  farmId: string;
  initialBirdCount?: number;
  initialFeedKg?: number;
}

export interface CreateFarmerResult {
  uid: string;
  email: string;
  farmId?: string;
  flockId?: string;
  message: string;
}

export async function createFarmer(payload: CreateFarmerPayload): Promise<CreateFarmerResult> {
  return adminApiRequest<CreateFarmerResult>('POST', '/api/v1/admin/users/farmer', payload, 'Failed to create farmer');
}

export interface CreateSupervisorPayload {
  name: string;
  email: string;
  phone_no: string;
  password: string;
  farmIds: string[];
}

export async function createSupervisor(payload: CreateSupervisorPayload): Promise<CreateFarmerResult> {
  return adminApiRequest<CreateFarmerResult>('POST', '/api/v1/admin/users/supervisor', payload, 'Failed to create supervisor');
}

export interface CreateAdminPayload {
  name: string;
  email: string;
  phone_no: string;
  password: string;
}

export async function createAdmin(payload: CreateAdminPayload): Promise<CreateFarmerResult> {
  return adminApiRequest<CreateFarmerResult>('POST', '/api/v1/admin/users/admin', payload, 'Failed to create admin');
}

export async function updateSupervisorAllocation(uid: string, farmIds: string[]): Promise<void> {
  const uniqueFarmIds = Array.from(new Set(farmIds));
  try {
    await adminApiRequest('PATCH', `/api/v1/admin/users/supervisor/${encodeURIComponent(uid)}/farms`, { farmIds: uniqueFarmIds }, 'Failed to update supervisor farms');
  } catch (err) {
    // Same policy as updateUserStatus: never bypass a backend rejection.
    if (!(err instanceof ApiError) || !err.unreachable) throw err;
    console.warn('[userDataService] Backend unreachable; applying farm allocation directly in Firestore');
    await db.collection('users').doc(uid).update({ farmIds: uniqueFarmIds, updatedAt: new Date().toISOString() });
  }
}
