// Vite: dev server and production build (the role the Angular CLI's `ng serve` / `ng build` play).
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    react(), // JSX/TSX transform and Fast Refresh (edits update the page without losing state)
    tailwindcss(), // Tailwind v4: scans the source for class names; no tailwind.config file needed
  ],
  server: {
    port: 5173,
    strictPort: true, // fail if 5173 is taken instead of silently picking another port
    // Like Angular's proxy.conf.json: the browser calls /api on the Vite origin and Vite
    // forwards it to the Bun API, so there is one origin and no CORS. 127.0.0.1 rather than
    // "localhost", which can resolve to IPv6 ::1 where the API is not listening.
    proxy: {
      '/api': 'http://127.0.0.1:4001',
    },
  },
});
