import { defineConfig, loadEnv } from 'vite';

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  if (mode === 'production') {
    // A production bundle without a reachable backend URL ships broken admin features
    // (farmer/farm, supervisor and admin creation, status changes, exports, imports).
    const env = loadEnv(mode, process.cwd(), '');
    const apiUrl = (env.VITE_API_URL || env.VITE_API_BASE_URL || '').trim();
    if (!apiUrl) {
      throw new Error('[build] VITE_API_URL must be set to the deployed backend URL for production builds.');
    }
    let url: URL;
    try {
      url = new URL(apiUrl);
    } catch {
      throw new Error(`[build] VITE_API_URL is not a valid URL: ${apiUrl}`);
    }
    if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      throw new Error('[build] VITE_API_URL cannot point to localhost in a production build.');
    }
    if (url.protocol !== 'https:') {
      throw new Error('[build] VITE_API_URL must use https in a production build.');
    }
  }

  return {
    esbuild: {
      drop: mode === 'production' ? ['debugger'] : [],
      // Narrowly eliminate development diagnostic console outputs in production while preserving console.error and console.warn
      pure: mode === 'production' ? ['console.log', 'console.debug', 'console.info'] : [],
    },
  };
});
