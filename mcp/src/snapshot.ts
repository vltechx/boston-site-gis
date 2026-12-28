// A PNG of a street with the parcels and utilities near it, for the map_snapshot tool: the Mapbox
// Static Images API draws a GeoJSON overlay on a basemap, and legend.ts adds the legend below.
//
// The overlay travels inside the request URL, which Mapbox caps at 8,192 characters, so the
// geometry is fitted into it:
//   1. Everything is cut to the map's frame. Utilities come whole, and a transmission line near
//      the street can run for kilometres beyond it.
//   2. Shapes are simplified by an amount tied to the image's metres per pixel, starting below one
//      pixel, where the change can't be seen, and growing only if the overlay is still too long.
//   3. Lines that meet end to end are joined first. A street is many short segments (Commonwealth
//      Ave has 209), and every segment end would otherwise survive simplification.
//   4. Coordinates are rounded to what a pixel can show, and features of one colour share one
//      geometry, so each style is written once.
//   5. If the parcels still don't fit, the smallest are left out (they are the least visible at
//      this scale) and the tool says how many.
import type { NearbyParcel, NearbyUtility, Position, StreetDetail, UtilityGeometry } from './api.ts';
import { addLegend, type LegendItem, rgb } from './legend.ts';

export const MAPBOX_MAX_URL_LENGTH = 8192;
export const IMAGE_WIDTH = 800;
export const MAP_HEIGHT = 520;
const STYLE = 'mapbox/light-v11'; // a pale basemap, so the overlay colours stand out
const MAPBOX_TIMEOUT_MS = 10_000; // the Lambda function has 15 s for the whole request
const MIN_VIEW_M = 300; // never closer than this, so a short street still has some context

/** The overlay colours, the same family as the web app's. */
export const COLORS = {
  street: '#0284c7', // sky-600, the app's street line
  parcels: '#f97316', // orange-500
  parcelsOutline: '#c2410c', // orange-700
  runs_along: '#eab308', // yellow-500, the app's "runs along" halo
  crosses: '#dc2626', // red-600, the app's crossing halo
  nearby: '#7c3aed', // violet-600
} as const;
export const ATTRIBUTION = '© City of Boston © OpenStreetMap © Mapbox';

/** A failure map_snapshot reports to the assistant as a tool error. Never contains the token. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

type Bbox = [number, number, number, number]; // [minLng, minLat, maxLng, maxLat]
type Pt = [number, number]; // local metres east and north

/** Local metres around a latitude: plenty accurate across a city, and the same aspect as Web Mercator there. */
function projection(lat0: number) {
  const kx = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 110_574;
  return {
    toM: ([lng, lat]: Position): Pt => [lng * kx, lat * ky],
    toLngLat: ([x, y]: Pt): Position => [x / kx, y / ky],
  };
}
type Projection = ReturnType<typeof projection>;

/**
 * The map's frame: the street plus the radius and a margin, widened to the image's aspect ratio.
 * Mapbox is given exactly this box, so what is cut to it is what the image shows.
 */
export function viewBox(street: StreetDetail, radiusM: number, width = IMAGE_WIDTH, height = MAP_HEIGHT): Bbox {
  const [minLng, minLat, maxLng, maxLat] = street.bbox;
  const p = projection((minLat + maxLat) / 2);
  const [x0, y0] = p.toM([minLng, minLat]);
  const [x1, y1] = p.toM([maxLng, maxLat]);
  const margin = radiusM + Math.max(30, 0.08 * Math.max(x1 - x0, y1 - y0));
  let w = Math.max(x1 - x0 + 2 * margin, MIN_VIEW_M);
  let h = Math.max(y1 - y0 + 2 * margin, MIN_VIEW_M * (height / width));
  if (w / h > width / height) h = w * (height / width);
  else w = h * (width / height);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const sw = p.toLngLat([cx - w / 2, cy - h / 2]);
  const ne = p.toLngLat([cx + w / 2, cy + h / 2]);
  return [sw[0], sw[1], ne[0], ne[1]];
}

