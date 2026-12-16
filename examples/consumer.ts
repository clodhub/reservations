import { createReservations, type CheckoutSummary, type ReservationsDeps } from "../implementation/server/index.ts";

type Answer = { status: number; body: unknown };

// The storefront's booking routes over the service: the form asks quote and posts to reserve, the payment webhook passes
// reservation checkouts to paid, the success page asks status, the customer's link shows the booking by its id and token, and
// the cancellation page uses preview and cancel.
export async function bookingRoutes(deps: ReservationsDeps, site: string): Promise<{
  availability(query: URLSearchParams): Promise<Answer>;
  quote(body: unknown): Promise<Answer>;
  reserve(body: unknown, prefix: string): Promise<Answer>;
  booking(query: URLSearchParams): Promise<Answer>;
  paid(summary: CheckoutSummary): Promise<string>;
  status(query: URLSearchParams): Promise<Answer>;
  preview(query: URLSearchParams): Promise<Answer>;
  cancel(body: unknown): Promise<Answer>;
}> {
  const reservations = createReservations(deps);
  await reservations.ensureIndexes();
  const notFound = { status: 404, body: { error: "not_found" } };
  return {
    // GET /api/availability?date=2026-05-06&minutes=60&travel=1
    async availability(query) {
      if (query.get("info") === "schedule") return { status: 200, body: await reservations.scheduleInfo() };
      const result = await reservations.availability({ date: query.get("date"), minutes: query.get("minutes"), travel: query.get("travel") === "1" });
      return result.ok ? { status: 200, body: result } : { status: result.status, body: { code: result.code } };
    },
    // POST /api/reserve/quote
    async quote(body) {
      const result = await reservations.quote(body);
      return result.ok ? { status: 200, body: result } : { status: result.status, body: { code: result.code } };
    },
    // POST /api/reserve: the customer keeps the booking's id and token.
    async reserve(body, prefix) {
      const result = await reservations.reserve(body, {
        kind: "checkout", successUrl: `${site}${prefix}/reserve/success?checkout={CHECKOUT_ID}`, cancelUrl: `${site}${prefix}/reserve/cancelled`,
      });
      if (!result.ok) return { status: result.status, body: { code: result.code } };
      if (result.kind === "ignored") return { status: 200, body: { url: result.path } };
      const booking = { id: result.id, token: result.token };
      if (result.kind === "confirmed") return { status: 200, body: { ...booking, confirmed: true } };
      return { status: 200, body: { ...booking, url: result.kind === "checkout" ? result.checkout.url : null } };
    },
    // GET /api/booking?id=<id>&token=<token>
    async booking(query) {
      const found = await reservations.find(query.get("id"), query.get("token"));
      return found === null ? notFound : { status: 200, body: found };
    },
    // The payment webhook, for checkouts whose metadata.kind is reservation.
    async paid(summary) {
      return (await reservations.confirmPayment(summary)).outcome;
    },
    // GET /api/reservations/status?checkout=<id>
    async status(query) {
      const found = await reservations.status(query.get("checkout"));
      return found === null ? notFound : { status: 200, body: found };
    },
    // GET /api/reservations/cancel?token=<token>
    async preview(query) {
      const found = await reservations.preview(query.get("token"));
      return found === null ? notFound : { status: 200, body: found };
    },
    // POST /api/reservations/cancel with {"token": "..."}
    async cancel(body) {
      const result = await reservations.cancel((body as { token?: unknown } | null)?.token);
      return result.ok ? { status: 200, body: result } : { status: result.status, body: { code: result.code } };
    },
  };
}
