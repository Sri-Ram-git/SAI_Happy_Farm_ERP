import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { getRouteForRole } from '../utils/routeByRole';
import { LoadingScreen } from './LoadingScreen';

interface Props {
  allowedRole: string;
  children: React.ReactNode;
}

export function ProtectedRoute({ allowedRole, children }: Props) {
  const { role, loading, isAuthenticated } = useAuth();
  const location = useLocation();

  if (loading) {
    return <LoadingScreen />;
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (role !== allowedRole) {
    const dest = getRouteForRole(role || '');
    return <Navigate to={dest} replace />;
  }
  return <>{children}</>;
}
