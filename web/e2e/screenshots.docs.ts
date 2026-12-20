// Makes the README images: docs/images/hero.png and docs/images/demo.gif.
// Run `bun run screenshots` in web/ (needs ffmpeg, and the database, API and Vite running with
// the utilities seeded; see playwright.config.ts). Not a test: nothing else runs it.
//
// Each step waits for the map to be idle (camera still, every tile and source loaded), so no
// image shows a blank or half-drawn map. The map comes from window.__map, which MapView sets
// on the dev server only.
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const IMAGES = fileURLToPath(new URL('../../docs/images/', import.meta.url));
const FRAMES = fileURLToPath(new URL('../test-results/demo-frames/', import.meta.url));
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

test('demo GIF: Boylston St, parcels 10 to 50 m, utilities 10 to 100 m, cable and substation', async ({ browser }) => {
  rmSync(FRAMES, { recursive: true, force: true });
  mkdirSync(FRAMES, { recursive: true });
  const list = await withPage(browser, async (page) => {
    await page.addInitScript(showCursor); // headless screenshots have no mouse pointer
    const pause = (ms: number) => page.waitForTimeout(ms);
    await openApp(page);
    await startWithParcelsAt10m(page);
    await page.mouse.move(700, 420);
    const recording = await startScreencast(page);

    // 1. Type "boyl" and pick Boylston St (Boston): the map flies there, parcels appear.
    await pause(500);
    const search = page.getByRole('searchbox');
    await glideTo(page, search);
    await search.click();
    await page.keyboard.type('boyl', { delay: 150 });
    const street = page.getByRole('button', { name: BOYLSTON_ST });
    await expect(street).toBeVisible();
    await pause(800);
    await glideTo(page, street);
    await street.click();
    await waitForParcels(page);
    await pause(1000);

    // 2. Drag the parcel slider from 10 to 50 m: the count updates.
    const slider = page.getByRole('slider');
    await dragSlider(page, slider, 10, 50);
    await expect(slider).toHaveValue('50');
    await waitForParcels(page);
    await pause(1100);

    // 3. Utilities on, then step the distance 10 -> 100 m: the count and conflicts update.
    const toggle = page.getByRole('checkbox', { name: /Utilities/ });
    await glideTo(page, toggle);
    await toggle.check();
    await waitForUtilities(page, 10);
    await pause(1000);
    for (const m of [25, 50, 100]) {
      await chooseUtilityDistance(page, m, { glide: true });
      await waitForUtilities(page, m);
      await pause(m === 100 ? 1000 : 500);
    }

    // Zoom to the stretch around Massachusetts Ave, where the cable and the substation are.
    await page.mouse.move(VIEWPORT.width - 200, VIEWPORT.height - 120, { steps: 10 });
    await page.evaluate(
      ({ bounds, padding }) => window.__map!.fitBounds(bounds, { padding, duration: 1100 }),
      { bounds: CLOSE_UP, padding: CLOSE_UP_PADDING },
    );
    await waitForMapIdle(page);
    await expectOsmCredit(page);
    await pause(300);

    // 4. Click the underground cable, then the substation: each opens its card.
    const cable = await findUtilityClick(page, CABLE_OSM_ID);
    await page.mouse.move(cable.x, cable.y, { steps: 18 });
    await pause(250);
    await page.mouse.click(cable.x, cable.y);
    await waitForUtilityCard(page, /115kV underground transmission cables/);
    await waitForMapIdle(page);
    await pause(1800);
    const substation = await findUtilityClick(page, SUBSTATION_OSM_ID);
    await page.mouse.move(substation.x, substation.y, { steps: 18 });
    await pause(250);
    await page.mouse.click(substation.x, substation.y);
    await waitForUtilityCard(page, /MBTA/);
    await waitForMapIdle(page);
    await pause(1800);

    // 5. Utilities off again: the layer, its card and its credit go away.
    await glideTo(page, toggle);
    await toggle.uncheck();
    await expect(page.getByRole('region', { name: 'Selected utility' })).toHaveCount(0);
    await waitForMapIdle(page);
    await pause(1200);

    return recording.stop();
  });
  // 10 fps at 1280 px wide (the 2x frames scaled down with lanczos, so text stays crisp),
  // one palette for the whole GIF, and only changed rectangles stored per frame.
  const filters =
    'fps=10,scale=1280:-1:flags=lanczos,split[a][b];' +
    '[a]palettegen=max_colors=128:stats_mode=full[p];' +
    '[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle';
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf', filters, `${IMAGES}demo.gif`]);
});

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

/**
 * Before the GIF records: pick Boylston St once to set the parcel slider to 10 m (the app starts
 * at 50, and the slider keeps its value across streets), then clear the street, the search box
 * and the camera, so the recording starts from all of Boston with nothing selected.
 */
async function startWithParcelsAt10m(page: Page) {
  await page.getByRole('searchbox').fill('boylston');
  await page.getByRole('button', { name: BOYLSTON_ST }).click();
  await waitForParcels(page);
  await setParcelDistance(page, 10);
  await page.getByRole('button', { name: 'Clear Boylston St' }).click();
  await page.getByRole('searchbox').fill('');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__map!.jumpTo({ center: [-71.0589, 42.3601], zoom: 12 }));
  await waitForMapIdle(page);
}

