// The root component. A React component is a function that returns JSX; React calls it
// whenever it needs to render (Angular: a @Component class whose template is re-checked).
import { lazy, Suspense, useState } from 'react';
import type { StreetSummary } from './api/types.ts';
import { Header } from './components/Header.tsx';
import { MapErrorBoundary } from './components/MapErrorBoundary.tsx';
import { ParcelDetailsCard } from './components/ParcelDetailsCard.tsx';
import { ParcelsPanel } from './components/ParcelsPanel.tsx';
import { SelectedStreetCard } from './components/SelectedStreetCard.tsx';
import { StreetSearch } from './components/StreetSearch.tsx';
import { UtilitiesPanel } from './components/UtilitiesPanel.tsx';
import { UtilityDetailsCard } from './components/UtilityDetailsCard.tsx';
import { dataOf } from './hooks/useApiQuery.ts';
import { useDebouncedValue } from './hooks/useDebouncedValue.ts';
import { useParcel } from './hooks/useParcel.ts';
import { PARCEL_DISTANCE, useParcelsNearStreet } from './hooks/useParcelsNearStreet.ts';
import { useStreetGeometry } from './hooks/useStreetGeometry.ts';
import { UTILITY_DISTANCE_INITIAL, useUtilitiesNearStreet } from './hooks/useUtilitiesNearStreet.ts';
import { parcelRampMaxM } from './map/layerStyle.ts';
import { MapClicks, type MapPick } from './map/MapClicks.tsx';
import { ParcelLayer } from './map/ParcelLayer.tsx';
import { StreetLayer } from './map/StreetLayer.tsx';
import { UtilityLayer } from './map/UtilityLayer.tsx';
import { clearMapLink, readMapLink } from './mapLink.ts';

// Code-split: MapView is the only module that loads mapbox-gl (about 1.6 MB minified), so
// importing it dynamically moves Mapbox into its own chunk. The page, panel and search box
// render from the small main bundle while the map downloads. lazy() wants a module with a
// default export, so the named export is re-wrapped. Never import MapView statically
// anywhere else: one static import puts it, and Mapbox, back into the main bundle.
const MapView = lazy(() => import('./components/MapView.tsx').then((m) => ({ default: m.MapView })));

// Read once at startup. Vite replaces import.meta.env.* with the values from web/.env.local.
const mapboxToken = import.meta.env.VITE_MAPBOX_TOKEN?.trim();

/** How long the slider must rest before parcels are requested. */
const DISTANCE_DEBOUNCE_MS = 300;

// A link such as ?street=504&radius=50 (from the MCP server's map_link tool) opens the page at that
// street. Read once, when the page loads.
const initialLink = readMapLink(window.location.search);

