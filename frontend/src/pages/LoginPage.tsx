import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { getRouteForRole } from '../utils/routeByRole';
import { LoginForm } from '../components/LoginForm';
import { LoadingScreen } from '../components/LoadingScreen';
import { LanguageSelector } from '../components/LanguageSelector';

export function LoginPage() {
  const { t } = useTranslation();
  const { role, loading, isAuthenticated } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (!loading && isAuthenticated && role) {
      navigate(getRouteForRole(role), { replace: true });
    }
  }, [loading, isAuthenticated, role, navigate]);

  if (loading) return <LoadingScreen />;
  if (isAuthenticated && role) return null;

  return (
    <div className="auth-page">
      <div className="auth-container">
        <div className="auth-lang-bar">
          <LanguageSelector />
        </div>
        <div className="brand">
          <img src="/happy_farm_logo.jpg" alt="SAI Happy Farms" className="brand-logo" />
          <h1>{t('app.name')}</h1>
          <p className="brand-subtitle">{t('farmer.title')}</p>
        </div>
        <LoginForm />
      </div>
    </div>
  );
}
