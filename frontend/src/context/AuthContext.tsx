import { createContext, useContext, useEffect, useState, useRef, type ReactNode } from 'react';
import { subscribeToUserProfile, type UserProfile } from '../services/userService';
import { normalizeRole } from '../utils/normalizeRole';
import { getFirebaseAuth } from '../config/firebase';
import { ROLE_ROUTES } from '../utils/routeByRole';

interface AuthContextValue {
  firebaseUser: any;
  userProfile: UserProfile | null;
  role: string | null;
  loading: boolean;
  isAuthenticated: boolean;
  authError: string | null;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue>({
  firebaseUser: null,
  userProfile: null,
  role: null,
  loading: true,
  isAuthenticated: false,
  authError: null,
  clearAuthError: () => {},
});

export function useAuth() {
  return useContext(AuthContext);
}

// Firebase Auth error codes that mean the stored session can no longer be trusted.
const INVALID_SESSION_CODES = new Set([
  'auth/user-token-expired',
  'auth/invalid-user-token',
  'auth/user-disabled',
  'auth/user-not-found',
  'auth/id-token-revoked',
  'auth/id-token-expired',
  'auth/invalid-credential',
  'auth/requires-recent-login',
]);

const SESSION_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const PROFILE_RETRY_LIMIT = 3;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<any>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    const authInstance = getFirebaseAuth();
    if (!authInstance) {
      console.warn('[AuthContext] Firebase Auth not available yet.');
      setLoading(false);
      return;
    }

    let currentUid: string | null = null;
    let stopProfileListener: (() => void) | null = null;

    const detachProfile = () => {
      if (stopProfileListener) {
        stopProfileListener();
        stopProfileListener = null;
      }
    };

    // Clear all in-memory auth state first (so protected UI disappears immediately),
    // then terminate the Firebase session.
    const rejectSession = async (message: string | null) => {
      detachProfile();
      currentUid = null;
      if (mountedRef.current) {
        setFirebaseUser(null);
        setUserProfile(null);
        setAuthError(message);
        setLoading(false);
      }
      const a = getFirebaseAuth();
      if (a && typeof a.signOut === 'function') {
        try { await a.signOut(); } catch { /* already signed out */ }
      }
    };

    const attachProfile = (user: any, attempt = 0) => {
      const uid: string = user.uid;
      stopProfileListener = subscribeToUserProfile(
        uid,
        (profile, fromCache) => {
          // Ignore events for a user that is no longer the signed-in one.
          if (!mountedRef.current || currentUid !== uid) return;

          // A cached copy may be stale (e.g. the account was deactivated and later
          // reactivated, or its role changed). It may grant access so the app works
          // offline (Firestore rules still check every request server-side), but only a
          // server-confirmed snapshot may REJECT the session; otherwise a stale cache would
          // sign the user out before the current server copy can arrive, on every login.
          const valid = profile !== null && profile.active === true &&
            Object.prototype.hasOwnProperty.call(ROLE_ROUTES, normalizeRole(profile.role) || '') &&
            !(normalizeRole(profile.role) === 'farmer' && profile.farmIds.length === 0);
          if (fromCache && !valid) return;

          if (!profile) {
            void rejectSession('User profile not found. Please contact the administrator.');
            return;
          }
          if (profile.active !== true) {
            void rejectSession('Account is disabled. Please contact the administrator.');
            return;
          }
          const normalizedRole = normalizeRole(profile.role);
          if (!normalizedRole || !Object.prototype.hasOwnProperty.call(ROLE_ROUTES, normalizedRole)) {
            void rejectSession('User role is not configured.');
            return;
          }
          if (normalizedRole === 'farmer' && profile.farmIds.length === 0) {
            void rejectSession('No farm access assigned to this account.');
            return;
          }

          // Live update: role / farm-assignment changes apply immediately.
          setUserProfile(profile);
          setAuthError(null);
          setLoading(false);
        },
        (err) => {
          if (!mountedRef.current || currentUid !== uid) return;
          // Reading one's own profile is always allowed for a valid session, so
          // permission-denied/unavailable right after sign-in is transient: with multi-tab
          // persistence the request can be sent before the new credentials reach the tab
          // that owns the Firestore connection. Hide protected UI and retry briefly; a
          // session that is genuinely invalid keeps failing and is rejected below.
          if ((err?.code === 'permission-denied' || err?.code === 'unavailable') && attempt < PROFILE_RETRY_LIMIT) {
            detachProfile();
            setUserProfile(null);
            setLoading(true);
            window.setTimeout(() => {
              if (mountedRef.current && currentUid === uid) attachProfile(user, attempt + 1);
            }, 750 * (attempt + 1));
            return;
          }
          console.error('[Auth] Profile listener error:', err?.code, err?.message);
          void rejectSession(
            err?.code === 'permission-denied'
              ? 'Access denied. Please sign in again.'
              : 'Failed to load profile. Please try again.',
          );
        },
      );
    };

    const unsubscribe = authInstance.onAuthStateChanged((user: any) => {
      if (!mountedRef.current) return;

      if (!user) {
        // Signed out here or in another tab (Firebase syncs persistence across tabs).
        detachProfile();
        currentUid = null;
        setFirebaseUser(null);
        setUserProfile(null);
        setLoading(false);
        return;
      }

      if (user.uid !== currentUid) {
        // New or different user: never carry over the previous user's profile/role.
        detachProfile();
        currentUid = user.uid;
        setUserProfile(null);
        setAuthError(null);
        setLoading(true);
        setFirebaseUser(user);
        attachProfile(user);
      } else {
        setFirebaseUser(user);
      }
    });

    // Re-validate the stored session with Firebase (detects expired / revoked /
    // disabled accounts) and force reauthentication when it is no longer valid.
    const validateSession = async () => {
      const u = getFirebaseAuth()?.currentUser;
      if (!u) return;
      try {
        await u.getIdToken(true);
      } catch (err: any) {
        if (INVALID_SESSION_CODES.has(err?.code)) {
          await rejectSession('Your session has expired. Please sign in again.');
        }
        // Network errors are ignored: the next check will retry.
      }
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') void validateSession();
    };
    const onPageShow = (e: PageTransitionEvent) => {
      // Restored from the browser back/forward cache: never trust the frozen UI state.
      if (e.persisted) window.location.reload();
    };

    const intervalId = window.setInterval(() => void validateSession(), SESSION_CHECK_INTERVAL_MS);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', validateSession);
    window.addEventListener('pageshow', onPageShow);

    return () => {
      mountedRef.current = false;
      detachProfile();
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', validateSession);
      window.removeEventListener('pageshow', onPageShow);
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    };
  }, []);

  const clearAuthError = () => setAuthError(null);

  const normalizedRole = normalizeRole(userProfile?.role);
  const isAuth = !!firebaseUser && !!userProfile && userProfile.active === true && !!normalizedRole;

  const value: AuthContextValue = {
    firebaseUser,
    userProfile,
    role: normalizedRole,
    loading,
    isAuthenticated: isAuth,
    authError,
    clearAuthError,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
