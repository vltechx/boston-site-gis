// Tests the static map request (snapshot.ts) and the legend (legend.ts) with a fake Mapbox: the
// overlay's content and colours, the URL limit, cutting to the frame, and the token staying out
// of every reply and error.
import { describe, expect, test } from 'bun:test';
import { PNG } from 'pngjs';
import { addLegend, plainText, rgb, textWidth } from './legend.ts';
import {
  clipLine,
  clipRing,
  COLORS,
  encodeOverlay,
  IMAGE_WIDTH,
  MAP_HEIGHT,
  MAPBOX_MAX_URL_LENGTH,
  mergeLines,
  renderSnapshot,
  simplify,
  SnapshotError,
  staticMapRequest,
  viewBox,
} from './snapshot.ts';
import { FAKE_TOKEN, fakeMapbox, fakeStreet, fakeUtilities, overlayOf, solidPng, squareParcel } from './testing.ts';

const tokenLength = encodeURIComponent(FAKE_TOKEN).length;

describe('geometry helpers', () => {
  const rect = { x0: 0, y0: 0, x1: 10, y1: 10 };

  test('clipLine keeps the parts inside and splits where the line leaves and comes back', () => {
    const parts = clipLine([[-5, 5], [5, 5], [5, 15], [8, 15], [8, 5], [15, 5]], rect);
    expect(parts).toEqual([
      [[0, 5], [5, 5], [5, 10]],
      [[8, 10], [8, 5], [10, 5]],
    ]);
    expect(clipLine([[20, 20], [30, 30]], rect)).toEqual([]);
  });

  test('clipRing cuts a polygon to the frame and closes it', () => {
    const ring = clipRing([[-5, -5], [5, -5], [5, 5], [-5, 5], [-5, -5]], rect);
    expect(ring[0]).toEqual(ring.at(-1)!);
    for (const [x, y] of ring) {
      expect(x).toBeWithin(0, 10.0001);
      expect(y).toBeWithin(0, 10.0001);
    }
    expect(clipRing([[20, 20], [30, 20], [30, 30], [20, 20]], rect)).toEqual([]);
  });

  test('simplify drops points within the tolerance and keeps the corners', () => {
    const wobbly: [number, number][] = [[0, 0], [1, 0.1], [2, -0.1], [3, 0.05], [4, 0], [4, 4]];
    expect(simplify(wobbly, 0.5)).toEqual([[0, 0], [4, 0], [4, 4]]);
    expect(simplify(wobbly, 0.01)).toEqual(wobbly);
  });

  test('mergeLines joins segments that meet end to end, in either direction', () => {
    const merged = mergeLines([
      [[10, 0], [20, 0]],
      [[0, 0], [10, 0]],
      [[30, 0], [20, 0]], // drawn the other way
      [[100, 100], [110, 100]], // not connected
    ]);
    expect(merged).toEqual([
      [[0, 0], [10, 0], [20, 0], [30, 0]],
      [[100, 100], [110, 100]],
    ]);
  });

  test('encodeOverlay leaves commas and colons readable and encodes the rest', () => {
    expect(encodeOverlay('{"a":[1,2],"b":"#f00"}')).toBe('%7B%22a%22:%5B1,2%5D,%22b%22:%22%23f00%22%7D');
  });

  test('viewBox has the image aspect ratio and contains the street with its radius', () => {
    const [w, s, e, n] = viewBox(fakeStreet(), 25);
    const widthM = (e - w) * 111_320 * Math.cos((42.35 * Math.PI) / 180);
    const heightM = (n - s) * 110_574;
    expect(widthM / heightM).toBeCloseTo(IMAGE_WIDTH / MAP_HEIGHT, 2);
    expect(w).toBeLessThan(-71.085);
    expect(e).toBeGreaterThan(-71.075);
    expect(heightM).toBeGreaterThan(50); // at least the radius on both sides
  });
});

