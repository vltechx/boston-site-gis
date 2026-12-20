// Turns an Overpass API result (OpenStreetMap data) into utility features: power lines and
// cables, pipelines and substations, each with a kind and the tags we keep as columns.
//
// Only what OSM says is kept; nothing is inferred. A power cable without a location tag stays
// location: null, not "underground", even though most cables are. OSM coverage of utilities,
// buried ones especially, is far from complete, and the data should not look better than it is.
import type { Geometry } from 'geojson';
import osmtogeojson from 'osmtogeojson';

/** Data © OpenStreetMap contributors, available under the Open Database License (ODbL). */
export const OSM_ATTRIBUTION = '© OpenStreetMap contributors (ODbL)';

/** The Overpass query: utilities inside the City of Boston's boundary. The boundary is found
 *  by its Wikidata ID, not its name, since many places are called Boston. Ways come back with
 *  their member nodes (`>;`) so they can be turned into lines. */
export const OVERPASS_QUERY = `[out:json][timeout:180];
area["wikidata"="Q100"]["boundary"="administrative"]->.boston;
(
  way["power"~"^(line|minor_line|cable)$"](area.boston);
  way["man_made"="pipeline"](area.boston);
  node["power"="substation"](area.boston);
  way["power"="substation"](area.boston);
  relation["power"="substation"](area.boston);
);
out body;
>;
out skel qt;`;

export const UTILITY_KINDS = ['power_line', 'minor_power_line', 'power_cable', 'pipeline', 'substation'] as const;
export type UtilityKind = (typeof UTILITY_KINDS)[number];

export type UtilityFeature = {
  type: 'Feature';
  geometry: Geometry;
  properties: {
    osmId: string; // "way/123456": type and ID, as on openstreetmap.org/way/123456
    kind: UtilityKind;
    name: string | null;
    operator: string | null;
    substance: string | null; // pipelines: gas, water, sewage, … when tagged
    location: string | null; // underground, overhead, underwater, … when tagged
    voltage: string | null; // in volts, as tagged; can list several ("115000;13800")
    tags: Record<string, string>; // every OSM tag, for anything the columns leave out
  };
};

/** Which utility an OSM object is, from its tags; null if it is none of ours. */
export function classify(tags: Record<string, string>): UtilityKind | null {
  switch (tags['power']) {
    case 'line':
      return 'power_line';
    case 'minor_line':
      return 'minor_power_line';
    case 'cable':
      return 'power_cable';
    case 'substation':
      return 'substation';
  }
  return tags['man_made'] === 'pipeline' ? 'pipeline' : null;
}

export type Conversion = {
  features: UtilityFeature[];
  /** Objects osmtogeojson returned that were dropped, by reason. */
  skipped: Record<string, number>;
};

/** Converts an Overpass JSON result into utility features. */
export function toUtilityFeatures(overpass: unknown): Conversion {
  const skipped: Record<string, number> = {};
  const skip = (reason: string) => (skipped[reason] = (skipped[reason] ?? 0) + 1);
  const features: UtilityFeature[] = [];

  // Nested properties: { type, id, tags, relations, meta, tainted? }. Asked for explicitly:
  // this version's default is flat (tags merged into properties), unlike its README says.
  for (const f of osmtogeojson(overpass, { flatProperties: false }).features) {
    const props = (f.properties ?? {}) as { type?: string; id?: number; tags?: Record<string, string>; tainted?: boolean };
    const tags = props.tags ?? {};
    const kind = classify(tags);
    if (!kind) {
      skip('not a utility (e.g. a tagged node along a line)');
      continue;
    }
    if (!f.geometry || props.tainted) {
      skip('incomplete geometry');
      continue;
    }
    features.push({
      type: 'Feature',
      geometry: f.geometry,
      properties: {
        osmId: `${props.type}/${props.id}`,
        kind,
        name: tags['name'] ?? null,
        operator: tags['operator'] ?? null,
        substance: tags['substance'] ?? null,
        location: tags['location'] ?? null,
        voltage: tags['voltage'] ?? null,
        tags,
      },
    });
  }
  return { features, skipped };
}
