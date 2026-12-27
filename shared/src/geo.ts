/**
 * Delivery ETA = preparation time + estimated travel time.
 * Travel is a deterministic estimate, NOT a routing result:
 *   great-circle distance x 1.3 (road detour factor) / 25 km/h (city two-wheeler).
 */
export const ROAD_FACTOR = 1.3;
export const SPEED_KMPH = 25;
export interface Point { lat: number; lng: number }

export function haversineKm(a: Point, b: Point): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
export function travelEstimate(from: Point, to: Point): { distance_km: number; travel_minutes: number } {
  const road = haversineKm(from, to) * ROAD_FACTOR;
  return { distance_km: Math.round(road * 10) / 10, travel_minutes: Math.ceil((road / SPEED_KMPH) * 60) };
}
