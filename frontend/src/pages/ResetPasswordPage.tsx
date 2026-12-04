import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, CheckCircle2, Eye, EyeOff, KeyRound } from 'lucide-react';
import { LanguageSelector } from '../components/LanguageSelector';
import { confirmPasswordReset, verifyPasswordResetCode } from '../services/authService';
import { getPasswordResetError } from '../utils/firebaseErrors';
import { validateConfirmPassword, validatePassword } from '../utils/validationRules';

function getSafeLoginPath(continueUrl: string | null): string {
  if (!continueUrl) return '/login';
  try {
    const parsed = new URL(continueUrl, window.location.origin);
    if (parsed.origin === window.location.origin && parsed.pathname.startsWith('/management')) {
      return '/management/login';
    }
  } catch {
    // Ignore malformed continueUrl and fall back to farmer login
  }
  return '/login';
}

export function ResetPasswordPage() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const mode = searchParams.get('mode');
  const oobCode = searchParams.get('oobCode') || '';
  const loginPath = getSafeLoginPath(searchParams.get('continueUrl'));

  const [verifying, setVerifying] = useState(true);
  const [linkError, setLinkError] = useState('');
  const [verifiedEmail, setVerifiedEmail] = useState('');

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [completed, setCompleted] = useState(false);
  const inFlightRef = useRef(false);

  useEffect(() => {
    let active = true;

    async function verifyCode() {
      if (!oobCode || (mode && mode !== 'resetPassword')) {
        if (active) {
          setLinkError(t('auth.invalidResetLink'));
          setVerifying(false);
        }
        return;
      }

      try {
        const email = await verifyPasswordResetCode(oobCode);
        if (active) {
          setVerifiedEmail(email);
          setVerifying(false);
        }
      } catch (err: any) {
        console.error('[ResetPasswordPage] Invalid or expired oobCode:', err?.code || 'unknown');
        if (active) {
          const code = err?.code;
          if (code === 'auth/expired-action-code' || code === 'auth/invalid-action-code') {
            setLinkError(t('auth.invalidResetLink'));
          } else {
            setLinkError(getPasswordResetError(code || 'unknown'));
          }
          setVerifying(false);
        }
      }
    }

    verifyCode();
    return () => {
      active = false;
    };
  }, [oobCode, mode, t]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (inFlightRef.current || submitting) return;

    setFormError('');

    const passwordCheck = validatePassword(newPassword);
    if (!passwordCheck.valid) {
      setFormError(
        newPassword.length > 128
          ? passwordCheck.error || t('auth.passwordTooShort')
          : t('auth.passwordTooShort')
      );
      return;
    }

    const confirmCheck = validateConfirmPassword(newPassword, confirmPassword);
    if (!confirmCheck.valid) {
      setFormError(t('auth.passwordsDoNotMatch'));
      return;
    }

    inFlightRef.current = true;
    setSubmitting(true);

    try {
      await confirmPasswordReset(oobCode, newPassword);
      setCompleted(true);
    } catch (err: any) {
      console.error('[ResetPasswordPage] confirmPasswordReset failed:', err?.code || 'unknown');
      const code = err?.code;
      if (code === 'auth/expired-action-code' || code === 'auth/invalid-action-code') {
        setFormError(t('auth.invalidResetLink'));
      } else if (code === 'auth/weak-password') {
        setFormError(t('auth.passwordTooShort'));
      } else if (code === 'auth/too-many-requests') {
        setFormError(t('auth.resetTooManyRequests'));
      } else if (code === 'auth/network-request-failed') {
        setFormError(t('auth.resetNetworkError'));
      } else {
        setFormError(t('auth.resetGenericError'));
      }
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-container">
        <div className="auth-lang-bar">
          <LanguageSelector />
        </div>

        <div className="brand">
          <img src="/happy_farm_logo.jpg" alt="SAI Happy Farms" className="brand-logo" />
          <h1>{t('app.name')}</h1>
          <p className="brand-subtitle">{t('app.farmerSubtitle')}</p>
        </div>

        <div className="auth-card">
          {verifying ? (
            <div className="auth-verifying-state">
              <span className="spinner spinner--green" aria-hidden="true" />
              <p>{t('auth.verifyingResetLink')}</p>
            </div>
          ) : linkError ? (
            <div>
              <div className="auth-card-header">
                <h2>{t('auth.resetPasswordTitle')}</h2>
              </div>
              <div className="alert alert--error" role="alert">
                {linkError}
              </div>
              <Link to={loginPath} className="btn btn--primary btn--full btn--login">
                <ArrowLeft size={16} aria-hidden="true" />
                <span>{t('auth.backToLogin')}</span>
              </Link>
            </div>
          ) : completed ? (
            <div>
              <div className="auth-card-header">
                <h2>{t('auth.newPasswordTitle')}</h2>
              </div>
              <div className="alert alert--success auth-alert-flex" role="status">
                <CheckCircle2 size={18} className="auth-alert-icon" aria-hidden="true" />
                <span>{t('auth.passwordUpdated')}</span>
              </div>
              <Link to={loginPath} className="btn btn--primary btn--full btn--login">
                <ArrowLeft size={16} aria-hidden="true" />
                <span>{t('auth.backToLogin')}</span>
              </Link>
            </div>
          ) : (
            <>
              <div className="auth-card-header">
                <h2>{t('auth.newPasswordTitle')}</h2>
                <p>
                  {verifiedEmail
                    ? t('auth.newPasswordSubtitle', { email: verifiedEmail })
                    : t('auth.newPasswordSubtitleGeneric')}
                </p>
              </div>

              <form onSubmit={handleSubmit} className="auth-form" noValidate>
                <div className="field">
                  <label htmlFor="new-password">{t('auth.newPassword')}</label>
                  <div className="password-wrap">
                    <input
                      id="new-password"
                      type={showNewPassword ? 'text' : 'password'}
                      maxLength={128}
                      value={newPassword}
                      onChange={(e) => {
                        setNewPassword(e.target.value);
                        if (formError) setFormError('');
                      }}
                      placeholder={t('auth.newPasswordPlaceholder')}
                      autoComplete="new-password"
                      disabled={submitting}
                    />
                    <button
                      type="button"
                      className="pw-toggle"
                      onClick={() => setShowNewPassword(!showNewPassword)}
                      tabIndex={-1}
                      aria-label={showNewPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                    >
                      {showNewPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="confirm-new-password">{t('auth.confirmNewPassword')}</label>
                  <div className="password-wrap">
                    <input
                      id="confirm-new-password"
                      type={showConfirmPassword ? 'text' : 'password'}
                      maxLength={128}
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value);
                        if (formError) setFormError('');
                      }}
                      placeholder={t('auth.confirmPasswordPlaceholder')}
                      autoComplete="new-password"
                      disabled={submitting}
                    />
                    <button
                      type="button"
                      className="pw-toggle"
                      onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                      tabIndex={-1}
                      aria-label={showConfirmPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                    >
                      {showConfirmPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  className="btn btn--primary btn--full btn--login"
                  disabled={submitting}
                  aria-busy={submitting}
                >
                  {submitting ? (
                    <span className="spinner" aria-hidden="true" />
                  ) : (
                    <>
                      <KeyRound size={17} aria-hidden="true" />
                      <span>{t('auth.updatePassword')}</span>
                    </>
                  )}
                </button>

                {formError && (
                  <div className="alert alert--error" role="alert" style={{ marginTop: '16px', marginBottom: 0 }}>
                    {formError}
                  </div>
                )}

                <div className="auth-back-row">
                  <Link to={loginPath} className="auth-back-btn">
                    <ArrowLeft size={16} aria-hidden="true" />
                    <span>{t('auth.backToLogin')}</span>
                  </Link>
                </div>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
