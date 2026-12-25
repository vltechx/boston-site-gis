// Links into the map: ?street=<streetId>&radius=<meters> opens the page zoomed to a street, with
// the parcel slider at the radius. The MCP server's map_link tool builds them.
import { PARCEL_DISTANCE } from './hooks/useParcelsNearStreet.ts';

export type MapLink = { streetId: number; radiusM: number | null };

/** The street and radius in a query string such as "?street=504&radius=50", or null without a
 *  valid street. A radius off the slider's steps or range is moved to the nearest valid value;
 *  a radius that isn't a number is ignored. */
export function readMapLink(search: string): MapLink | null {
  const params = new URLSearchParams(search);
  const street = params.get('street') ?? '';
  if (!/^\d{1,10}$/.test(street)) return null;
  const streetId = Number(street);
  if (streetId < 1 || streetId > 2_147_483_647) return null;

  const rawRadius = params.get('radius')?.trim() ?? '';
  const radius = rawRadius === '' ? Number.NaN : Number(rawRadius);
  if (!Number.isFinite(radius)) return { streetId, radiusM: null };
  const stepped = Math.round(radius / PARCEL_DISTANCE.step) * PARCEL_DISTANCE.step;
  return { streetId, radiusM: Math.min(PARCEL_DISTANCE.max, Math.max(PARCEL_DISTANCE.min, stepped)) };
}

/** Removes the link's parameters from the address bar, so a reload after picking another street
 *  doesn't jump back to the linked one. */
export function clearMapLink(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('street') && !url.searchParams.has('radius')) return;
  url.searchParams.delete('street');
  url.searchParams.delete('radius');
  window.history.replaceState(window.history.state, '', url);
}