export function App() {
  // "Lifted" state: the search panel sets it and the map reads it, so it lives in their
  // common parent. Angular would often put this in a shared service.
  const [pickedStreet, setPickedStreet] = useState<StreetSummary | null>(null);
  // A street opened from a link is known only by its id until its geometry arrives.
  const [linkedStreetId, setLinkedStreetId] = useState<number | null>(initialLink?.streetId ?? null);
  const streetId = pickedStreet?.streetId ?? linkedStreetId;
  // Re-fetches whenever the selected street changes; idle when none is selected.
  const streetGeometry = useStreetGeometry(streetId);
  const streetData = dataOf(streetGeometry); // previous street stays drawn while the next loads
  // The street's summary: from the search, or for a linked street from its geometry response.
  const selectedStreet =
    pickedStreet ?? (streetData && streetData.street.streetId === streetId ? streetData.street : null);

  // The slider's value moves on every input event; requests follow the debounced copy.
  const [distanceM, setDistanceM] = useState<number>(initialLink?.radiusM ?? PARCEL_DISTANCE.initial);
  const debouncedDistanceM = useDebouncedValue(distanceM, DISTANCE_DEBOUNCE_MS);
  const parcels = useParcelsNearStreet(selectedStreet?.streetId ?? null, debouncedDistanceM);
  const parcelsData = dataOf(parcels);

  // Utilities are fetched only while the layer is on: a null streetId keeps the query idle.
  const [utilitiesOn, setUtilitiesOn] = useState(false);
  const [utilityDistanceM, setUtilityDistanceM] = useState<number>(UTILITY_DISTANCE_INITIAL);
  const utilities = useUtilitiesNearStreet(utilitiesOn ? (selectedStreet?.streetId ?? null) : null, utilityDistanceM);
  const utilitiesData = dataOf(utilities);

  // One selection for the whole map, a parcel or a utility, set by MapClicks. Only ids are
  // state. The selected item itself is derived from the current response, so one that falls
  // out of range (a smaller distance, the utilities layer switched off) disappears from the
  // card and the map by itself: no effect has to notice and clear it.
  const [selection, setSelection] = useState<MapPick | null>(null);
  const selectedParcelId = selection?.kind === 'parcel' ? selection.parcelId : null;
  const selectedOsmId = selection?.kind === 'utility' ? selection.osmId : null;
  const selectedParcel =
    parcelsData?.features.find((f) => f.properties.parcelId === selectedParcelId)?.properties ?? null;
  const selectedUtility = utilitiesData?.features.find((f) => f.properties.osmId === selectedOsmId)?.properties ?? null;
  const parcelDetail = useParcel(selectedParcel?.parcelId ?? null);

  // A new street (or none) means new parcels and utilities: reset the selection here, in the
  // event handler that causes the change, rather than in a useEffect watching the street.
  // Picking or clearing a street also leaves the link behind.
  function selectStreet(street: StreetSummary | null) {
    setPickedStreet(street);
    setLinkedStreetId(null);
    setSelection(null);
    clearMapLink();
  }

  return (
    // Full-screen column: fixed-height header on top, the map fills the rest.
    <div className="flex h-screen flex-col">
      <Header title="Boston Site GIS" />
      {/* flex-1: take the remaining height. min-h-0: a flex item defaults to min-height: auto
          (its content height), which can stop it shrinking; 0 lets the column decide. */}
      <main className="relative min-h-0 flex-1">
        {/* Angular: @if (token) { <app-map-view …/> } @else { … } */}
        {mapboxToken ? (
          // Layers are children of the map: they get the map instance through MapContext.
          // Suspense shows the fallback while the chunk downloads (Angular: @defer with
          // @loading). The boundary catches a failed download (Angular: @defer's @error).
          <MapErrorBoundary>
            <Suspense fallback={<MapLoading />}>
              <MapView accessToken={mapboxToken}>
                {parcelsData && (
                  <ParcelLayer
                    data={parcelsData}
                    rampMaxM={parcelRampMaxM(parcelsData)}
                    selectedParcelId={selectedParcel?.parcelId ?? null}
                  />
                )}
                {streetData && <StreetLayer data={streetData} />}
                {utilitiesData && (
                  <UtilityLayer data={utilitiesData} selectedOsmId={selectedUtility?.osmId ?? null} />
                )}
                <MapClicks onPick={setSelection} />
              </MapView>
            </Suspense>
          </MapErrorBoundary>
        ) : (
          <MissingToken />
        )}

        {/* Floating panel over the map's top-left corner (Mapbox's zoom buttons are top-right). */}
        {/* max-h + overflow: with every card open, the panel scrolls instead of running off-screen. */}
        <aside className="absolute top-3 left-3 z-10 flex max-h-[calc(100%-1.5rem)] w-80 max-w-[calc(100%-1.5rem)] flex-col gap-2 overflow-y-auto">
          <StreetSearch
            selectedStreetId={selectedStreet?.streetId ?? null}
            onSelect={selectStreet}
          />
          {linkedStreetId !== null && !selectedStreet && (
            <LinkedStreetStatus
              streetId={linkedStreetId}
              error={streetGeometry.status === 'error' ? streetGeometry.message : null}
              onDismiss={() => selectStreet(null)}
            />
          )}
          {selectedStreet && (
            <SelectedStreetCard
              street={selectedStreet}
              loading={streetGeometry.status === 'loading'}
              error={streetGeometry.status === 'error' ? streetGeometry.message : null}
              onClear={() => selectStreet(null)}
            >
              <ParcelsPanel
                distanceM={distanceM}
                onDistanceChange={setDistanceM} // a state setter is just a function: pass it as the callback
                count={parcelsData?.features.length ?? null}
                // Still waiting for the debounce counts as loading too: the count is stale.
                loading={parcels.status === 'loading' || distanceM !== debouncedDistanceM}
                error={parcels.status === 'error' ? parcels.message : null}
                rampMaxM={parcelsData && parcelsData.features.length > 0 ? parcelRampMaxM(parcelsData) : null}
              />
              <div className="mt-2 border-t border-slate-100 pt-2">
                <UtilitiesPanel
                  enabled={utilitiesOn}
                  onEnabledChange={setUtilitiesOn}
                  distanceM={utilityDistanceM}
                  onDistanceChange={setUtilityDistanceM}
                  utilities={utilitiesData?.features.map((f) => f.properties) ?? null}
                  loading={utilities.status === 'loading'}
                  error={utilities.status === 'error' ? utilities.message : null}
                />
              </div>
            </SelectedStreetCard>
          )}
          {selectedParcel && (
            <ParcelDetailsCard
              parcel={selectedParcel}
              detail={parcelDetail}
              onClose={() => setSelection(null)}
            />
          )}
          {selectedUtility && <UtilityDetailsCard utility={selectedUtility} onClose={() => setSelection(null)} />}
        </aside>
      </main>
    </div>
  );
}

/** While a street from a link loads, or why it couldn't be opened. */
function LinkedStreetStatus({ streetId, error, onDismiss }: { streetId: number; error: string | null; onDismiss: () => void }) {
  return (
    <div className="flex items-start justify-between gap-2 rounded-lg bg-white px-3 py-2 text-sm shadow-md">
      {error ? (
        <p role="alert" className="text-red-700">
          Couldn't open street {streetId} from the link: {error}
        </p>
      ) : (
        <p role="status" className="text-slate-600">
          Opening street {streetId}…
        </p>
      )}
      {error && (
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 rounded px-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          aria-label="Dismiss"
        >
          ×
        </button>
      )}
    </div>
  );
}

/** Shown while the map's code downloads; MapView then shows its own "Loading map…" until
 *  the style and tiles arrive, in the same place, so the two read as one loading state. */
function MapLoading() {
  return (
    <div className="flex h-full items-center justify-center bg-slate-100 p-4">
      <p role="status" className="rounded-md bg-white/90 px-4 py-2 text-sm text-slate-700 shadow">
        Loading map…
      </p>
    </div>
  );
}

function MissingToken() {
  return (
    <div className="flex h-full items-center justify-center bg-slate-100 p-4">
      <p role="alert" className="max-w-md text-sm text-slate-700">
        No Mapbox token. Copy <code>web/.env.example</code> to <code>web/.env.local</code>, set{' '}
        <code>VITE_MAPBOX_TOKEN</code> to your public token (it starts with <code>pk.</code>), and
        restart <code>bun run dev</code>.
      </p>
    </div>
  );
}
