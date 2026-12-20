// Runs before the screenshot script: fails fast, with what to do, if something it needs is
// missing. Checks that the Mapbox token is set without ever printing it.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ENV_LOCAL = fileURLToPath(new URL('../.env.local', import.meta.url));
const APP_URL = 'http://localhost:5173';

export default async function preflight(): Promise<void> {
  // 1. The token: present and public (pk.). Only its shape is checked; the value stays unused.
  let envFile = '';
  try {
    envFile = readFileSync(ENV_LOCAL, 'utf8');
  } catch {
    throw new Error('web/.env.local is missing. Copy web/.env.example and set VITE_MAPBOX_TOKEN.');
  }
  const hasPublicToken = /^VITE_MAPBOX_TOKEN=\s*pk\.\S+/m.test(envFile);
  if (!hasPublicToken) {
    throw new Error('web/.env.local has no VITE_MAPBOX_TOKEN=pk.… line (a public Mapbox token).');
  }

  // 2. Vite, the API behind its proxy, and the database behind the API.
  const health = await fetch(`${APP_URL}/api/health`).then(
    (res) => (res.ok ? res.json() : null),
    () => null,
  );
  if (health?.status !== 'ok') {
    throw new Error(
      `No healthy API at ${APP_URL}/api/health. Start the database and API ` +
        '(cd server && bun run db:up && bun run dev) and Vite (cd web && bun run dev).',
    );
  }

  // 3. ffmpeg, which turns the GIF's frames into demo.gif.
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  } catch {
    throw new Error('ffmpeg is not on PATH; it is needed for demo.gif (macOS: brew install ffmpeg).');
  }
}
