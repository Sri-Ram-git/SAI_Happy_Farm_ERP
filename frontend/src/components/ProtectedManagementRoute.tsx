import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { LoadingScreen } from './LoadingScreen';
import { getRouteForRole } from '../utils/routeByRole';

interface Props {
  allowedRoles: string[];
  children: ReactNode;
}

/**
 * Guards every supervisor/admin route. Evaluated synchronously on each render from
 * the live AuthContext state, so protected content is never rendered for a signed-out
 * session (logout, Back button, expired session, another tab signing out) and a role
 * change made by an admin redirects the user away immediately.
 */
export function ProtectedManagementRoute({ allowedRoles, children }: Props) {
  const { loading, isAuthenticated, role } = useAuth();
  const location = useLocation();

  if (loading) return <LoadingScreen />;

  if (!isAuthenticated || !role) {
    return <Navigate to="/management/login" state={{ from: location }} replace />;
  }

  if (!allowedRoles.includes(role)) {
    // Authenticated but not permitted here: send them to their own home.
    return <Navigate to={getRouteForRole(role)} replace />;
  }

  return <>{children}</>;
}