describe('staticMapRequest', () => {
  const parcels = [squareParcel('0000000001', -71.081, 42.3501, 0), squareParcel('0000000002', -71.079, 42.3498, 8)];

  test('draws street, parcels and each utility relation in its colour, under the URL limit', () => {
    const req = staticMapRequest(fakeStreet(), parcels, fakeUtilities(), 25, tokenLength);
    expect(req.urlWithoutToken).toStartWith('https://api.mapbox.com/styles/v1/mapbox/light-v11/static/geojson(');
    expect(req.urlWithoutToken).toContain(`/${IMAGE_WIDTH}x${MAP_HEIGHT}?attribution=false&logo=true`);
    expect(req.urlWithoutToken).not.toContain('access_token');
    expect(req.urlWithoutToken.length + '&access_token='.length + tokenLength).toBeLessThanOrEqual(MAPBOX_MAX_URL_LENGTH);
    expect(req.parcelsDrawn).toBe(2);

    const { features } = overlayOf(req.urlWithoutToken);
    const colorOf = (f: (typeof features)[number]) => f.properties.fill ?? f.properties.stroke;
    expect(features.map((f) => [f.geometry.type, colorOf(f)])).toEqual([
      ['MultiPolygon', COLORS.parcels],
      ['MultiLineString', COLORS.street],
      ['MultiPolygon', COLORS.nearby], // the substation
      ['MultiLineString', COLORS.nearby],
      ['MultiLineString', COLORS.crosses],
      ['MultiLineString', COLORS.runs_along], // last, so on top
    ]);
    expect(features[0]!.geometry.coordinates).toHaveLength(2); // one polygon per parcel
  });

  test('cuts a long utility to the frame instead of sending all of it', () => {
    const req = staticMapRequest(fakeStreet(), [], fakeUtilities(), 25, tokenLength);
    const [w, s, e, n] = req.bbox;
    const cable = overlayOf(req.urlWithoutToken).features.at(-1)!.geometry.coordinates as [number, number][][];
    const slack = 0.03 * (e - w);
    for (const [lng, lat] of cable.flat()) {
      expect(lng).toBeWithin(w - slack, e + slack);
      expect(lat).toBeWithin(s - slack, n + slack);
    }
  });

  test('a street with thousands of parcels still fits: the smallest are left out and counted', () => {
    const many = Array.from({ length: 3000 }, (_, i) =>
      squareParcel(String(i).padStart(10, '0'), -71.085 + (i % 300) * 0.00003, 42.3499 + Math.floor(i / 300) * 0.00002, 5, 0.00002 + (i % 7) * 0.000005),
    );
    const req = staticMapRequest(fakeStreet(), many, fakeUtilities(), 25, tokenLength);
    expect(req.urlWithoutToken.length + '&access_token='.length + tokenLength).toBeLessThanOrEqual(MAPBOX_MAX_URL_LENGTH);
    expect(req.parcelsDrawn).toBeGreaterThan(0);
    expect(req.parcelsDrawn).toBeLessThan(3000);
    expect(req.toleranceM).toBeGreaterThan(0);
  });
});

describe('renderSnapshot', () => {
  const req = () => staticMapRequest(fakeStreet(), [], fakeUtilities(), 25, tokenLength);

  test('asks Mapbox with the token and returns the map with the legend strip below it', async () => {
    const mapbox = fakeMapbox();
    const image = await renderSnapshot(req(), { title: 'Boylston St (Boston): within 25 m', radiusM: 25 }, FAKE_TOKEN, mapbox.fetch);
    expect(mapbox.urls).toHaveLength(1);
    expect(mapbox.urls[0]).toEndWith(`&access_token=${FAKE_TOKEN}`);

    const png = PNG.sync.read(image.png);
    expect([png.width, png.height]).toEqual([IMAGE_WIDTH, image.height]);
    expect(png.height).toBeGreaterThan(MAP_HEIGHT + 40);
    // Each legend colour appears in the strip.
    const stripColors = new Set<string>();
    for (let y = MAP_HEIGHT; y < png.height; y++)
      for (let x = 0; x < png.width; x++) {
        const i = (y * png.width + x) * 4;
        stripColors.add(`${png.data[i]},${png.data[i + 1]},${png.data[i + 2]}`);
      }
    for (const hex of [COLORS.street, COLORS.runs_along, COLORS.crosses, COLORS.nearby]) {
      expect(stripColors.has(rgb(hex).join(','))).toBe(true);
    }
  });

  test('a Mapbox refusal becomes a SnapshotError without the token, even if Mapbox repeats it', async () => {
    const mapbox = fakeMapbox({ status: 401, message: `Not Authorized - Invalid Token ${FAKE_TOKEN}` });
    const error = await renderSnapshot(req(), { title: 't', radiusM: 25 }, FAKE_TOKEN, mapbox.fetch).catch((e) => e);
    expect(error).toBeInstanceOf(SnapshotError);
    expect(error.message).toContain('HTTP 401');
    expect(error.message).toContain('Not Authorized');
    expect(error.message).not.toContain(FAKE_TOKEN);
  });

  test('a network failure that quotes the URL becomes an error without the token', async () => {
    const error = await renderSnapshot(req(), { title: 't', radiusM: 25 }, FAKE_TOKEN, fakeMapbox('network').fetch).catch((e) => e);
    expect(error).toBeInstanceOf(SnapshotError);
    expect(error.message).not.toContain(FAKE_TOKEN);
    expect(error.message).not.toContain('api.mapbox.com');
  });
});

describe('legend', () => {
  test('adds a strip below the map, keeping the map pixels', () => {
    const out = addLegend(solidPng(400, 300, [10, 20, 30]), {
      title: 'A very long title that cannot possibly fit in four hundred pixels at this size',
      items: [{ label: 'Street', color: rgb('#0284c7'), shape: 'line' }],
      attribution: '© OpenStreetMap © Mapbox',
    });
    const png = PNG.sync.read(out.png);
    expect(png.width).toBe(400);
    expect(png.height).toBeGreaterThan(300);
    expect([...png.data.subarray(0, 3)]).toEqual([10, 20, 30]);
  });

  test('draws © and plain ASCII, with accents and curly punctuation made plain', () => {
    expect(plainText('Café – “Quincy” Market’s')).toBe('Cafe - "Quincy" Market\'s');
    expect(textWidth('©', 2)).toBe(14); // seven columns
    expect(textWidth('ab', 2)).toBe(22); // 5 + 1 gap + 5 columns, doubled
  });
});
