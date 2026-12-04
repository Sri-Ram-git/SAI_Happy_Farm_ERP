import { auth, getFirebaseAuth } from '../config/firebase';
import { validateEmail } from '../utils/validationRules';

export interface PasswordResetActionSettings {
  url: string;
  handleCodeInApp: boolean;
}

export async function loginUser(email: string, password: string) {
  console.log('[AuthService] signInWithEmailAndPassword for:', email);
  const result = await auth.signInWithEmailAndPassword(email, password);
  console.log('[AuthService] Auth success, uid:', result.user.uid);
  return result;
}

export async function logoutUser() {
  console.log('[AuthService] Signing out');
  return auth.signOut();
}

/**
 * Triggers Firebase Authentication's built-in password reset email flow.
 * Suppresses `auth/user-not-found` so unregistered emails produce the same
 * response as registered emails (account enumeration protection).
 */
export async function sendPasswordReset(
  email: string,
  redirectPath = '/login',
  authOverride?: { sendPasswordResetEmail: (email: string, settings?: PasswordResetActionSettings) => Promise<void> }
): Promise<void> {
  const emailCheck = validateEmail(email);
  if (!emailCheck.valid) {
    const err: any = new Error(emailCheck.error || 'Enter a valid email address.');
    err.code = 'auth/invalid-email';
    throw err;
  }

  const normalizedEmail = email.trim().toLowerCase();
  const authInstance = authOverride ?? getFirebaseAuth();
  if (!authInstance || typeof authInstance.sendPasswordResetEmail !== 'function') {
    const err: any = new Error('Authentication service is unavailable.');
    err.code = 'auth/internal-error';
    throw err;
  }

  const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  const safePath = redirectPath.startsWith('/') ? redirectPath : '/login';
  const actionCodeSettings: PasswordResetActionSettings | undefined = origin
    ? {
        url: `${origin}${safePath}`,
        handleCodeInApp: false,
      }
    : undefined;

  try {
    await authInstance.sendPasswordResetEmail(normalizedEmail, actionCodeSettings);
  } catch (err: any) {
    // Prevent email enumeration when Firebase Email Enumeration Protection is disabled
    if (err?.code === 'auth/user-not-found') {
      return;
    }
    throw err;
  }
}

/**
 * Verifies a Firebase password reset out-of-band code and returns the associated email.
 */
export async function verifyPasswordResetCode(
  oobCode: string,
  authOverride?: { verifyPasswordResetCode: (code: string) => Promise<string> }
): Promise<string> {
  const cleanCode = oobCode.trim();
  if (!cleanCode) {
    const err: any = new Error('Missing password reset code.');
    err.code = 'auth/invalid-action-code';
    throw err;
  }

  const authInstance = authOverride ?? getFirebaseAuth();
  if (!authInstance || typeof authInstance.verifyPasswordResetCode !== 'function') {
    const err: any = new Error('Authentication service is unavailable.');
    err.code = 'auth/internal-error';
    throw err;
  }

  return authInstance.verifyPasswordResetCode(cleanCode);
}

/**
 * Completes a Firebase password reset using the out-of-band code and new password.
 */
export async function confirmPasswordReset(
  oobCode: string,
  newPassword: string,
  authOverride?: { confirmPasswordReset: (code: string, newPassword: string) => Promise<void> }
): Promise<void> {
  const cleanCode = oobCode.trim();
  if (!cleanCode) {
    const err: any = new Error('Missing password reset code.');
    err.code = 'auth/invalid-action-code';
    throw err;
  }

  const authInstance = authOverride ?? getFirebaseAuth();
  if (!authInstance || typeof authInstance.confirmPasswordReset !== 'function') {
    const err: any = new Error('Authentication service is unavailable.');
    err.code = 'auth/internal-error';
    throw err;
  }

  return authInstance.confirmPasswordReset(cleanCode, newPassword);
}
