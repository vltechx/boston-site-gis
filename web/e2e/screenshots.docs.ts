// Makes the README's still image, docs/images/hero.png. (The demo GIF joins a screen recording of
// Claude with a recording of the site; it isn't made here.)
// Run `bun run screenshots` in web/ (needs the database, API and Vite running with the utilities
// seeded; see playwright.config.ts). Not a test: nothing else runs it.
//
// Each step waits for the map to be idle (camera still, every tile and source loaded), so no
// image shows a blank or half-drawn map. The map comes from window.__map, which MapView sets
// on the dev server only.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const IMAGES = fileURLToPath(new URL('../../docs/images/', import.meta.url));
const VIEWPORT = { width: 1280, height: 760 };
/** Boylston St through Back Bay (the data labels it "Boston"), not the Jamaica Plain one, as
 *  its result button reads: name, then neighborhoods and length. */
const BOYLSTON_ST = /^Boylston St\s*Boston ·/;
/** Map-container x where the floating panel ends: anything left of it is under the cards. */
const PANEL_RIGHT = 12 + 320 + 24;
/** The 115 kV underground cable that runs along Boylston St for about 1.6 km (Eversource). */
const CABLE_OSM_ID = 'way/382228670';
/** The MBTA's traction substation near Massachusetts Ave, 30 m from Boylston St. */
const SUBSTATION_OSM_ID = 'way/29805588';
/** The close-up: Boylston St around Massachusetts Ave, with the cable along the street, the MBTA
 *  substation and the Scotia Street substation. [[west, south], [east, north]] */
const CLOSE_UP: [[number, number], [number, number]] = [
  [-71.0898, 42.3456],
  [-71.0810, 42.3496],
];
/** Room around the close-up: the panel takes the left 344 px. */
const CLOSE_UP_PADDING = { top: 50, right: 70, bottom: 50, left: PANEL_RIGHT + 30 };

test('hero: Boylston St, parcels at 10 m, utilities at 100 m, the underground cable selected', ({ browser }) =>
  withPage(browser, async (page) => {
    mkdirSync(IMAGES, { recursive: true });
    await openApp(page);

    await page.getByRole('searchbox').fill('boylston');
    await page.getByRole('button', { name: BOYLSTON_ST }).click();
    await waitForParcels(page);
    await setParcelDistance(page, 10);
    await waitForParcels(page);

    await page.getByRole('checkbox', { name: /Utilities/ }).check();
    await chooseUtilityDistance(page, 100);
    await waitForUtilities(page, 100);
    await page.evaluate(
      ({ bounds, padding }) => window.__map!.fitBounds(bounds, { padding, duration: 0 }),
      { bounds: CLOSE_UP, padding: CLOSE_UP_PADDING },
    );
    await waitForMapIdle(page);

    const cable = await findUtilityClick(page, CABLE_OSM_ID);
    await page.mouse.click(cable.x, cable.y);
    await waitForUtilityCard(page, /115kV underground transmission cables/);
    await expectSubstationVisible(page);
    await expectOsmCredit(page);
    await page.mouse.move(VIEWPORT.width - 20, VIEWPORT.height - 60); // no hover effects
    await waitForMapIdle(page);
    await page.screenshot({ path: `${IMAGES}hero.png` });
  }),
);

// ---------- app steps ----------

/**
 * Opens a 2x page, runs `steps` and always closes the page, also when a step fails. After a
 * failure Playwright writes a snapshot of any page still open to test-results/…/error-context.md,
 * and the map's "Improve this map" link carries the Mapbox token in its URL: closing the page
 * first keeps the token out of that file.
 */
async function withPage<T>(browser: Browser, steps: (page: Page) => Promise<T>): Promise<T> {
  const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 2 });
  try {
    return await steps(page);
  } finally {
    await page.close();
  }
}

async function openApp(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => window.__map !== undefined, null, { timeout: 30_000 });
  await waitForMapIdle(page);
}

/** Waits until the map is idle: no camera movement, every tile and GeoJSON source loaded. */
async function waitForMapIdle(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        // Two frames first, so effects from React's last render (setData, setFilter) have run.
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const map = window.__map!;
            map.once('idle', () => resolve());
            map.triggerRepaint(); // guarantees a render, and so an 'idle' after it
          }),
        );
      }),
  );
}

/** Waits for the street card's parcel count to be final, then for the parcels to be drawn. */
async function waitForParcels(page: Page) {
  const card = page.getByRole('region', { name: 'Selected street' });
  await expect(card.getByText('Loading street…')).toHaveCount(0, { timeout: 30_000 });
  await expect(card.getByText('Loading parcels…')).toHaveCount(0, { timeout: 30_000 });
  await expect(card.getByText(/^[\d,]+ parcels?$/)).toBeVisible();
  await waitForMapIdle(page);
  const drawn = await page.evaluate(() => window.__map!.queryRenderedFeatures({ layers: ['nearby-parcels-fill'] }).length);
  expect(drawn, 'parcels drawn on the map').toBeGreaterThan(0);
}

