/**
 * Checks MAPBOX_STATIC_TOKEN with one small Static Images request, the kind map_snapshot makes.
 * Prints whether Mapbox accepted it, never the token. Used by deploy/set-mapbox-token.sh.
 *   MAPBOX_STATIC_TOKEN=... bun run src/scripts/check-mapbox-token.ts
 */
const token = process.env.MAPBOX_STATIC_TOKEN?.trim() ?? '';
if (!/^(pk|sk)\.[\w.-]+$/.test(token)) {
  console.error('Token rejected: a Mapbox access token starts with pk. (public) or sk. (secret).');
  process.exit(1);
}
if (token.startsWith('sk.')) {
  console.warn('Warning: this is a secret token. A public (pk.) token without URL restrictions is enough for map_snapshot.');
}

// A 64x64 picture of downtown Boston.
const url = `https://api.mapbox.com/styles/v1/mapbox/light-v11/static/-71.0589,42.3601,12/64x64?access_token=${encodeURIComponent(token)}`;
try {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (res.ok && res.headers.get('Content-Type')?.startsWith('image/png')) {
    console.log('OK: Mapbox accepted the token for the Static Images API.');
    process.exit(0);
  }
  const body = (await res.json().catch(() => null)) as { message?: string } | null;
  const message = (body?.message ?? '').split(token).join('****');
  console.error(`Mapbox refused the token (HTTP ${res.status})${message ? `: ${message}` : ''}.`);
  if (res.status === 403) {
    console.error('A token restricted to certain URLs fails here: the server sends no page address. Use one without URL restrictions.');
  }
} catch {
  console.error('Could not reach Mapbox to check the token.');
}
process.exit(1);