/** Sets the parcel slider with the keyboard (Home is its minimum, 10 m). */
async function setParcelDistance(page: Page, meters: 10) {
  const slider = page.getByRole('slider');
  await slider.focus();
  await page.keyboard.press('Home');
  await expect(slider).toHaveValue(String(meters));
  await slider.blur();
}

/** Presses a utilities distance button, gliding the pointer there first in the GIF. */
async function chooseUtilityDistance(page: Page, meters: number, { glide = false } = {}) {
  const button = page.getByRole('group', { name: 'Utilities within' }).getByRole('button', { name: `${meters} m`, exact: true });
  if (glide) await glideTo(page, button);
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

/** Drags the range thumb from one value to another, like a user would. */
async function dragSlider(page: Page, slider: Locator, from: number, to: number) {
  const box = await slider.boundingBox();
  if (!box) throw new Error('slider not visible');
  const [min, max] = await slider.evaluate((el: HTMLInputElement) => [Number(el.min), Number(el.max)]);
  const thumb = 16; // Chrome's default range thumb width, in px
  const xOf = (value: number) => box.x + thumb / 2 + ((value - min) / (max - min)) * (box.width - thumb);
  const y = box.y + box.height / 2;
  await page.mouse.move(xOf(from), y, { steps: 20 });
  await page.waitForTimeout(300);
  await page.mouse.down();
  await page.mouse.move(xOf(to), y, { steps: 25 });
  await page.mouse.up();
  // Snap exactly to `to` if the drag landed a step off (the thumb is a few px wide).
  const value = Number(await slider.inputValue());
  for (let i = 0; i < Math.abs(to - value) / 10; i++) await slider.press(to > value ? 'ArrowRight' : 'ArrowLeft');
}

/** Moves the mouse smoothly to the middle of an element, so the GIF shows where it goes. */
async function glideTo(page: Page, locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('element not visible');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 20 });
  await page.waitForTimeout(200);
}

// ---------- recording ----------

/** Draws a mouse pointer that follows the real (invisible, headless) one, with a ring on
 *  each click. Runs in the page, before the app's own scripts. */
function showCursor() {
  addEventListener('DOMContentLoaded', () => {
    const pointer = document.createElement('div');
    pointer.innerHTML =
      '<svg width="24" height="24" viewBox="0 0 24 24"><path d="M4 2.5v17l4.6-4.4 3 6.6 2.8-1.3-3-6.4H18z" ' +
      'fill="#0f172a" stroke="#ffffff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    Object.assign(pointer.style, {
      position: 'fixed', left: '0', top: '0', zIndex: '2147483647', pointerEvents: 'none',
      transform: 'translate(-50px, -50px)', filter: 'drop-shadow(0 1px 1.5px rgb(0 0 0 / 0.35))',
    });
    document.body.append(pointer);
    addEventListener('mousemove', (e) => (pointer.style.transform = `translate(${e.clientX - 4}px, ${e.clientY - 2.5}px)`), true);
    addEventListener('mousedown', (e) => {
      const ring = document.createElement('div');
      Object.assign(ring.style, {
        position: 'fixed', left: `${e.clientX - 14}px`, top: `${e.clientY - 14}px`, width: '28px', height: '28px',
        borderRadius: '50%', border: '3px solid #0284c7', zIndex: '2147483646', pointerEvents: 'none',
        transition: 'transform 450ms ease-out, opacity 450ms ease-out',
      });
      document.body.append(ring);
      requestAnimationFrame(() => Object.assign(ring.style, { transform: 'scale(1.8)', opacity: '0' }));
      setTimeout(() => ring.remove(), 500);
    }, true);
  });
}

/**
 * Records the page as 2x screenshots over CDP (Chrome's screencast and Playwright's video are
 * 1x, too soft for text). Each frame keeps the time it was taken; stop() writes an ffmpeg
 * concat list with each frame's duration, so the GIF plays in real time.
 */
async function startScreencast(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const shots: { file: string; at: number }[] = [];
  const clip = { x: 0, y: 0, ...VIEWPORT, scale: 2 }; // without scale, CDP returns 1x pixels
  let recording = true;
  const loop = (async () => {
    // A failed step closes the page mid-capture; the capture then rejects and recording ends.
    while (recording && !page.isClosed()) {
      const at = Date.now() / 1000;
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, clip }).catch(() => null);
      if (!shot) break;
      const { data } = shot;
      const file = `${FRAMES}f${String(shots.length).padStart(5, '0')}.png`;
      writeFileSync(file, Buffer.from(data, 'base64'));
      shots.push({ file, at });
    }
  })();
  return {
    async stop(): Promise<string> {
      recording = false;
      await loop;
      const last = shots.at(-1);
      if (!last) throw new Error('no frames were captured');
      const end = last.at + 0.5; // hold the last frame briefly
      const lines = shots.map((s, i) => `file '${s.file}'\nduration ${((shots[i + 1]?.at ?? end) - s.at).toFixed(3)}`);
      const list = `${FRAMES}frames.txt`;
      writeFileSync(list, `${lines.join('\n')}\nfile '${last.file}'\n`);
      return list;
    },
  };
}
