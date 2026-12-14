import { describe, expect, it } from "vitest";
import { parseAbcSearch } from "./abc";

const trip = (over: Record<string, unknown>) => ({
  uuid: "u1",
  stageId: "s1",
  serviceName: "LAGOS TO OWERRI SPRINTER - MORNING",
  coachType: "SPRINTER SERVICE 14 SEATER",
  noOfSeats: 14,
  departure: "2026-09-14T05:30:31.986+00:00",
  serviceCalendars: [{ tripDate: "2026-12-16T08:00:00+00:00" }],
  pickUpDate: "2026-12-16T05:30:00Z",
  adultFare: 60000,
  availableSeat: 10,
  currency: "NGN",
  status: "Active",
  coachImage: "https://example.com/coach.png",
  ...over,
});

describe("ABC search", () => {
  it("reads fare, seats and the boarding time in Lagos time", () => {
    const [t] = parseAbcSearch(
      { data: { "2026-12-16": [trip({})] } },
      "2026-12-16"
    );
    expect(t).toMatchObject({
      departure: "2026-12-16 06:30",
      fare: 60000,
      seatsAvailable: 10,
      seatsTotal: 14,
      soldOut: false,
      vehicle: "SPRINTER SERVICE 14 SEATER",
      vehicleImage: "https://example.com/coach.png",
    });
  });

  it("leaves out trips with no fare and marks full buses sold out", () => {
    const trips = parseAbcSearch(
      {
        data: {
          "2026-12-16": [
            trip({ uuid: "a", adultFare: 0 }),
            trip({ uuid: "b", adultFare: null }),
            trip({ uuid: "c", availableSeat: 0 }),
          ],
        },
      },
      "2026-12-16"
    );
    expect(trips).toHaveLength(1);
    expect(trips[0].soldOut).toBe(true);
  });

  it("falls back to the trip day plus the schedule's time when there's no pick-up time", () => {
    const [t] = parseAbcSearch(
      { data: { "2026-12-16": [trip({ pickUpDate: null })] } },
      "2026-12-16"
    );
    expect(t.departure).toBe("2026-12-16 06:30");
  });

  it("returns nothing for a day with no trips, and fails loudly on a changed API", () => {
    expect(parseAbcSearch({ data: {} }, "2026-12-16")).toEqual([]);
    expect(() => parseAbcSearch({ reservations: [] }, "2026-12-16")).toThrow();
  });
});
