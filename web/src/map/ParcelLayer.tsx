// Draws the parcels near the selected street, colored by distance. Clicks are handled by
// MapClicks, which decides between parcels and utilities. Like StreetLayer it renders no DOM;
// each effect below owns one concern.
import type { ExpressionSpecification, GeoJSONSource } from 'mapbox-gl';
import { useEffect } from 'react';
import type { NearbyParcelsGeoJson } from '../api/types.ts';
import { BOSTON_DATA_ATTRIBUTION, LAYER_IDS, PARCEL_FAR_COLOR, PARCEL_NEAR_COLOR } from './layerStyle.ts';
import { insertBefore, isMapRemoved, useMap } from './MapContext.ts';

const SOURCE_ID = 'nearby-parcels';
const NO_PARCEL = ''; // matches no parcelId: the highlight filter with nothing selected

type ParcelLayerProps = {
  data: NearbyParcelsGeoJson;
  /** Farthest distance on the color ramp, in meters (see parcelRampMaxM). */
  rampMaxM: number;
  selectedParcelId: string | null;
};

export function ParcelLayer({ data, rampMaxM, selectedParcelId }: ParcelLayerProps) {
  const map = useMap();

  // 1. Once per map: the source and three layers (fill, outline, selected outline).
  useEffect(() => {
    // Below the street and the utilities, whichever are drawn, else below the basemap's labels.
    const beforeId = insertBefore(map, [LAYER_IDS.streetCasing, LAYER_IDS.utilityAreaFill]);
    map.addSource(SOURCE_ID, {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
      attribution: BOSTON_DATA_ATTRIBUTION, // credit the City of Boston wherever its data shows
    });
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

  return null;
}

/** Fill color by each parcel's distanceM: PARCEL_NEAR_COLOR at 0 m, PARCEL_FAR_COLOR at maxM. */
function fillColor(maxM: number): ExpressionSpecification {
  return ['interpolate', ['linear'], ['get', 'distanceM'], 0, PARCEL_NEAR_COLOR, maxM, PARCEL_FAR_COLOR];
}