// ---------- geometry: clip, simplify, round ----------

type Rect = { x0: number; y0: number; x1: number; y1: number };

/** The parts of a line inside the rectangle (Liang-Barsky on each segment, joined where they meet). */
export function clipLine(line: Pt[], r: Rect): Pt[][] {
  const parts: Pt[][] = [];
  let current: Pt[] = [];
  for (let i = 0; i < line.length - 1; i++) {
    const seg = clipSegment(line[i]!, line[i + 1]!, r);
    if (!seg) {
      if (current.length > 1) parts.push(current);
      current = [];
      continue;
    }
    const [a, b] = seg;
    const last = current.at(-1);
    if (!last || last[0] !== a[0] || last[1] !== a[1]) {
      if (current.length > 1) parts.push(current);
      current = [a];
    }
    current.push(b);
  }
  if (current.length > 1) parts.push(current);
  return parts;
}

function clipSegment([ax, ay]: Pt, [bx, by]: Pt, r: Rect): [Pt, Pt] | null {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of [
    [-dx, ax - r.x0],
    [dx, r.x1 - ax],
    [-dy, ay - r.y0],
    [dy, r.y1 - ay],
  ] as const) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return null;
    }
  }
  return [
    [ax + t0 * dx, ay + t0 * dy],
    [ax + t1 * dx, ay + t1 * dy],
  ];
}

/** A ring cut to the rectangle (Sutherland-Hodgman), closed; empty if nothing is left. */
export function clipRing(ring: Pt[], r: Rect): Pt[] {
  const edges: ((p: Pt) => boolean)[] = [(p) => p[0] >= r.x0, (p) => p[0] <= r.x1, (p) => p[1] >= r.y0, (p) => p[1] <= r.y1];
  const cross = (a: Pt, b: Pt, edge: number): Pt => {
    const [k, v] = edge === 0 ? [0, r.x0] : edge === 1 ? [0, r.x1] : edge === 2 ? [1, r.y0] : [1, r.y1];
    const t = (v - a[k]!) / (b[k]! - a[k]!);
    return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
  };
  let pts = ring.slice(0, -1); // open
  edges.forEach((inside, edge) => {
    const next: Pt[] = [];
    pts.forEach((cur, i) => {
      const prev = pts[(i + pts.length - 1) % pts.length]!;
      if (inside(cur)) {
        if (!inside(prev)) next.push(cross(prev, cur, edge));
        next.push(cur);
      } else if (inside(prev)) {
        next.push(cross(prev, cur, edge));
      }
    });
    pts = next;
  });
  return pts.length < 3 ? [] : [...pts, pts[0]!];
}

/**
 * Joins lines whose ends meet (within half a metre) into longer lines, so a street's segments
 * become a few continuous lines. Where three or more meet, one continues and the rest start anew.
 */
export function mergeLines(lines: Pt[][]): Pt[][] {
  const key = ([x, y]: Pt) => `${Math.round(x * 2)},${Math.round(y * 2)}`;
  const byEnd = new Map<string, number[]>();
  lines.forEach((line, i) => {
    for (const end of [line[0]!, line.at(-1)!]) byEnd.set(key(end), [...(byEnd.get(key(end)) ?? []), i]);
  });
  const used = new Uint8Array(lines.length);
  /** Takes an unused line that ends at `pt`, oriented to start there. */
  const take = (pt: Pt): Pt[] | null => {
    for (const i of byEnd.get(key(pt)) ?? []) {
      if (used[i]) continue;
      used[i] = 1;
      const line = lines[i]!;
      return key(line[0]!) === key(pt) ? line : [...line].reverse();
    }
    return null;
  };
  const merged: Pt[][] = [];
  lines.forEach((line, i) => {
    if (used[i]) return;
    used[i] = 1;
    let chain = [...line];
    for (let next = take(chain.at(-1)!); next; next = take(chain.at(-1)!)) chain = chain.concat(next.slice(1));
    for (let prev = take(chain[0]!); prev; prev = take(chain[0]!)) chain = [...prev].reverse().concat(chain.slice(1));
    merged.push(chain);
  });
  return merged;
}

