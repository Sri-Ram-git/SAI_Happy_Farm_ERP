/**
 * Base URL of the SAI Happy Farms backend API (user provisioning, exports, imports).
 *
 * Production builds MUST set VITE_API_URL to the deployed backend. Falling back to
 * localhost in production would make every admin action (creating farmers/farms,
 * supervisors, admins, status changes) silently target the viewer's own machine.
 */
export function getApiBaseUrl(): string {
  const configured = (import.meta.env.VITE_API_URL || import.meta.env.VITE_API_BASE_URL || '').trim();
  if (configured) return configured.replace(/\/+$/, '');
  if (import.meta.env.DEV) return 'http://localhost:3000';
  throw new Error('Server address is not configured for this deployment (VITE_API_URL). Please contact the administrator.');
}
