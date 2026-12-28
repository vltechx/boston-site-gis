// Draws one street's segments and fits the map to them. Renders no DOM: mounting it adds
// the Mapbox source and layers, a new `data` prop updates them, unmounting removes them.
import type { GeoJSONSource, PaddingOptions } from 'mapbox-gl';
import { useEffect } from 'react';
import type { StreetGeoJson } from '../api/types.ts';
import { BOSTON_DATA_ATTRIBUTION, LAYER_IDS } from './layerStyle.ts';
import { insertBefore, isMapRemoved, useMap } from './MapContext.ts';

const SOURCE_ID = 'selected-street';
const STREET_CASING_LAYER_ID = LAYER_IDS.streetCasing;
const STREET_LINE_LAYER_ID = LAYER_IDS.streetLine;

// Line width grows with zoom: [zoom, px] stops.
const LINE_WIDTH = ['interpolate', ['linear'], ['zoom'], 12, 3, 17, 9] as const;
const CASING_WIDTH = ['interpolate', ['linear'], ['zoom'], 12, 6, 17, 14] as const;

type StreetLayerProps = {
  data: StreetGeoJson;
};

export function StreetLayer({ data }: StreetLayerProps) {
  const map = useMap(); // Angular: inject(MAP)

  // Effect 1, once per map (Angular: ngOnInit + ngOnDestroy): create the source and layers.
  useEffect(() => {
    // Under the utilities if they are drawn, else under the basemap's labels.
    const beforeId = insertBefore(map, [LAYER_IDS.utilityAreaFill]);
    map.addSource(SOURCE_ID, {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
      attribution: BOSTON_DATA_ATTRIBUTION, // credit the City of Boston wherever its data shows
    });
    map.addLayer(
      {
        id: STREET_CASING_LAYER_ID, // a white outline that separates the line from the basemap
        type: 'line',
        source: SOURCE_ID,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': [...CASING_WIDTH] },
      },
      beforeId,
    );
    map.addLayer(
      {
        id: STREET_LINE_LAYER_ID,
        type: 'line',
        source: SOURCE_ID,
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#0284c7', 'line-width': [...LINE_WIDTH] }, // Tailwind sky-600
      },
      beforeId,
    );

    return () => {
      if (isMapRemoved(map)) return; // the whole map is gone, and these layers with it
      map.removeLayer(STREET_LINE_LAYER_ID);
      map.removeLayer(STREET_CASING_LAYER_ID);
      map.removeSource(SOURCE_ID); // a source can only be removed once no layer uses it
    };
  }, [map]);

  // Effect 2, per street (Angular: ngOnChanges): show the new data and zoom to it.
  useEffect(() => {
    map.getSource<GeoJSONSource>(SOURCE_ID)?.setData(data);
    const [minLng, minLat, maxLng, maxLat] = data.bbox;
    map.fitBounds(
      [
        [minLng, minLat],
        [maxLng, maxLat],
      ],
      { padding: fitPadding(map.getContainer().clientWidth), maxZoom: 17, duration: 800 },
    );
  }, [map, data]);

  return null;
}

/** Room around the street when fitting, so the search panel (320 px wide, 12 px from the
 *  left edge) doesn't cover it. On narrow screens the panel sits on top instead. */
function fitPadding(mapWidth: number): PaddingOptions {
  return mapWidth >= 768
    ? { top: 60, right: 60, bottom: 60, left: 12 + 320 + 40 }
    : { top: 180, right: 30, bottom: 30, left: 30 };
}
