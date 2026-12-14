/**
 * ABC Transport (abctransport.com). In December 2026 ABC moved to a new website and booking
 * service (abc-wander-api-prod.fusionintel.io). These are the calls its own search page makes,
 * with no login, cookie or key:
 *
 *   GET /ServiceSchedules/origins                    → departure terminals { id: name }
 *   GET /ServiceSchedules/desinations?OriginId=…     → places from one terminal (sic: "desinations")
 *   GET /ServiceSchedules/v2-search?OriginId=…       → trips by date, with fares and free seats
 *
 * Fares are ABC's adult fare as its site shows it. A trip without a fare is left out.
 */
import { FOREIGN, requestJson } from "./http";
import type { Operator, Stop, Trip } from "./types";

const API = "https://abc-wander-api-prod.fusionintel.io/api/v1";
const SITE = "https://abctransport.com";

/** "Lagos, Jibowu" → "Lagos Jibowu", the form our city matcher reads. */
const stopName = (n: string) => n.replace(/\s*,\s*/g, " ").trim();
/** ABC keeps test terminals in its lists ("QA Test …"); its own site hides them. */
const isTest = (n: string) => /^\s*qa test/i.test(n);

function toStops(data: unknown): Stop[] {
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new Error("ABC terminal list has an unexpected shape (API changed?)");
  return Object.entries(data as Record<string, string>)
    .filter(([, name]) => typeof name === "string" && !isTest(name))
    .map(([id, name]) => ({ id, name: stopName(name) }));
}

let origins: { at: number; list: Stop[] } | null = null;
const destinationCache = new Map<string, { at: number; list: Stop[] }>();
const HOUR = 3_600_000;

/** "YYYY-MM-DD HH:mm" in Lagos time. */
function lagosTime(at: Date) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Lagos",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(at)
      .map(x => [x.type, x.value])
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

const parse = (s: unknown) => {
  if (typeof s !== "string" || !s) return null;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
};

/**
 * When the bus boards, the way ABC's site works it out: the trip's pick-up time; failing that,
 * the trip day's date with the schedule's departure time of day.
 */
function boarding(r: any): Date | null {
  const pick = parse(r.pickUpDate);
  if (pick) return pick;
  const dep = parse(r.departure);
  const day = parse(r.serviceCalendars?.[0]?.tripDate);
  if (!dep || !day) return null;
  return new Date(
    Date.UTC(
      day.getUTCFullYear(),
      day.getUTCMonth(),
      day.getUTCDate(),
      dep.getUTCHours(),
      dep.getUTCMinutes()
    )
  );
}

/** ABC's v2-search answer → our trips for `date`. Exported for tests. */
export function parseAbcSearch(json: any, date: string): Trip[] {
  const days = json?.data;
  if (!days || typeof days !== "object" || Array.isArray(days))
    throw new Error("ABC search response has no data by date (API changed?)");
  const list: any[] = Array.isArray(days[date]) ? days[date] : [];
  const trips: Trip[] = [];
  for (const r of list) {
    const fare = Number(r.adultFare);
    // No fare from ABC, no row: we never fill one in.
    if (!Number.isFinite(fare) || fare <= 0) continue;
    if (r.currency && r.currency !== "NGN") continue;
    if (r.status && String(r.status).toLowerCase() !== "active") continue;
    const at = boarding(r);
    if (!at) continue;
    const departure = lagosTime(at);
    if (!departure.startsWith(date)) continue;
    const free = Number(r.availableSeat);
    const total = Number(r.noOfSeats);
    const seats = Number.isFinite(free) && free >= 0 ? free : null;
    trips.push({
      id: `${r.uuid}|${r.stageId ?? ""}|${date}`,
      departure,
      vehicle: String(r.coachType || r.serviceName || "Bus"),
      vehicleImage: /^https:\/\//.test(r.coachImage ?? "")
        ? String(r.coachImage)
        : null,
      fare,
      listFare: null,
      listFareLabel: null,
      fareNote: null,
      seatsAvailable: seats,
      seatsTotal: Number.isFinite(total) && total > 0 ? total : null,
      soldOut: seats === 0,
      via: [],
      busFinalDestination: null,
      notes: r.serviceName ? [`Service: ${String(r.serviceName).trim()}`] : [],
    });
  }
  return trips.sort((a, b) => a.departure.localeCompare(b.departure));
}

export const abc: Operator = {
  id: "abc",
  name: "ABC Transport",
  website: SITE,
  // ABC's schedules allow booking weeks ahead; past what a service allows it simply returns none.
  maxDaysAhead: 60,

  async origins() {
    if (!origins || Date.now() - origins.at > HOUR) {
      const json = await requestJson(`${API}/ServiceSchedules/origins`);
      origins = {
        at: Date.now(),
        list: toStops(json?.data).filter(s => !FOREIGN.test(s.name)),
      };
    }
    return origins.list;
  },

  async destinations(originId) {
    const hit = destinationCache.get(originId);
    if (hit && Date.now() - hit.at < HOUR) return hit.list;
    const json = await requestJson(
      `${API}/ServiceSchedules/desinations?${new URLSearchParams({ OriginId: originId })}`
    );
    const list = toStops(json?.data);
    destinationCache.set(originId, { at: Date.now(), list });
    return list;
  },

  async search(originId, destinationId, date) {
    const json = await requestJson(
      `${API}/ServiceSchedules/v2-search?${new URLSearchParams({
        OriginId: originId,
        DestinationId: destinationId,
        Passengers: "1",
        TripType: "OneWay",
        "Parameters.MinDate": date,
        "Parameters.MaxDate": date,
        "Parameters.PageSize": "1000",
        "Parameters.PageNumber": "1",
      })}`
    );
    return parseAbcSearch(json, date);
  },
};
