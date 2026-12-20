// Shares the Mapbox map with the layer components inside <MapView> (Angular: an
// InjectionToken provided by MapView and inject()-ed by its children).
import type { Map as MapboxMap } from 'mapbox-gl';
import { createContext, useContext } from 'react';

/** null until the map has loaded; MapView renders its children only once it is set. */
export const MapContext = createContext<MapboxMap | null>(null);

/** The map from the nearest <MapView> (Angular: inject(MAP)). */
export function useMap(): MapboxMap {
  const map = useContext(MapContext);
  if (!map) throw new Error('useMap() must be called inside <MapView> after the map has loaded');
  return map;
}

// Maps that MapView has removed. A layer's cleanup can run after its map is gone (React
// runs a parent's cleanup before its children's), and calling into a removed map throws.
const removedMaps = new WeakSet<MapboxMap>();

export function markMapRemoved(map: MapboxMap): void {
  removedMaps.add(map);
}

export function isMapRemoved(map: MapboxMap): boolean {
  return removedMaps.has(map);
}

/** Id of the basemap's first label layer: overlays added before it stay under the labels. */
export function firstLabelLayerId(map: MapboxMap): string | undefined {
  return map.getStyle()?.layers.find((layer) => layer.type === 'symbol')?.id;
}

/** The id to insert a new layer before: the first of `candidates` already on the map, else the
 *  first label layer. Lets each overlay keep its place in the stack whichever one mounts first. */
export function insertBefore(map: MapboxMap, candidates: string[]): string | undefined {
  return candidates.find((id) => map.getLayer(id)) ?? firstLabelLayerId(map);
}
