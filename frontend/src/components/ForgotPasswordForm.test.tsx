import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { I18nextProvider } from 'react-i18next';
import i18n from '../i18n';

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    firebaseUser: null,
    userProfile: null,
    role: null,
    loading: false,
    isAuthenticated: false,
    authError: null,
    clearAuthError: vi.fn(),
  }),
}));

vi.mock('../config/firebase', () => ({
  auth: {
    signInWithEmailAndPassword: vi.fn(),
    signOut: vi.fn(),
  },
  getFirebaseAuth: () => null,
}));

import { LoginForm } from './LoginForm';
import { ForgotPasswordForm } from './ForgotPasswordForm';
import { ManagementLoginPage } from '../pages/management/ManagementLoginPage';
import { ResetPasswordPage } from '../pages/ResetPasswordPage';

describe('Password Reset UI Component Rendering & i18n Tests', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('renders interactive Forgot Password button on Farmer LoginForm in English', () => {
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <LoginForm />
      </I18nextProvider>
    );

    expect(html).toContain('Welcome Back');
    expect(html).toContain('<button type="button" class="forgot-link-btn">Forgot Password?</button>');
    expect(html).toContain('Contact Farm Admin');
  });

  it('renders Farmer LoginForm and ForgotPasswordForm in Telugu when language is switched', async () => {
    await i18n.changeLanguage('te');
    const loginHtml = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <LoginForm />
      </I18nextProvider>
    );
    const resetHtml = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <ForgotPasswordForm onBack={vi.fn()} localized />
      </I18nextProvider>
    );

    expect(loginHtml).toContain('పాస్‌వర్డ్ మర్చిపోయారా?');
    expect(resetHtml).toContain('పాస్‌వర్డ్ రీసెట్ చేయండి');
    expect(resetHtml).toContain('లాగిన్‌కు తిరిగి వెళ్ళండి');
  });

  it('renders ForgotPasswordForm with email input, Send Reset Link button, and Back to Login button', () => {
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <ForgotPasswordForm
          initialEmail="farmer@example.com"
          redirectPath="/login"
          onBack={vi.fn()}
          localized
        />
      </I18nextProvider>
    );

    expect(html).toContain('Reset Password');
    expect(html).toContain('id="reset-email"');
    expect(html).toContain('value="farmer@example.com"');
    expect(html).toContain('Send Reset Link');
    expect(html).toContain('Back to Login');
  });

  it('renders Forgot Password button on ManagementLoginPage alongside Supervisor/Admin tabs', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/management/login']}>
        <ManagementLoginPage />
      </MemoryRouter>
    );

    expect(html).toContain('Supervisor');
    expect(html).toContain('Admin');
    expect(html).toContain('<button type="button" class="forgot-link-btn">Forgot Password?</button>');
    expect(html).toContain('Farmer Login');
  });

  it('renders ResetPasswordPage verifying state initially when mounted with oobCode', () => {
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/reset-password?mode=resetPassword&oobCode=test123']}>
          <Routes>
            <Route path="/reset-password" element={<ResetPasswordPage />} />
          </Routes>
        </MemoryRouter>
      </I18nextProvider>
    );

    expect(html).toContain('Verifying reset link...');
  });
});
