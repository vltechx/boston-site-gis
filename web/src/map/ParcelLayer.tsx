// Draws the parcels near the selected street, colored by distance, and reports clicks.
// Like StreetLayer it renders no DOM; each effect below owns one concern.
import type { ExpressionSpecification, GeoJSONSource, MapMouseEvent } from 'mapbox-gl';
import { useEffect, useEffectEvent } from 'react';
import type { NearbyParcelsGeoJson } from '../api/types.ts';
import { LAYER_IDS, PARCEL_FAR_COLOR, PARCEL_NEAR_COLOR } from './layerStyle.ts';
import { firstLabelLayerId, isMapRemoved, useMap } from './MapContext.ts';

const SOURCE_ID = 'nearby-parcels';
const NO_PARCEL = ''; // matches no parcelId: the highlight filter with nothing selected

type ParcelLayerProps = {
  data: NearbyParcelsGeoJson;
  /** Farthest distance on the color ramp, in meters (see parcelRampMaxM). */
  rampMaxM: number;
  selectedParcelId: string | null;
  /** Called with the clicked parcel's id, or null for a click beside the parcels.
   *  (Angular: @Output() parcelSelect = new EventEmitter<string | null>()) */
  onSelectParcel: (parcelId: string | null) => void;
};

export function ParcelLayer({ data, rampMaxM, selectedParcelId, onSelectParcel }: ParcelLayerProps) {
  const map = useMap();

  // 1. Once per map: the source and three layers (fill, outline, selected outline).
  useEffect(() => {
    // Below the street if it is drawn, else below the basemap's labels.
    const beforeId = map.getLayer(LAYER_IDS.streetCasing) ? LAYER_IDS.streetCasing : firstLabelLayerId(map);
    map.addSource(SOURCE_ID, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer(
      {
        id: LAYER_IDS.parcelFill,
        type: 'fill',
        source: SOURCE_ID,
        paint: { 'fill-color': PARCEL_NEAR_COLOR, 'fill-opacity': 0.55 }, // color set by effect 2
      },
      beforeId,
    );
    map.addLayer(
      {
        id: LAYER_IDS.parcelOutline,
        type: 'line',
        source: SOURCE_ID,
        paint: { 'line-color': '#ffffff', 'line-width': 0.5, 'line-opacity': 0.8 },
      },
      beforeId,
    );
    map.addLayer(
      {
        id: LAYER_IDS.parcelSelected,
        type: 'line',
        source: SOURCE_ID,
        filter: ['==', ['get', 'parcelId'], NO_PARCEL],
        paint: { 'line-color': '#0f172a', 'line-width': 3 }, // Tailwind slate-900
      },
      beforeId,
    );

    return () => {
      if (isMapRemoved(map)) return;
      map.removeLayer(LAYER_IDS.parcelSelected);
      map.removeLayer(LAYER_IDS.parcelOutline);
      map.removeLayer(LAYER_IDS.parcelFill);
      map.removeSource(SOURCE_ID);
    };
  }, [map]);

  // 2. New parcels: swap the data and stretch the color ramp over their distances.
  //    Both come from the same response, so the colors always match the parcels shown.
  useEffect(() => {
    map.getSource<GeoJSONSource>(SOURCE_ID)?.setData(data);
    map.setPaintProperty(LAYER_IDS.parcelFill, 'fill-color', fillColor(rampMaxM));
  }, [map, data, rampMaxM]);

  // 3. Selection: outline the selected parcel. Mapbox filters run on the GPU, so this is
  //    cheaper than rebuilding the data with a "selected" flag.
  useEffect(() => {
    map.setFilter(LAYER_IDS.parcelSelected, ['==', ['get', 'parcelId'], selectedParcelId ?? NO_PARCEL]);
  }, [map, selectedParcelId]);

  // 4. Mouse events. The listeners are added once per map, yet must call the latest
  //    onSelectParcel prop. useEffectEvent (React 19.2+) gives a function that always sees
  //    the current props but is not a dependency, so the effect doesn't re-subscribe each
  //    render. (Angular has no such problem: an @Output emitter is the same object forever.)
  const handleClick = useEffectEvent((event: MapMouseEvent) => {
    const [feature] = map.queryRenderedFeatures(event.point, { layers: [LAYER_IDS.parcelFill] });
    const parcelId = feature?.properties?.['parcelId'];
    onSelectParcel(typeof parcelId === 'string' ? parcelId : null);
  });

  useEffect(() => {
    const onClick = (event: MapMouseEvent) => handleClick(event);
    const showPointer = () => (map.getCanvas().style.cursor = 'pointer');
    const resetCursor = () => (map.getCanvas().style.cursor = '');

    map.on('click', onClick);
    map.on('mouseenter', LAYER_IDS.parcelFill, showPointer);
    map.on('mouseleave', LAYER_IDS.parcelFill, resetCursor);
    return () => {
      // off() needs the same function objects that on() got: why they are named consts.
      map.off('click', onClick);
      map.off('mouseenter', LAYER_IDS.parcelFill, showPointer);
      map.off('mouseleave', LAYER_IDS.parcelFill, resetCursor);
      if (!isMapRemoved(map)) resetCursor();
    };
  }, [map]); // handleClick is an Effect Event: deliberately not a dependency

  return null;
}

/** Fill color by each parcel's distanceM: PARCEL_NEAR_COLOR at 0 m, PARCEL_FAR_COLOR at maxM. */
function fillColor(maxM: number): ExpressionSpecification {
  return ['interpolate', ['linear'], ['get', 'distanceM'], 0, PARCEL_NEAR_COLOR, maxM, PARCEL_FAR_COLOR];
}
