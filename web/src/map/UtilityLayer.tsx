// Draws the OpenStreetMap utilities near the selected street, styled by kind, with a halo under
// those in conflict with it: yellow where one runs along the street, red where one crosses it.
// Renders no DOM; each effect owns one concern.
import type { ExpressionSpecification, FilterSpecification, GeoJSONSource } from 'mapbox-gl';
import { useEffect } from 'react';
import type { NearbyUtilitiesGeoJson, UtilityKind } from '../api/types.ts';
import { LAYER_IDS, OSM_UTILITIES_ATTRIBUTION, UTILITY_RELATION_STYLE, UTILITY_STYLE } from './layerStyle.ts';
import { insertBefore, isMapRemoved, useMap } from './MapContext.ts';

const SOURCE_ID = 'nearby-utilities';
const NO_UTILITY = ''; // matches no osmId: the selection filter with nothing selected

// Geometry filters. Each accepts the Multi* form too: a substation can be a multipolygon.
const IS_AREA: FilterSpecification = ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]];
const IS_LINE: FilterSpecification = ['in', ['geometry-type'], ['literal', ['LineString', 'MultiLineString']]];
const IS_POINT: FilterSpecification = ['in', ['geometry-type'], ['literal', ['Point', 'MultiPoint']]];
const KINDS = Object.keys(UTILITY_STYLE) as UtilityKind[];
const DASHED_KINDS = KINDS.filter((k) => UTILITY_STYLE[k].dashed);
const SOLID_KINDS = KINDS.filter((k) => !UTILITY_STYLE[k].dashed);

/** Each feature's color, from its kind. */
const KIND_COLOR = ['match', ['get', 'kind'], ...KINDS.flatMap((k) => [k, UTILITY_STYLE[k].color]), '#475569'] as ExpressionSpecification;
/** Line width grows with zoom; minor lines are thinner. */
const LINE_WIDTH: ExpressionSpecification = [
  'interpolate', ['linear'], ['zoom'],
  12, ['case', ['==', ['get', 'kind'], 'minor_power_line'], 1, 2],
  17, ['case', ['==', ['get', 'kind'], 'minor_power_line'], 2.5, 5],
];

type UtilityLayerProps = {
  data: NearbyUtilitiesGeoJson;
  selectedOsmId: string | null;
};

export function UtilityLayer({ data, selectedOsmId }: UtilityLayerProps) {
  const map = useMap();

  // 1. Once per map: the source and its layers, bottom to top.
  useEffect(() => {
    const beforeId = insertBefore(map, []); // the top overlay: just under the basemap's labels
    map.addSource(SOURCE_ID, {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
      attribution: OSM_UTILITIES_ATTRIBUTION, // ODbL: credit OpenStreetMap wherever its data shows
    });
    const add = (layer: Parameters<typeof map.addLayer>[0]) => map.addLayer(layer, beforeId);
    add({
      id: LAYER_IDS.utilityAreaFill,
      type: 'fill',
      source: SOURCE_ID,
      filter: IS_AREA,
      paint: { 'fill-color': KIND_COLOR, 'fill-opacity': 0.18 },
    });
    add({
      id: LAYER_IDS.utilityAreaOutline,
      type: 'line',
      source: SOURCE_ID,
      filter: IS_AREA,
      paint: { 'line-color': KIND_COLOR, 'line-width': 1.5 },
    });
    // Soft bands under the conflicts: one layer per relation, so each has its own color.
    for (const [id, relation] of [
      [LAYER_IDS.utilityRunsAlong, 'runs_along'],
      [LAYER_IDS.utilityCrossing, 'crosses'],
    ] as const) {
      add({
        id,
        type: 'line',
        source: SOURCE_ID,
        filter: ['all', ['==', ['get', 'relation'], relation], ['!', IS_POINT]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': UTILITY_RELATION_STYLE[relation].haloColor!,
          'line-opacity': relation === 'runs_along' ? 0.55 : 0.45,
          'line-blur': 2,
          'line-width': ['interpolate', ['linear'], ['zoom'], 12, 8, 17, 18],
        },
      });
    }
    add({
      // A dark casing under the selected utility (its color stays visible on top).
      id: LAYER_IDS.utilitySelected,
      type: 'line',
      source: SOURCE_ID,
      filter: ['==', ['get', 'osmId'], NO_UTILITY],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#0f172a', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 6, 17, 11] },
    });
    add({
      id: LAYER_IDS.utilitySolidLines,
      type: 'line',
      source: SOURCE_ID,
      filter: ['all', IS_LINE, ['in', ['get', 'kind'], ['literal', SOLID_KINDS]]],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': KIND_COLOR, 'line-width': LINE_WIDTH },
    });
    add({
      // Dashed: buried or otherwise out of sight (cables, pipelines).
      id: LAYER_IDS.utilityDashedLines,
      type: 'line',
      source: SOURCE_ID,
      filter: ['all', IS_LINE, ['in', ['get', 'kind'], ['literal', DASHED_KINDS]]],
      paint: { 'line-color': KIND_COLOR, 'line-width': LINE_WIDTH, 'line-dasharray': [2, 1.2] },
    });
    add({
      // Substations mapped as a single point (none in Boston's data today, but OSM allows it).
      id: LAYER_IDS.utilityPoints,
      type: 'circle',
      source: SOURCE_ID,
      filter: IS_POINT,
      paint: {
        'circle-radius': 6,
        'circle-color': KIND_COLOR,
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 1.5,
      },
    });

    return () => {
      if (isMapRemoved(map)) return;
      for (const id of [
        LAYER_IDS.utilityPoints,
        LAYER_IDS.utilityDashedLines,
        LAYER_IDS.utilitySolidLines,
        LAYER_IDS.utilitySelected,
        LAYER_IDS.utilityCrossing,
        LAYER_IDS.utilityRunsAlong,
        LAYER_IDS.utilityAreaOutline,
        LAYER_IDS.utilityAreaFill,
      ])
        map.removeLayer(id);
      map.removeSource(SOURCE_ID);
    };
  }, [map]);

  // 2. New data for a new street or distance.
  useEffect(() => {
    map.getSource<GeoJSONSource>(SOURCE_ID)?.setData(data);
  }, [map, data]);

  // 3. Selection: the dark casing for lines and areas, a thick dark ring for points.
  useEffect(() => {
    const id = selectedOsmId ?? NO_UTILITY;
    map.setFilter(LAYER_IDS.utilitySelected, ['==', ['get', 'osmId'], id]);
    map.setPaintProperty(LAYER_IDS.utilityPoints, 'circle-stroke-color', ['case', ['==', ['get', 'osmId'], id], '#0f172a', '#ffffff']);
    map.setPaintProperty(LAYER_IDS.utilityPoints, 'circle-stroke-width', ['case', ['==', ['get', 'osmId'], id], 3, 1.5]);
  }, [map, selectedOsmId]);

  return null;
}
