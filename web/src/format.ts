// Display formatting shared by components. (Kept out of component files: Vite's Fast Refresh
// only preserves state across edits in files that export nothing but components.)

/** 79 -> "79 m", 4434 -> "4.4 km" */
export function formatLength(meters: number): string {
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`;
}

/** 1234.5 -> "1,235 m²", 25000 -> "2.50 ha" */
export function formatArea(squareMeters: number): string {
  return squareMeters >= 10_000
    ? `${(squareMeters / 10_000).toFixed(2)} ha`
    : `${Math.round(squareMeters).toLocaleString('en-US')} m²`;
}

/** 0 -> "0 m (touches the street)", 12.3 -> "12.3 m" */
export function formatDistance(meters: number): string {
  return meters === 0 ? '0 m (touches the street)' : `${meters.toFixed(1)} m`;
}

/** OSM voltage tags in volts, possibly several circuits: "345000;115000" -> "345 kV, 115 kV".
 *  Anything that isn't a plain number is shown as tagged. */
export function formatVoltage(tag: string): string {
  return tag
    .split(';')
    .map((part) => {
      const volts = Number(part.trim());
      if (!part.trim() || !Number.isFinite(volts)) return part.trim();
      return volts >= 1000 ? `${(volts / 1000).toLocaleString('en-US')} kV` : `${volts} V`;
    })
    .join(', ');
}
