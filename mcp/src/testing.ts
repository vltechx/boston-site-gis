// Test helpers: a fake street with parcels and utilities around it, and a fake Mapbox Static
// Images API. No real token and no network: the fake records each request and answers with a
// plain PNG of the requested size.
import { PNG } from 'pngjs';
import type { NearbyParcel, NearbyUtility, Position, StreetDetail } from './api.ts';

/** Stands in for a token in tests; checked to never appear in a reply. */
export const FAKE_TOKEN = 'pk.test-token-not-real-0123456789';

/** An east-west street about 820 m long at Boston's latitude. */
export function fakeStreet(streetId = 1, name = 'Boylston St'): StreetDetail {
  const line: Position[] = [];
  for (let i = 0; i <= 20; i++) line.push([-71.085 + i * 0.0005, 42.35 + (i % 2) * 0.00001]);
  return {
    type: 'FeatureCollection',
    street: { streetId, name, neighborhoods: ['Boston'], segmentCount: 2, lengthM: 820 },
    bbox: [-71.085, 42.35, -71.075, 42.35001],
    features: [
      { type: 'Feature', geometry: { type: 'MultiLineString', coordinates: [line.slice(0, 11)] } },
      { type: 'Feature', geometry: { type: 'MultiLineString', coordinates: [line.slice(10)] } },
    ],
  };
}

/** A square parcel `sizeDeg` wide with its south-west corner at (lng, lat). */
export function squareParcel(parcelId: string, lng: number, lat: number, distanceM: number, sizeDeg = 0.0002): NearbyParcel {
  return {
    type: 'Feature',
    geometry: {
      type: 'MultiPolygon',
      coordinates: [[[[lng, lat], [lng + sizeDeg, lat], [lng + sizeDeg, lat + sizeDeg], [lng, lat + sizeDeg], [lng, lat]]]],
    },
    properties: { parcelId, locId: `L_${parcelId}`, distanceM },
  };
}

export function fakeUtility(
  osmId: string,
  kind: NearbyUtility['properties']['kind'],
  relation: NearbyUtility['properties']['relation'],
  distanceM: number,
  alongStreetM: number,
  geometry: NearbyUtility['geometry'],
): NearbyUtility {
  return {
    type: 'Feature',
    geometry,
    properties: {
      osmId, kind, relation, distanceM, alongStreetM,
      name: null, operator: 'Eversource', substance: null, location: null, voltage: '115000', tags: { power: 'cable' },
    },
  };
}

/** One utility of each relation around fakeStreet, the cable running far past the map's edge. */
export function fakeUtilities(): NearbyUtility[] {
  return [
    fakeUtility('way/1', 'power_cable', 'runs_along', 0, 240, {
      type: 'LineString',
      coordinates: [[-71.2, 42.35], [-71.08, 42.35], [-71.0, 42.36]], // about 16 km, mostly off the map
    }),
    fakeUtility('way/2', 'pipeline', 'crosses', 0, 11, { type: 'LineString', coordinates: [[-71.08, 42.349], [-71.08, 42.351]] }),
    fakeUtility('way/3', 'power_cable', 'nearby', 2.1, 3, {
      type: 'MultiLineString',
      coordinates: [[[-71.083, 42.3501], [-71.082, 42.3502]]],
    }),
    fakeUtility('relation/4', 'substation', 'nearby', 6.7, 0, {
      type: 'Polygon',
      coordinates: [[[-71.078, 42.3502], [-71.0775, 42.3502], [-71.0775, 42.3506], [-71.078, 42.3506], [-71.078, 42.3502]]],
    }),
  ];
}

/** A PNG of one colour, like a (very plain) map. */
export function solidPng(width: number, height: number, [r, g, b] = [230, 236, 240]): Buffer {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([r, g, b, 255], i);
  return PNG.sync.write(png);
}

/** The GeoJSON overlay inside a Static Images API URL. */
export function overlayOf(url: string): { features: { properties: Record<string, unknown>; geometry: { type: string; coordinates: unknown[] } }[] } {
  const start = url.indexOf('geojson(') + 'geojson('.length;
  const end = url.indexOf(')/[', start);
  return JSON.parse(decodeURIComponent(url.slice(start, end)));
}

/**
 * A fake Static Images API: records the URLs it is asked for and answers with a PNG of the
 * requested size, or with the given failure.
 */
export function fakeMapbox(fail?: { status: number; message: string } | 'network') {
  const urls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    if (fail === 'network') throw new TypeError(`fetch failed: ${url}`); // a message that quotes the URL, token and all
    if (fail) return Response.json({ message: fail.message }, { status: fail.status });
    const [, w, h] = /\/(\d+)x(\d+)\?/.exec(url) ?? [];
    return new Response(solidPng(Number(w), Number(h)), { headers: { 'Content-Type': 'image/png' } });
  }) as typeof fetch;
  return { fetch: fetchImpl, urls };
}
