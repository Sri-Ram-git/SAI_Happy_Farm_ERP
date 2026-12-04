import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, CheckCircle2, Mail } from 'lucide-react';
import { sendPasswordReset } from '../services/authService';
import { validateEmail } from '../utils/validationRules';
import { getPasswordResetError } from '../utils/firebaseErrors';

export interface ForgotPasswordFormProps {
  initialEmail?: string;
  redirectPath?: string;
  onBack: () => void;
  localized?: boolean;
  onSubmitReset?: (email: string, redirectPath: string) => Promise<void>;
}

const ENGLISH_COPY = {
  title: 'Reset Password',
  subtitle: "Enter your registered email address and we'll send you a password reset link.",
  emailLabel: 'Email Address',
  emailPlaceholder: 'you@example.com',
  sendButton: 'Send Reset Link',
  sendingButton: 'Sending...',
  backToLogin: 'Back to Login',
  emailRequired: 'Email address is required.',
  invalidEmail: 'Enter a valid email address.',
  successMessage:
    'If an account exists for that email address, a password reset link has been sent. Please check your inbox and spam folder.',
  tooManyRequests: 'Too many attempts. Try again later.',
  networkError: 'No internet connection.',
  genericError: 'Unable to complete password reset. Please try again.',
};

export function ForgotPasswordForm({
  initialEmail = '',
  redirectPath = '/login',
  onBack,
  localized = true,
  onSubmitReset = sendPasswordReset,
}: ForgotPasswordFormProps) {
  const { t } = useTranslation();
  const [email, setEmail] = useState(initialEmail);
  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const inFlightRef = useRef(false);

  const label = (key: string, fallback: string) => (localized ? t(key, fallback) : fallback);

  const mapResetError = (code?: string): string => {
    switch (code) {
      case 'auth/invalid-email':
        return label('auth.invalidEmail', ENGLISH_COPY.invalidEmail);
      case 'auth/too-many-requests':
        return label('auth.resetTooManyRequests', ENGLISH_COPY.tooManyRequests);
      case 'auth/network-request-failed':
        return label('auth.resetNetworkError', ENGLISH_COPY.networkError);
      default:
        return localized
          ? label('auth.resetGenericError', ENGLISH_COPY.genericError)
          : getPasswordResetError(code || 'unknown');
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (inFlightRef.current || submitting) return;

    setError('');
    setSuccessMessage('');

    const trimmed = email.trim();
    if (!trimmed) {
      setError(label('auth.emailRequired', ENGLISH_COPY.emailRequired));
      return;
    }

    const emailCheck = validateEmail(trimmed);
    if (!emailCheck.valid) {
      setError(label('auth.invalidEmail', ENGLISH_COPY.invalidEmail));
      return;
    }

    inFlightRef.current = true;
    setSubmitting(true);

    try {
      await onSubmitReset(trimmed, redirectPath);
      setSuccessMessage(label('auth.resetEmailSent', ENGLISH_COPY.successMessage));
    } catch (err: any) {
      console.error('[ForgotPasswordForm] Reset request failed:', err?.code || 'unknown');
      setError(mapResetError(err?.code));
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-card">
      <div className="auth-card-header">
        <h2>{label('auth.resetPasswordTitle', ENGLISH_COPY.title)}</h2>
        <p>{label('auth.resetPasswordSubtitle', ENGLISH_COPY.subtitle)}</p>
      </div>

      <form onSubmit={handleSubmit} className="auth-form" noValidate>
        <div className="field">
          <label htmlFor="reset-email">{label('auth.emailAddress', ENGLISH_COPY.emailLabel)}</label>
          <input
            id="reset-email"
            type="email"
            maxLength={254}
            className={error ? 'input--error' : ''}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (error) setError('');
              if (successMessage) setSuccessMessage('');
            }}
            placeholder={label('auth.emailPlaceholder', ENGLISH_COPY.emailPlaceholder)}
            autoComplete="email"
            disabled={submitting}
            aria-invalid={Boolean(error)}
          />
        </div>

        <button
          type="submit"
          className="btn btn--primary btn--full btn--login"
          disabled={submitting}
          aria-busy={submitting}
        >
          {submitting ? (
            <>
              <span className="spinner" aria-hidden="true" />
              <span>{label('auth.sendingResetLink', ENGLISH_COPY.sendingButton)}</span>
            </>
          ) : (
            <>
              <Mail size={17} aria-hidden="true" />
              <span>{label('auth.sendResetLink', ENGLISH_COPY.sendButton)}</span>
            </>
          )}
        </button>

        {error && (
          <div className="alert alert--error" role="alert" style={{ marginTop: '16px', marginBottom: 0 }}>
            {error}
          </div>
        )}

        {successMessage && (
          <div className="alert alert--success auth-alert-flex" role="status" style={{ marginTop: '16px', marginBottom: 0 }}>
            <CheckCircle2 size={18} className="auth-alert-icon" aria-hidden="true" />
            <span>{successMessage}</span>
          </div>
        )}

        <div className="auth-back-row">
          <button
            type="button"
            className="auth-back-btn"
            onClick={onBack}
            disabled={submitting}
          >
            <ArrowLeft size={16} aria-hidden="true" />
            <span>{label('auth.backToLogin', ENGLISH_COPY.backToLogin)}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
