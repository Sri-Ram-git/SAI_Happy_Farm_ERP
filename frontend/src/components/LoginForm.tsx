import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, EyeOff } from 'lucide-react';
import { loginUser } from '../services/authService';
import { useAuth } from '../context/AuthContext';
import { getFriendlyError } from '../utils/firebaseErrors';
import { ForgotPasswordForm } from './ForgotPasswordForm';

export function LoginForm() {
  const { t } = useTranslation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const { authError, clearAuthError } = useAuth();

  if (showForgotPassword) {
    return (
      <ForgotPasswordForm
        initialEmail={email}
        redirectPath="/login"
        localized
        onBack={() => {
          setShowForgotPassword(false);
          setLoginError('');
          clearAuthError();
        }}
      />
    );
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLoginError('');
    clearAuthError();
    setSubmitting(true);

    try {
      console.log('[LoginForm] Signing in...');
      await loginUser(email, password);
      console.log('[LoginForm] Auth success — AuthContext will handle profile + redirect');
    } catch (err: any) {
      console.error('[LoginForm] Auth failed:', err.code);
      setLoginError(getFriendlyError(err.code || 'unknown'));
    } finally {
      setSubmitting(false);
    }
  };

  const displayError = loginError || authError;

  return (
    <div className="auth-card">
      <div className="auth-card-header">
        <h2>{t('auth.welcomeBack')}</h2>
        <p>{t('auth.farmerSignInSubtitle')}</p>
      </div>
      <form onSubmit={handleSubmit} className="auth-form">
        <div className="field">
          <label htmlFor="email">{t('auth.emailAddress')}</label>
          <input
            id="email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={t('auth.emailPlaceholder')}
            required
            autoComplete="email"
            disabled={submitting}
          />
        </div>

        <div className="field">
          <label htmlFor="password">{t('auth.password')}</label>
          <div className="password-wrap">
            <input
              id="password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t('auth.passwordPlaceholder')}
              required
              autoComplete="current-password"
              disabled={submitting}
            />
            <button
              type="button"
              className="pw-toggle"
              onClick={() => setShowPassword(!showPassword)}
              tabIndex={-1}
              aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
            >
              {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
        </div>

        <div className="auth-card-footer-info auth-card-footer-row">
          <button
            type="button"
            className="forgot-link-btn"
            onClick={() => {
              setLoginError('');
              clearAuthError();
              setShowForgotPassword(true);
            }}
            disabled={submitting}
          >
            {t('auth.forgotPassword')}
          </button>
          <span className="contact-admin">{t('auth.contactAdmin')}</span>
        </div>

        <button
          type="submit"
          className="btn btn--primary btn--full btn--login"
          disabled={submitting}
        >
          {submitting ? <span className="spinner" /> : t('auth.loginButton').toUpperCase()}
        </button>

        {displayError && <div className="alert alert--error" style={{ marginTop: '16px' }}>{displayError}</div>}
      </form>
    </div>
  );
}
