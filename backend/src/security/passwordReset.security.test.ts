import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  sendPasswordReset,
  verifyPasswordResetCode,
  confirmPasswordReset,
} from '../../../frontend/src/services/authService';
import { getFriendlyError, getPasswordResetError } from '../../../frontend/src/utils/firebaseErrors';
import { validateEmail, validatePassword, validateConfirmPassword } from '../../../frontend/src/utils/validationRules';

describe('Password Reset Security, Validation & Firebase SDK Tests', () => {
  const originalWindow = (globalThis as any).window;

  beforeEach(() => {
    (globalThis as any).window = {
      location: { origin: 'https://happy-farm-erp-frontend.vercel.app' },
    };
  });

  afterEach(() => {
    (globalThis as any).window = originalWindow;
  });

  describe('1. Email & Password Validation', () => {
    it('rejects empty email submissions', () => {
      expect(validateEmail('')).toEqual({ valid: false, error: 'Email address is required.' });
      expect(validateEmail('   ')).toEqual({ valid: false, error: 'Email address is required.' });
    });

    it('rejects invalid email formats', () => {
      for (const bad of ['farmer', 'farmer@', '@example.com', 'a..b@example.com', 'farmer@domain']) {
        const res = validateEmail(bad);
        expect(res.valid, `Expected "${bad}" to be invalid`).toBe(false);
      }
    });

    it('accepts valid email formats', () => {
      expect(validateEmail('farmer.one@saihappyfarms.com').valid).toBe(true);
    });

    it('enforces minimum 8-character password policy and confirmation match', () => {
      expect(validatePassword('1234567').valid).toBe(false);
      expect(validatePassword('StrongPass123').valid).toBe(true);
      expect(validateConfirmPassword('StrongPass123', 'Mismatch123').valid).toBe(false);
      expect(validateConfirmPassword('StrongPass123', 'StrongPass123').valid).toBe(true);
    });
  });

  describe('2. sendPasswordReset with Firebase Auth & ActionCodeSettings', () => {
    it('normalizes email and passes ActionCodeSettings to Firebase sendPasswordResetEmail', async () => {
      const sendPasswordResetEmail = vi.fn().mockResolvedValue(undefined);

      await sendPasswordReset('  Farmer.One@Example.COM  ', '/login', { sendPasswordResetEmail });

      expect(sendPasswordResetEmail).toHaveBeenCalledTimes(1);
      expect(sendPasswordResetEmail).toHaveBeenCalledWith('farmer.one@example.com', {
        url: 'https://happy-farm-erp-frontend.vercel.app/login',
        handleCodeInApp: false,
      });
    });

    it('uses /management/login as continue URL when triggered from Management portal', async () => {
      const sendPasswordResetEmail = vi.fn().mockResolvedValue(undefined);

      await sendPasswordReset('admin@example.com', '/management/login', { sendPasswordResetEmail });

      expect(sendPasswordResetEmail).toHaveBeenCalledWith('admin@example.com', {
        url: 'https://happy-farm-erp-frontend.vercel.app/management/login',
        handleCodeInApp: false,
      });
    });

    it('rejects empty or invalid email before calling Firebase SDK', async () => {
      const sendPasswordResetEmail = vi.fn();

      await expect(sendPasswordReset('', '/login', { sendPasswordResetEmail })).rejects.toMatchObject({
        code: 'auth/invalid-email',
      });
      await expect(sendPasswordReset('not-an-email', '/login', { sendPasswordResetEmail })).rejects.toMatchObject({
        code: 'auth/invalid-email',
      });
      expect(sendPasswordResetEmail).not.toHaveBeenCalled();
    });

    it('suppresses auth/user-not-found to prevent account enumeration', async () => {
      const err: any = new Error('User not found');
      err.code = 'auth/user-not-found';
      const sendPasswordResetEmail = vi.fn().mockRejectedValue(err);

      await expect(
        sendPasswordReset('unregistered@example.com', '/login', { sendPasswordResetEmail })
      ).resolves.toBeUndefined();
      expect(sendPasswordResetEmail).toHaveBeenCalledTimes(1);
    });

    it('propagates rate-limit and network errors for safe UI feedback', async () => {
      const err: any = new Error('Too many requests');
      err.code = 'auth/too-many-requests';
      const sendPasswordResetEmail = vi.fn().mockRejectedValue(err);

      await expect(
        sendPasswordReset('farmer@example.com', '/login', { sendPasswordResetEmail })
      ).rejects.toMatchObject({ code: 'auth/too-many-requests' });
    });
  });

  describe('3. Action Code Verification & Confirmation', () => {
    it('rejects empty oobCode with auth/invalid-action-code', async () => {
      const verifyMock = vi.fn();
      const confirmMock = vi.fn();

      await expect(verifyPasswordResetCode('   ', { verifyPasswordResetCode: verifyMock })).rejects.toMatchObject({
        code: 'auth/invalid-action-code',
      });
      await expect(
        confirmPasswordReset('', 'NewPassword123', { confirmPasswordReset: confirmMock })
      ).rejects.toMatchObject({
        code: 'auth/invalid-action-code',
      });
      expect(verifyMock).not.toHaveBeenCalled();
      expect(confirmMock).not.toHaveBeenCalled();
    });

    it('calls Firebase verifyPasswordResetCode and confirmPasswordReset with trimmed code', async () => {
      const verifyMock = vi.fn().mockResolvedValue('farmer@example.com');
      const confirmMock = vi.fn().mockResolvedValue(undefined);

      const email = await verifyPasswordResetCode('  test-oob-code  ', { verifyPasswordResetCode: verifyMock });
      expect(email).toBe('farmer@example.com');
      expect(verifyMock).toHaveBeenCalledWith('test-oob-code');

      await confirmPasswordReset('  test-oob-code  ', 'NewSecurePass123', { confirmPasswordReset: confirmMock });
      expect(confirmMock).toHaveBeenCalledWith('test-oob-code', 'NewSecurePass123');
    });
  });

  describe('4. Safe Error Mapping & Anti-Leakage', () => {
    it('maps expired and invalid action codes cleanly without leaking internal error codes', () => {
      const expired = getPasswordResetError('auth/expired-action-code');
      const invalid = getPasswordResetError('auth/invalid-action-code');
      const unknown = getPasswordResetError('auth/internal-error');

      expect(expired).toContain('expired');
      expect(invalid).toContain('invalid');
      expect(unknown).toBe('Unable to complete password reset. Please try again.');
      expect(unknown).not.toContain('auth/');
    });

    it('preserves existing login getFriendlyError contract', () => {
      expect(getFriendlyError('auth/user-not-found')).toBe('Invalid email or password.');
      expect(getFriendlyError('auth/internal-error')).toBe('An unexpected error occurred. Please try again.');
    });
  });

  describe('5. UI Wiring & Multilingual Translation Completeness', () => {
    it('Farmer LoginForm replaces static span with interactive Forgot Password button and ForgotPasswordForm', () => {
      const loginFormPath = path.resolve(__dirname, '../../../frontend/src/components/LoginForm.tsx');
      const src = fs.readFileSync(loginFormPath, 'utf-8');

      expect(src).toContain('ForgotPasswordForm');
      expect(src).toContain('setShowForgotPassword(true)');
      expect(src).not.toContain('<span className="forgot-link">');
    });

    it('ManagementLoginPage includes Forgot Password trigger and ForgotPasswordForm', () => {
      const mgmtLoginPath = path.resolve(__dirname, '../../../frontend/src/pages/management/ManagementLoginPage.tsx');
      const src = fs.readFileSync(mgmtLoginPath, 'utf-8');

      expect(src).toContain('ForgotPasswordForm');
      expect(src).toContain('setShowForgotPassword(true)');
      expect(src).toContain('redirectPath="/management/login"');
    });

    it('App.tsx registers public /reset-password route', () => {
      const appPath = path.resolve(__dirname, '../../../frontend/src/App.tsx');
      const src = fs.readFileSync(appPath, 'utf-8');
      expect(src).toContain('path="/reset-password"');
      expect(src).toContain('ResetPasswordPage');
    });

    it.each(['en.json', 'hi.json', 'te.json', 'ta.json', 'kn.json'])(
      'i18n locale %s parses cleanly and contains all password reset keys',
      (localeFile) => {
        const localePath = path.resolve(__dirname, `../../../frontend/src/i18n/${localeFile}`);
        const data = JSON.parse(fs.readFileSync(localePath, 'utf-8'));

        const requiredKeys = [
          'forgotPassword',
          'resetPasswordTitle',
          'resetPasswordSubtitle',
          'sendResetLink',
          'sendingResetLink',
          'resetEmailSent',
          'backToLogin',
          'emailRequired',
          'invalidEmail',
          'newPasswordTitle',
          'newPassword',
          'confirmNewPassword',
          'updatePassword',
          'passwordUpdated',
          'invalidResetLink',
          'passwordTooShort',
          'passwordsDoNotMatch',
        ];

        for (const key of requiredKeys) {
          expect(typeof data.auth?.[key], `Missing auth.${key} in ${localeFile}`).toBe('string');
          expect(data.auth[key].length, `Empty auth.${key} in ${localeFile}`).toBeGreaterThan(0);
        }
      }
    );
  });
});
