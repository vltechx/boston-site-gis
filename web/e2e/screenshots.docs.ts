// Makes the README images: docs/images/hero.png and docs/images/demo.gif.
// Run `bun run screenshots` in web/ (needs ffmpeg, and the database, API and Vite running; see
// playwright.config.ts). Not a test: nothing else runs it.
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
/** Map-container x where the floating panel ends: parcels left of it are under the cards. */
const PANEL_RIGHT = 12 + 320 + 24;
/** The hero's view: Boylston St through Back Bay's Copley stretch, Gloucester St to Berkeley
 *  St, close enough that lots and their distance colors read clearly. [[west, south], [east, north]] */
const HERO_BOUNDS: [[number, number], [number, number]] = [
  [-71.0845, 42.3466],
  [-71.0716, 42.3524],
];

test('hero: Boylston St at 50 m with one parcel selected', ({ browser }) =>
  withPage(browser, async (page) => {
    mkdirSync(IMAGES, { recursive: true });
    await openApp(page);

    await page.getByRole('searchbox').fill('boylston');
    await page.getByRole('button', { name: BOYLSTON_ST }).click();
    await waitForParcels(page);
    // The app fits all 4.4 km of the street; zoom in on its Back Bay stretch instead.
    await page.evaluate((bounds) => {
      window.__map!.fitBounds(bounds, { padding: { top: 40, right: 60, bottom: 40, left: 380 }, duration: 0 });
    }, HERO_BOUNDS);
    await waitForMapIdle(page);

    const target = await findParcel(page, { maxDistanceM: 20, targetSize: 50 });
    await page.mouse.click(target.x, target.y);
    await waitForParcelCard(page, target.parcelId);
    await page.mouse.move(VIEWPORT.width - 20, VIEWPORT.height - 60); // no hover effects
    await waitForMapIdle(page);
    await page.screenshot({ path: `${IMAGES}hero.png` });
  }),
);

test('demo GIF: search, pick Boylston St, widen to 150 m, open a parcel', async ({ browser }) => {
  rmSync(FRAMES, { recursive: true, force: true });
  mkdirSync(FRAMES, { recursive: true });
  const list = await withPage(browser, async (page) => {
    await page.addInitScript(showCursor); // headless screenshots have no mouse pointer
    const pause = (ms: number) => page.waitForTimeout(ms);
    await openApp(page);
    await page.mouse.move(700, 420);
    const recording = await startScreencast(page);

    // 1. Type "boyl": the debounced search lists matching streets with their neighborhoods.
    await pause(900);
    const search = page.getByRole('searchbox');
    await glideTo(page, search);
    await search.click();
    await page.keyboard.type('boyl', { delay: 200 });
    const street = page.getByRole('button', { name: BOYLSTON_ST });
    await expect(street).toBeVisible();
    await pause(1300);

    // 2. Pick Boylston St: the map flies to it, and parcels within 50 m appear.
    await glideTo(page, street);
    await street.click();
    await waitForParcels(page);
    await pause(1800);

    // 3. Drag the slider from 50 to 150 m: one request when it settles, then the new count.
    const slider = page.getByRole('slider');
    await dragSlider(page, slider, 50, 150);
    await expect(slider).toHaveValue('150');
    await waitForParcels(page);
    await pause(2000);

    // 4. Click a parcel near the street: outlined on the map, details in a card.
    const target = await findParcel(page, { maxDistanceM: 20, targetSize: 70 });
    await page.mouse.move(target.x, target.y, { steps: 18 });
    await pause(250);
    await page.mouse.click(target.x, target.y);
    await waitForParcelCard(page, target.parcelId);
    await waitForMapIdle(page);
    await pause(2600);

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

async function waitForParcelCard(page: Page, parcelId: string) {
  const card = page.getByRole('region', { name: 'Selected parcel' });
  await expect(card).toContainText(`Parcel ${parcelId}`);
  await expect(card).not.toContainText('…'); // type and area have arrived
}

/**
 * A point on a parcel worth clicking: within maxDistanceM of the street, wholly on screen
 * beside the panel, compact (it fills at least half of its bounding box, so no long strips),
 * and about targetSize grid samples big (one sample per 8 x 8 px): large enough that its
 * outline is easy to see, but a building lot rather than a rail yard. Samples the rendered
 * parcel layer on a grid and returns the sample nearest the middle of that parcel's samples.
 */
async function findParcel(page: Page, { maxDistanceM, targetSize }: { maxDistanceM: number; targetSize: number }) {
  const result = await page.evaluate(
    ({ left, maxDistanceM, targetSize }) => {
      const map = window.__map!;
      const box = map.getContainer().getBoundingClientRect();
      const STEP = 8;
      const [x0, x1, y0, y1] = [left, box.width - 70, 30, box.height - 40];
      const samples = new Map<string, [number, number][]>();
      for (let y = y0; y < y1; y += STEP) {
        for (let x = x0; x < x1; x += STEP) {
          const [feature] = map.queryRenderedFeatures([x, y], { layers: ['nearby-parcels-fill'] });
          const props = feature?.properties;
          if (!props || typeof props['parcelId'] !== 'string' || Number(props['distanceM']) > maxDistanceM) continue;
          const list = samples.get(props['parcelId']) ?? [];
          list.push([x, y]);
          samples.set(props['parcelId'], list);
        }
      }
      const candidates = [...samples].map(([parcelId, points]) => {
        const xs = points.map((p) => p[0]);
        const ys = points.map((p) => p[1]);
        const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        const boxSamples = ((maxX - minX) / STEP + 1) * ((maxY - minY) / STEP + 1);
        return {
          parcelId,
          points,
          size: points.length,
          fill: points.length / boxSamples, // 1 = fills its bounding box; a thin diagonal strip is near 0
          onScreen: minX > x0 && maxX < x1 - STEP && minY > y0 && maxY < y1 - STEP,
        };
      });
      const misfit = (n: number) => Math.abs(Math.log(n / targetSize)); // 2x too big = 2x too small
      const best = candidates
        .filter((c) => c.onScreen && c.size >= targetSize / 3 && c.fill >= 0.5)
        .sort((a, b) => misfit(a.size) - misfit(b.size))[0];
      // For the error message: the biggest candidates and why they did not qualify.
      const seen = candidates
        .sort((a, b) => b.size - a.size)
        .slice(0, 6)
        .map((c) => `${c.parcelId}: ${c.size} samples, fill ${c.fill.toFixed(2)}${c.onScreen ? '' : ', cut off'}`);
      if (!best) return { found: null, seen };
      const mx = best.points.reduce((s, p) => s + p[0], 0) / best.size;
      const my = best.points.reduce((s, p) => s + p[1], 0) / best.size;
      const [x, y] = best.points.reduce((a, p) => (Math.hypot(p[0] - mx, p[1] - my) < Math.hypot(a[0] - mx, a[1] - my) ? p : a));
      return { found: { parcelId: best.parcelId, x: box.left + x, y: box.top + y }, seen };
    },
    { left: PANEL_RIGHT, maxDistanceM, targetSize },
  );
  if (!result.found) {
    throw new Error(
      `no compact, fully visible parcel within ${maxDistanceM} m of about ${targetSize} samples. ` +
        `Largest seen: ${result.seen.join('; ') || 'none'}`,
    );
  }
  return result.found;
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
  await page.waitForTimeout(400);
  await page.mouse.down();
  await page.mouse.move(xOf(to), y, { steps: 40 });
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