/** Douglas-Peucker: drops points that lie within `tolerance` metres of the simplified line. */
export function simplify(line: Pt[], tolerance: number): Pt[] {
  if (line.length <= 2) return line;
  const keep = new Uint8Array(line.length);
  keep[0] = keep[line.length - 1] = 1;
  const stack: [number, number][] = [[0, line.length - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    let maxD = 0;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const d = distanceToSegment(line[i]!, line[first]!, line[last]!);
      if (d > maxD) [maxD, index] = [d, i];
    }
    if (index !== -1 && maxD > tolerance) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }
  return line.filter((_, i) => keep[i]);
}

function distanceToSegment([px, py]: Pt, [ax, ay]: Pt, [bx, by]: Pt): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Shoelace area in square metres, for choosing which parcels to leave out first. */
function ringArea(ring: Pt[]): number {
  let a = 0;
  for (let i = 0; i < ring.length - 1; i++) a += ring[i]![0] * ring[i + 1]![1] - ring[i + 1]![0] * ring[i]![1];
  return Math.abs(a) / 2;
}

/** Geometry already cut to the frame, in metres, ready to simplify at any tolerance. */
type Prepared = {
  street: Pt[][];
  parcels: { rings: Pt[][]; areaM2: number }[];
  utilityLines: Record<Relation, Pt[][]>;
  utilityAreas: Record<Relation, Pt[][]>;
};
type Relation = NearbyUtility['properties']['relation'];
const RELATIONS: readonly Relation[] = ['nearby', 'crosses', 'runs_along']; // drawing order: runs_along on top

function prepare(
  street: StreetDetail,
  parcels: NearbyParcel[],
  utilities: NearbyUtility[],
  p: Projection,
  frame: Rect,
): Prepared {
  const lines = (coords: Position[][]) => coords.flatMap((line) => clipLine(line.map(p.toM), frame));
  const joined = (parts: Pt[][]) => mergeLines(parts);
  const rings = (coords: Position[][]) => coords.map((ring) => clipRing(ring.map(p.toM), frame)).filter((r) => r.length > 0);

  const utilityLines = { nearby: [], crosses: [], runs_along: [] } as Record<Relation, Pt[][]>;
  const utilityAreas = { nearby: [], crosses: [], runs_along: [] } as Record<Relation, Pt[][]>;
  for (const u of utilities) {
    const g: UtilityGeometry = u.geometry;
    const rel = u.properties.relation;
    if (g.type === 'LineString') utilityLines[rel].push(...lines([g.coordinates]));
    else if (g.type === 'MultiLineString') utilityLines[rel].push(...lines(g.coordinates));
    // Outer rings only: substations are drawn as filled areas, holes don't show at this scale.
    else if (g.type === 'Polygon') utilityAreas[rel].push(...rings(g.coordinates.slice(0, 1)));
    else utilityAreas[rel].push(...rings(g.coordinates.map((poly) => poly[0]!)));
  }

  for (const rel of RELATIONS) utilityLines[rel] = joined(utilityLines[rel]);
  return {
    street: joined(street.features.flatMap((f) => lines(f.geometry.coordinates))),
    parcels: parcels
      .map((parcel) => {
        const outer = rings(parcel.geometry.coordinates.map((poly) => poly[0]!));
        return { rings: outer, areaM2: outer.reduce((sum, r) => sum + ringArea(r), 0) };
      })
      .filter((parcel) => parcel.rings.length > 0),
    utilityLines,
    utilityAreas,
  };
}

// ---------- the overlay ----------

/**
 * GeoJSON text as it goes into the URL path: percent-encoded, except commas and colons, which a
 * path may carry as they are. Encoding works character by character, so lengths add up.
 */
export function encodeOverlay(json: string): string {
  return encodeURIComponent(json).replace(/%2C/g, ',').replace(/%3A/g, ':');
}

type Style = Record<string, string | number>;

