// The one owner of clicks on the map. Parcels and utilities overlap (a cable crosses parcels),
// so if each layer handled its own clicks, one click could select both. This component checks
// the layers in priority order and reports a single pick. Renders no DOM.
import type { MapMouseEvent, PointLike } from 'mapbox-gl';
import { useEffect, useEffectEvent } from 'react';
import { LAYER_IDS, UTILITY_CLICK_LAYERS } from './layerStyle.ts';
import { isMapRemoved, useMap } from './MapContext.ts';

/** What a click landed on. */
export type MapPick = { kind: 'utility'; osmId: string } | { kind: 'parcel'; parcelId: string };

/** Lines are a few pixels wide: accept clicks this close to them. */
const LINE_TOLERANCE_PX = 5;

type MapClicksProps = {
  /** Called with what was clicked, or null for a click on nothing pickable.
   *  (Angular: @Output() pick = new EventEmitter<MapPick | null>()) */
  onPick: (pick: MapPick | null) => void;
};

export function MapClicks({ onPick }: MapClicksProps) {
  const map = useMap();

  /** Utilities win over parcels; only layers currently on the map are queried. */
  function pickAt(point: { x: number; y: number }): MapPick | null {
    const present = (ids: string[]) => ids.filter((id) => map.getLayer(id));
    const box: [PointLike, PointLike] = [
      [point.x - LINE_TOLERANCE_PX, point.y - LINE_TOLERANCE_PX],
      [point.x + LINE_TOLERANCE_PX, point.y + LINE_TOLERANCE_PX],
    ];
    const utilityLayers = present(UTILITY_CLICK_LAYERS);
    const [utility] = utilityLayers.length ? map.queryRenderedFeatures(box, { layers: utilityLayers }) : [];
    const osmId = utility?.properties?.['osmId'];
    if (typeof osmId === 'string') return { kind: 'utility', osmId };

    // Parcels touch each other, so they use the exact point: a box could catch the neighbor.
    const parcelLayers = present([LAYER_IDS.parcelFill]);
    const [parcel] = parcelLayers.length ? map.queryRenderedFeatures([point.x, point.y], { layers: parcelLayers }) : [];
    const parcelId = parcel?.properties?.['parcelId'];
    return typeof parcelId === 'string' ? { kind: 'parcel', parcelId } : null;
  }

  // The listeners are added once per map, yet must call the latest onPick prop. useEffectEvent
  // (React 19.2+) gives a function that always sees the current props but is not a dependency,
  // so the effect doesn't re-subscribe on every render. (Angular has no such problem: an
  // @Output emitter is the same object forever.)
  const handleClick = useEffectEvent((event: MapMouseEvent) => onPick(pickAt(event.point)));
  const handleMove = useEffectEvent((event: MapMouseEvent) => {
    map.getCanvas().style.cursor = pickAt(event.point) ? 'pointer' : '';
  });

  useEffect(() => {
    // off() needs the same function objects that on() got: why they are named consts.
    const onClick = (event: MapMouseEvent) => handleClick(event);
    const onMove = (event: MapMouseEvent) => handleMove(event);
    map.on('click', onClick);
    map.on('mousemove', onMove);
    return () => {
      map.off('click', onClick);
      map.off('mousemove', onMove);
      if (!isMapRemoved(map)) map.getCanvas().style.cursor = '';
    };
  }, [map]); // handleClick and handleMove are Effect Events: deliberately not dependencies

  return null;
}