/** Sets the parcel slider with the keyboard (Home is its minimum, 10 m). */
async function setParcelDistance(page: Page, meters: 10) {
  const slider = page.getByRole('slider');
  await slider.focus();
  await page.keyboard.press('Home');
  await expect(slider).toHaveValue(String(meters));
  await slider.blur();
}

/** Presses a utilities distance button. */
async function chooseUtilityDistance(page: Page, meters: number) {
  const button = page.getByRole('group', { name: 'Utilities within' }).getByRole('button', { name: `${meters} m`, exact: true });
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
}

/** Waits for the utilities count at this distance, then for the utilities to be drawn. */
async function waitForUtilities(page: Page, meters: number) {
  const card = page.getByRole('region', { name: 'Selected street' });
  await expect(card).toContainText(new RegExp(`\\d+ utilit(y|ies) within ${meters} m`), { timeout: 30_000 });
  await expect(card.getByText('Loading…')).toHaveCount(0);
  await waitForMapIdle(page);
  const drawn = await page.evaluate(
    () => window.__map!.queryRenderedFeatures({ layers: ['nearby-utilities-solid-lines', 'nearby-utilities-dashed-lines', 'nearby-utilities-area-fill'] }).length,
  );
  expect(drawn, 'utilities drawn on the map').toBeGreaterThan(0);
}

async function waitForUtilityCard(page: Page, title: RegExp) {
  await expect(page.getByRole('region', { name: 'Selected utility' })).toContainText(title);
}

/** The OpenStreetMap credit for the utilities is in the map's attribution while they are on. */
async function expectOsmCredit(page: Page) {
  await expect(page.locator('.mapboxgl-ctrl-attrib')).toContainText('Utilities © OpenStreetMap contributors');
}

/** The MBTA substation is drawn, clear of the panel. */
async function expectSubstationVisible(page: Page) {
  await findUtilityClick(page, SUBSTATION_OSM_ID);
}

/**
 * A screen point where a click picks this utility, as MapClicks would: it is the first utility
 * under a 10 x 10 px box there, and the point is clear of the panel. Several cables share
 * Boylston St, so not every point on this cable will do. Lines are sampled along their rendered
 * segments; areas at grid points inside them.
 */
async function findUtilityClick(page: Page, osmId: string) {
  const found = await page.evaluate(
    ({ osmId, left }) => {
      const map = window.__map!;
      const box = map.getContainer().getBoundingClientRect();
      const layers = ['nearby-utilities-points', 'nearby-utilities-solid-lines', 'nearby-utilities-dashed-lines', 'nearby-utilities-area-fill']
        .filter((id) => map.getLayer(id));
      const picks = (x: number, y: number) =>
        map.queryRenderedFeatures([[x - 5, y - 5], [x + 5, y + 5]], { layers })[0]?.properties?.['osmId'] === osmId;
      const inView = (x: number, y: number) => x > left + 10 && x < box.width - 70 && y > 40 && y < box.height - 40;

      const candidates: [number, number][] = [];
      for (const f of map.queryRenderedFeatures({ layers }).filter((f) => f.properties?.['osmId'] === osmId)) {
        const g = f.geometry;
        if (g.type === 'LineString' || g.type === 'MultiLineString') {
          const lines = g.type === 'LineString' ? [g.coordinates] : g.coordinates;
          for (const line of lines)
            for (let i = 1; i < line.length; i++) {
              const a = map.project(line[i - 1] as [number, number]);
              const b = map.project(line[i] as [number, number]);
              for (const t of [0.25, 0.5, 0.75]) candidates.push([a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t]);
            }
        } else if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
          const ring = (g.type === 'Polygon' ? g.coordinates[0] : g.coordinates[0]![0])!.map((p) => map.project(p as [number, number]));
          const [x0, x1] = [Math.min(...ring.map((p) => p.x)), Math.max(...ring.map((p) => p.x))];
          const [y0, y1] = [Math.min(...ring.map((p) => p.y)), Math.max(...ring.map((p) => p.y))];
          candidates.push([(x0 + x1) / 2, (y0 + y1) / 2]);
          for (let y = y0; y <= y1; y += 4) for (let x = x0; x <= x1; x += 4) candidates.push([x, y]);
        }
      }
      // Prefer points near the middle of the view, away from the edges and the panel.
      const [cx, cy] = [(left + box.width) / 2, box.height / 2];
      candidates.sort((a, b) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(b[0] - cx, b[1] - cy));
      const hit = candidates.find(([x, y]) => inView(x, y) && picks(x, y));
      return hit ? { x: box.left + hit[0], y: box.top + hit[1] } : null;
    },
    { osmId, left: PANEL_RIGHT },
  );
  if (!found) throw new Error(`${osmId} is not clickable in view, clear of the panel`);
  return found;
}