/** Builds the overlay at one tolerance; `parcelLimit` keeps only the largest parcels. */
function buildOverlay(prep: Prepared, p: Projection, toleranceM: number, decimals: number, parcelLimit: number) {
  const factor = 10 ** decimals;
  const round = (pt: Pt): Position => {
    const [lng, lat] = p.toLngLat(pt);
    return [Math.round(lng * factor) / factor, Math.round(lat * factor) / factor];
  };
  const dedupe = (pts: Position[]) => pts.filter((pt, i) => i === 0 || pt[0] !== pts[i - 1]![0] || pt[1] !== pts[i - 1]![1]);
  const line = (pts: Pt[]) => dedupe(simplify(pts, toleranceM).map(round));
  const ring = (pts: Pt[]) => {
    const simple = dedupe(simplify(pts, toleranceM).map(round));
    // A parcel thinner than the tolerance would collapse: keep it as it was instead, so every
    // parcel counted is drawn.
    return simple.length >= 4 ? simple : dedupe(pts.map(round));
  };

  const features: { type: 'Feature'; properties: Style; geometry: object }[] = [];
  const add = (properties: Style, geometry: { type: string; coordinates: unknown[] }) => {
    if (geometry.coordinates.length > 0) features.push({ type: 'Feature', properties, geometry });
  };

  // Largest first: those are the ones kept when not all fit.
  const parcels = [...prep.parcels].sort((a, b) => b.areaM2 - a.areaM2).slice(0, parcelLimit);
  add(
    { fill: COLORS.parcels, 'fill-opacity': 0.35, stroke: COLORS.parcelsOutline, 'stroke-width': 1, 'stroke-opacity': 0.7 },
    { type: 'MultiPolygon', coordinates: parcels.flatMap((parcel) => parcel.rings.map((r) => [ring(r)])) },
  );
  add(
    { stroke: COLORS.street, 'stroke-width': 5 },
    { type: 'MultiLineString', coordinates: prep.street.map(line).filter((l) => l.length > 1) },
  );
  for (const rel of RELATIONS) {
    const color = COLORS[rel];
    add(
      { fill: color, 'fill-opacity': 0.35, stroke: color, 'stroke-width': 2 },
      { type: 'MultiPolygon', coordinates: prep.utilityAreas[rel].map((r) => [ring(r)]) },
    );
    add(
      { stroke: color, 'stroke-width': rel === 'nearby' ? 3 : 4 },
      { type: 'MultiLineString', coordinates: prep.utilityLines[rel].map(line).filter((l) => l.length > 1) },
    );
  }
  return { overlay: encodeOverlay(JSON.stringify({ type: 'FeatureCollection', features })), parcelsDrawn: parcels.length };
}

export type StaticMapRequest = {
  /** The Static Images API URL without the access token. */
  urlWithoutToken: string;
  bbox: Bbox;
  toleranceM: number;
  parcelsDrawn: number;
};

/**
 * The Static Images API request for the street, its parcels and utilities, fitted under the URL
 * limit. tokenLength is reserved in the budget; the token itself is added only when fetching.
 */
