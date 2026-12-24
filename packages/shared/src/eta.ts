/**
 * Haversine distance and delivery ETA (SYSTEM_DESIGN.md §3.4):
 *   travel_min = ceil(haversine_km × ROAD_FACTOR / AVG_SPEED_KMH × 60)
 *   eta_min    = prep_minutes + travel_min
 */
import { AVG_SPEED_KMH, ROAD_FACTOR } from './constants.js';

export interface LatLng {
  lat: number;
  lng: number;
}

/** IUGG mean Earth radius. */
export const EARTH_RADIUS_KM = 6371.0088;

const toRad = (deg: number): number => (deg * Math.PI) / 180;

export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface TravelOptions {
  roadFactor?: number;
  speedKmh?: number;
}

export function travelMinutes(distanceKm: number, opts: TravelOptions = {}): number {
  const roadFactor = opts.roadFactor ?? ROAD_FACTOR;
  const speedKmh = opts.speedKmh ?? AVG_SPEED_KMH;
  if (!Number.isFinite(distanceKm) || distanceKm < 0) throw new RangeError('distanceKm must be a finite, non-negative number');
  // Round to 1e-9 first so floating-point noise (39.0000000001) does not add a whole minute.
  const minutes = Math.round(((distanceKm * roadFactor) / speedKmh) * 60 * 1e9) / 1e9;
  return Math.ceil(minutes);
}

export interface EtaInput extends TravelOptions {
  prepMinutes: number;
  from: LatLng;
  to: LatLng;
}

export interface EtaBreakdown {
  distance_km: number;
  prep_minutes: number;
  travel_minutes: number;
  eta_minutes: number;
}

/** ETA = prep_minutes + travel_minutes. distance_km is rounded to 2 decimals for display. */
export function computeEta(input: EtaInput): EtaBreakdown {
  const distance = haversineKm(input.from, input.to);
  const travel = travelMinutes(distance, input);
  const prep = Math.max(0, Math.round(input.prepMinutes));
  return {
    distance_km: Math.round(distance * 100) / 100,
    prep_minutes: prep,
    travel_minutes: travel,
    eta_minutes: prep + travel,
  };
}
