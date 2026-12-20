// A full-size Mapbox GL map. React owns the <div>; Mapbox owns everything drawn inside it.
// Children (layer components) get the map through MapContext once it has loaded.
import mapboxgl from 'mapbox-gl';
import 'mapbox-gl/dist/mapbox-gl.css';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { MapContext, markMapRemoved } from '../map/MapContext.ts';

const BOSTON_CENTER: [number, number] = [-71.0589, 42.3601]; // [lng, lat], GeoJSON order
const BOSTON_ZOOM = 12;
// A muted basemap so the street and parcel overlays stand out.
const STYLE_URL = 'mapbox://styles/mapbox/light-v11';

/** Exactly one of these at a time; TypeScript narrows on `kind`. */
type MapStatus = { kind: 'loading' } | { kind: 'ready' } | { kind: 'error'; message: string };

type MapViewProps = {
  accessToken: string;
  /** Layer components, rendered once the map has loaded (Angular: <ng-content>). */
  children?: ReactNode;
};

export function MapView({ accessToken, children }: MapViewProps) {
  // Angular: @ViewChild('map') el. Filled in by React once the <div> is on the page.
  const containerRef = useRef<HTMLDivElement>(null);
  // Angular: status = signal<MapStatus>(...). Calling setStatus re-renders this component.
  const [status, setStatus] = useState<MapStatus>({ kind: 'loading' });
  // The loaded map, shared with children through MapContext. State, not a ref: setting it
  // must re-render so the children receive it.
  const [map, setMap] = useState<mapboxgl.Map | null>(null);

  // Angular: ngAfterViewInit (create) + ngOnDestroy (the returned cleanup), in one place.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const instance = new mapboxgl.Map({
      container,
      accessToken,
      style: STYLE_URL,
      center: BOSTON_CENTER,
      zoom: BOSTON_ZOOM,
    });
    instance.addControl(new mapboxgl.NavigationControl(), 'top-right');
    instance.addControl(new mapboxgl.ScaleControl({ unit: 'metric' }), 'bottom-left');

    let loaded = false;
    instance.on('load', () => {
      loaded = true;
      setStatus({ kind: 'ready' });
      setMap(instance);
      // Dev server only (Vite drops this from production builds): lets the README image
      // script (web/e2e/screenshots.docs.ts) wait for tiles and find parcels on screen.
      if (import.meta.env.DEV) window.__map = instance;
    });
    instance.on('error', (event) => {
      // After the first load, errors are usually one missing tile: log them, keep the map.
      if (loaded) {
        console.warn('Mapbox:', event.error.message);
        return;
      }
      const httpStatus = 'status' in event.error ? event.error.status : undefined;
      setStatus({
        kind: 'error',
        message:
          httpStatus === 401 || httpStatus === 403
            ? 'Mapbox rejected the access token. Check VITE_MAPBOX_TOKEN in web/.env.local.'
            : `The map could not load: ${event.error.message}`,
      });
    });

    // Cleanup: runs on unmount, and before the effect re-runs if accessToken changes.
    // In development StrictMode mounts twice, so without this there would be two maps.
    return () => {
      markMapRemoved(instance); // layer cleanups that run after this skip the dead map
      if (import.meta.env.DEV && window.__map === instance) delete window.__map;
      setMap(null);
      instance.remove();
    };
  }, [accessToken]); // re-run only when the token changes (in practice: once)

  return (
    <div className="relative h-full w-full">
      {/* Sized with h-full/w-full, not absolute inset-0: Mapbox adds .mapboxgl-map to this div,
          and that rule (position: relative) is not in a cascade layer, so it beats Tailwind's
          layered utilities and would cancel `absolute`, leaving the div 0 px tall. */}
      <div ref={containerRef} className="h-full w-full" />
      {/* React 19: a context object is its own provider (before: <MapContext.Provider>). */}
      {map && <MapContext value={map}>{children}</MapContext>}
      {status.kind === 'loading' && <MapOverlay>Loading map…</MapOverlay>}
      {status.kind === 'error' && <MapOverlay tone="error">{status.message}</MapOverlay>}
    </div>
  );
}

type MapOverlayProps = {
  tone?: 'info' | 'error';
  children: ReactNode; // Angular: <ng-content> (content projection)
};

/** A message centered over the map. */
function MapOverlay({ tone = 'info', children }: MapOverlayProps) {
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4">
      <p
        role={tone === 'error' ? 'alert' : 'status'}
        className={`max-w-sm rounded-md px-4 py-2 text-sm shadow ${
          tone === 'error' ? 'bg-red-50 text-red-800' : 'bg-white/90 text-slate-700'
        }`}
      >
        {children}
      </p>
    </div>
  );
}