export function staticMapRequest(
  street: StreetDetail,
  parcels: NearbyParcel[],
  utilities: NearbyUtility[],
  radiusM: number,
  tokenLength: number,
): StaticMapRequest {
  const bbox = viewBox(street, radiusM);
  const p = projection((bbox[1] + bbox[3]) / 2);
  const [x0, y0] = p.toM([bbox[0], bbox[1]]);
  const [x1, y1] = p.toM([bbox[2], bbox[3]]);
  const pad = 0.02 * (x1 - x0); // a little past the edges, so lines run off the image cleanly
  const prep = prepare(street, parcels, utilities, p, { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad });

  const mPerPx = (x1 - x0) / IMAGE_WIDTH;
  // Enough decimals for half a pixel: 5 (about 1 m) for most streets, 6 for very short ones.
  const decimals = Math.min(6, Math.max(4, Math.ceil(-Math.log10(mPerPx / 111_320 / 2))));
  const base = `https://api.mapbox.com/styles/v1/${STYLE}/static/geojson(`;
  const tail = `)/[${bbox.map((n) => n.toFixed(6)).join(',')}]/${IMAGE_WIDTH}x${MAP_HEIGHT}?attribution=false&logo=true`;
  const budget = MAPBOX_MAX_URL_LENGTH - base.length - tail.length - '&access_token='.length - tokenLength;
  const result = (toleranceM: number, built: { overlay: string; parcelsDrawn: number }): StaticMapRequest => ({
    urlWithoutToken: `${base}${built.overlay}${tail}`,
    bbox,
    toleranceM: Math.round(toleranceM * 10) / 10,
    parcelsDrawn: built.parcelsDrawn,
  });

  const px = (n: number) => Math.max(0.3, n * mPerPx);
  const fits = (tol: number, parcelLimit: number) => {
    const built = buildOverlay(prep, p, tol, decimals, parcelLimit);
    return built.overlay.length <= budget ? built : null;
  };

  // Every parcel, simplified from under a pixel (invisible) to a few pixels (the same shapes).
  for (const tol of [0.5, 1, 1.5, 2.5, 4].map(px)) {
    const built = fits(tol, Infinity);
    if (built) return result(tol, built);
  }
  // Too much: keep the largest parcels that fit (binary search on how many). On a very long
  // street even the lines alone can be too long at 4 px, so coarser steps follow; at 8 px they
  // still follow the street within the width of its 5 px line plus a little.
  for (const tol of [4, 6, 8].map(px)) {
    if (!fits(tol, 0)) continue;
    let lo = 0;
    let hi = prep.parcels.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (fits(tol, mid)) lo = mid;
      else hi = mid - 1;
    }
    return result(tol, fits(tol, lo)!);
  }
  throw new SnapshotError('The street and its utilities have too much detail to fit in a static map request.');
}

/** The legend under the image: what each colour means and the credit. */
export function legendItems(radiusM: number): LegendItem[] {
  return [
    { label: 'Street', color: rgb(COLORS.street), shape: 'line' },
    { label: `Parcels within ${radiusM} m`, color: rgb(COLORS.parcels), shape: 'area' },
    { label: 'Utility runs along', color: rgb(COLORS.runs_along), shape: 'line' },
    { label: 'Utility crosses', color: rgb(COLORS.crosses), shape: 'line' },
    { label: 'Utility nearby', color: rgb(COLORS.nearby), shape: 'line' },
  ];
}

/** Removes the token from text before it can reach a reply or a log. */
function redact(text: string, token: string): string {
  return token ? text.split(token).join('****') : text;
}

/**
 * Fetches the map from Mapbox and adds the legend. The token is used only for this request:
 * it never goes into a reply, an error message or a log.
 */
export async function renderSnapshot(
  request: StaticMapRequest,
  legend: { title: string; radiusM: number },
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ png: Buffer; width: number; height: number }> {
  const url = `${request.urlWithoutToken}&access_token=${encodeURIComponent(token)}`;
  let res: Response;
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(MAPBOX_TIMEOUT_MS) });
  } catch (err) {
    const reason = err instanceof Error && err.name === 'TimeoutError' ? 'it did not answer in time' : 'the request failed';
    throw new SnapshotError(redact(`Could not get the map image from Mapbox: ${reason}.`, token));
  }
  if (!res.ok) {
    // Mapbox answers errors with {"message": "..."}, e.g. "Not Authorized - Invalid Token".
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    const detail = body?.message ? `: ${body.message}` : '';
    throw new SnapshotError(redact(`Mapbox refused the map image request (HTTP ${res.status})${detail}.`, token));
  }
  const image = new Uint8Array(await res.arrayBuffer());
  try {
    return addLegend(image, { title: legend.title, items: legendItems(legend.radiusM), attribution: ATTRIBUTION });
  } catch {
    throw new SnapshotError('Mapbox sent something that is not a PNG image.');
  }
}
