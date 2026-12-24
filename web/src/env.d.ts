// Types for import.meta.env (Angular: the environment.ts object). Values come from
// web/.env.local at build time; only VITE_-prefixed names reach the browser.
interface ImportMetaEnv {
  readonly VITE_MAPBOX_TOKEN?: string;
  /** The hosted API's address (e.g. a Lambda Function URL); unset locally, where Vite proxies /api. */
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface Window {
  /** The loaded map, on the dev server only: for the README image script (web/e2e). */
  __map?: import('mapbox-gl').Map;
}
