import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createReservations, DEFAULT_DEPOSIT_LABEL, DEFAULT_LABELS, eventText, RESERVATIONS_COLLECTION } from "../implementation/server/index.ts";
import { createDoubles, hours, money, request, SHEET, URLS } from "./fixtures/doubles.ts";
import { bookingRoutes } from "../examples/consumer.ts";

type Options = Parameters<typeof createDoubles>[0];

function shop(options: Options = {}, extra: Record<string, unknown> = {}) {
  const doubles = createDoubles(options);
  let tokens = 0;
  const deps = { newToken: () => `token-${++tokens}`, ...doubles.deps, ...extra };
  return { ...doubles, deps, reservations: createReservations(deps as never) };
}
type Shop = ReturnType<typeof shop>;
const all = (doubles: Shop) => doubles.store.collection(RESERVATIONS_COLLECTION).find({}) as Promise<Array<Record<string, any>>>;
const one = async (doubles: Shop) => (await all(doubles))[0];
const at = (instant: string) => new Date(instant);
const card = (fields: Record<string, unknown>) => ({ expiresAt: at("2027-01-01T00:00:00Z"), ...fields });

async function captured<T>(action: () => Promise<T>): Promise<{ value: T; logged: string[] }> {
  const saved = console.error;
  const logged: string[] = [];
  console.error = (...parts: unknown[]) => logged.push(parts.map((part) => (part instanceof Error ? part.message : String(part))).join(" "));
  try {
    return { value: await action(), logged };
  } finally {
    console.error = saved;
  }
}

// Books the default request and pays its deposit.
async function paidBooking(doubles: Shop, fields: Record<string, unknown> = {}) {
  const result = await doubles.reservations.reserve(request(fields), URLS);
  assert.equal(result.ok && result.kind, "checkout");
  const stored = (await all(doubles)).find((item) => item.status === "awaiting_payment")!;
  const outcome = await doubles.reservations.confirmPayment(doubles.payments.simulated.complete(stored.checkoutId) as never);
  assert.deepEqual(outcome, { outcome: "confirmed" });
  return (await doubles.store.collection(RESERVATIONS_COLLECTION).findOne({ _id: stored._id })) as Record<string, any>;
}

test("the test fixtures are byte copies of the reservations class's doubles and the shared records engine", () => {
  for (const name of ["doubles.ts", "records.ts", "zone.ts"]) {
    assert.deepEqual(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)), readFileSync(new URL(`../classes/reservations-class/${name}`, import.meta.url)), name);
  }
});

test("collaborators are checked when the service is made", () => {
  const { deps } = createDoubles();
  const refused = (change: Record<string, unknown>) => assert.throws(() => createReservations({ ...deps, ...change } as never), RangeError, JSON.stringify(Object.keys(change)));
  refused({ records: undefined });
  refused({ payments: { ...deps.payments, refund: undefined } });
  refused({ payments: { ...deps.payments, createSheetPayment: undefined } });
  refused({ hours: { ...hours, isTime: undefined } });
  refused({ calendar: {} });
  refused({ hours: { ...hours, checkBooking: undefined } });
  refused({ policy: { ...deps.policy, settings: { ...deps.policy.settings, holdMinutes: -1 } } });
  refused({ calendars: { bookings: "", busy: ["bookings"] } });
  refused({ calendars: { bookings: "bookings", busy: [] } });
  refused({ money: { ...money, currency: "GBP" } });
  refused({ giftCards: { ...deps.giftCards, currency: "GBP" } });
  refused({ bookingCalendar: { ...deps.bookingCalendar, timeZone: "Mars/Olympus_Mons" } });
  refused({ siteAddress: "shop.example.com" });
  refused({ homeVisits: { ...deps.homeVisits, base: null } });
  refused({ stepMinutes: 0 });
  refused({ notify: "email" });
  assert.equal(typeof createReservations({ ...deps, siteAddress: "https://shop.example.com/" } as never).reserve, "function");
});

test("the collection's indexes are the source's, with checkoutId and both cancellation secrets unique", async () => {
  const doubles = shop();
  await doubles.reservations.ensureIndexes();
  await doubles.reservations.ensureIndexes();
  assert.deepEqual(await doubles.store.collection(RESERVATIONS_COLLECTION).listIndexes(), [
    { key: { clientEmail: 1 } }, { key: { date: 1, time: 1 } }, { key: { status: 1 } }, { key: { createdAt: -1 } }, { key: { checkoutId: 1 }, sparse: true },
    { key: { cancelToken: 1 }, unique: true, sparse: true }, { key: { ownerCancelToken: 1 }, unique: true, sparse: true },
  ]);
});

test("a filled honeypot answers with the home path of the page's language and stores nothing", async () => {
  const doubles = shop();
  assert.deepEqual(await doubles.reservations.reserve(request({ honeypot: "https://spam.example" }), URLS), { ok: true, kind: "ignored", path: "/en/" });
  assert.deepEqual(await doubles.reservations.reserve({ honeypot: 1, language: "es" }, URLS), { ok: true, kind: "ignored", path: "/" });
  assert.equal((await all(doubles)).length, 0);
  assert.equal(doubles.payments.requests.length, 0);
});

test("missing and malformed fields are refused before anything is stored", async () => {
  const doubles = shop();
  const refused = async (input: unknown, code: string) => assert.deepEqual(await doubles.reservations.reserve(input, URLS), { ok: false, status: 400, code }, code);
  await refused(null, "MISSING_FIELDS");
  await refused(request({ items: undefined }), "MISSING_FIELDS");
  for (const field of ["date", "time"]) await refused(request({ [field]: "" }), "MISSING_FIELDS");
  for (const field of ["name", "phone", "email"]) await refused(request({ [field]: "  " }), "MISSING_FIELDS");
  await refused(request({ date: " " }), "INVALID_FORMAT");
  await refused(request({ items: [] }), "MISSING_FIELDS");
  await refused(request({ items: [{ itemSlug: "example-service-1", minutes: "60" }] }), "MISSING_FIELDS");
  await refused(request({ items: [{ itemSlug: "example-service-1" }] }), "MISSING_FIELDS");
  await refused(request({ items: Array.from({ length: 21 }, () => ({ itemSlug: "example-service-2", minutes: 60 })) }), "MISSING_FIELDS");
  await refused(request({ email: "sam.example.com" }), "INVALID_EMAIL");
  await refused(request({ name: "S".repeat(101) }), "TOO_LONG");
  await refused(request({ message: "m".repeat(2001) }), "TOO_LONG");
  await refused(request({ items: [{ itemSlug: "example-service-3", minutes: 90 }, { itemSlug: "example-service-3", minutes: 90 },
    { itemSlug: "example-service-3", minutes: 90 }, { itemSlug: "example-service-3", minutes: 90 }] }), "INVALID_DURATION");
  assert.equal((await all(doubles)).length, 0);
  await assert.rejects(doubles.reservations.reserve(request(), { successUrl: URLS.successUrl } as never), RangeError);
});

test("the date and time are checked against the lead time and the schedule in force", async () => {
  const doubles = shop();
  const code = async (fields: Record<string, unknown>) => {
    const result = await doubles.reservations.reserve(request(fields), URLS);
    return result.ok ? result.kind : result.code;
  };
  assert.equal(await code({ date: "06/05/2026" }), "INVALID_FORMAT");
  assert.equal(await code({ time: "10h" }), "INVALID_FORMAT");
  assert.equal(await code({ date: "2026-02-30" }), "INVALID_FORMAT");
  assert.equal(await code({ date: "2026-05-04", time: "18:00" }), "TOO_SOON");
  assert.equal(await code({ date: "2026-05-10" }), "CLOSED_DAY");
  assert.equal(await code({ time: "15:00" }), "OUTSIDE_HOURS");
  assert.equal(await code({ time: "20:00" }), "OUTSIDE_HOURS");
  doubles.useSchedule("quiet");
  assert.equal(await code({}), "CLOSED_DAY");
  assert.equal(await code({ date: "2026-05-07", time: "11:00" }), "checkout");
  const later = shop({}, { leadDays: 2 });
  const result = await later.reservations.reserve(request({ date: "2026-05-05" }), URLS);
  assert.deepEqual(result, { ok: false, status: 400, code: "TOO_SOON" });
});

test("every price comes from the catalogue in the booking's language, with the gap between items in its length", async () => {
  const doubles = shop();
  const refused = async (items: unknown) => assert.deepEqual(await doubles.reservations.reserve(request({ items }), URLS), { ok: false, status: 400, code: "UNKNOWN_ITEM" });
  await refused([{ itemSlug: "unknown-service", minutes: 60 }]);
  await refused([{ itemSlug: "example-service-1", minutes: 50 }]);
  await refused([{ itemSlug: "example-service-1", minutes: 45 }, { itemSlug: "example-service-2", minutes: 45 }]);
  const result = await doubles.reservations.reserve(request({ language: "es", items: [{ itemSlug: "example-service-1", minutes: 45, categorySlug: "ignored" },
    { itemSlug: "example-service-2", minutes: 60 }] }), URLS);
  assert.equal(result.ok, true);
  const stored = await one(doubles);
  assert.deepEqual(stored.items, [
    { itemSlug: "example-service-1", itemName: "Servicio de ejemplo 1", categorySlug: "example-category-1", minutes: 45, price: 6000 },
    { itemSlug: "example-service-2", itemName: "Servicio de ejemplo 2", categorySlug: "example-category-2", minutes: 60, price: 9500 },
  ]);
  assert.equal(stored.minutes, 110);
  assert.equal(stored.total, 15500);
  assert.equal(stored.language, "es");
  assert.equal(stored.currency, "EUR");
  assert.deepEqual(stored.startsAt, at("2026-05-06T08:00:00.000Z"));
  // A language the catalogue lacks books in its first language; a regional one in its base language.
  await doubles.reservations.reserve(request({ language: "fr", time: "17:00" }), URLS);
  await doubles.reservations.reserve(request({ language: "es-MX", time: "18:00" }), URLS);
  const languages = (await all(doubles)).map((item) => item.language);
  assert.deepEqual(languages, ["es", "en", "es"]);
});

test("a member code prices the items through member pricing, and an unknown, revoked or lapsed one is refused", async () => {
  const doubles = shop();
  doubles.memberPricing.add({ code: "MEMB-ERAB-CDEF", name: "Alex R.", expiresAt: at("2027-01-01T00:00:00Z"),
    rule: { mode: "discount", discountPercent: 10, itemSlugs: [], categorySlugs: ["example-category-1"], allItems: false } });
  doubles.memberPricing.add({ code: "FIXE-DPRI-CEAA", name: "Jo K.", expiresAt: at("2027-01-01T00:00:00Z"),
    rule: { mode: "custom", discountPercent: 0, itemSlugs: ["example-service-2"], categorySlugs: [], allItems: false, itemPricing: { "example-service-2": { type: "fixed", minutes: 60, price: 5000 } } } });
  doubles.memberPricing.add({ code: "REVO-KEDA-AAAA", status: "revoked", expiresAt: at("2027-01-01T00:00:00Z"), rule: { mode: "discount", discountPercent: 50, itemSlugs: [], categorySlugs: [], allItems: true } });
  doubles.memberPricing.add({ code: "LAPS-EDAA-AAAA", expiresAt: at("2026-05-01T00:00:00Z"), rule: { mode: "discount", discountPercent: 50, itemSlugs: [], categorySlugs: [], allItems: true } });
  const code = async (fields: Record<string, unknown>) => {
    const result = await doubles.reservations.reserve(request(fields), URLS);
    return result.ok ? result.kind : result.code;
  };
  for (const memberCode of ["NOPE-NOPE-NOPE", "REVO-KEDA-AAAA", "LAPS-EDAA-AAAA"]) assert.equal(await code({ memberCode }), "MEMBER_CODE_INVALID");
  assert.equal(await code({ memberCode: " memb-erab-cdef ", items: [{ itemSlug: "example-service-1", minutes: 60 }, { itemSlug: "example-service-2", minutes: 60 }] }), "checkout");
  const discounted = await one(doubles);
  assert.deepEqual(discounted.items.map((item: { price: number }) => item.price), [6300, 9500]);
  assert.equal(discounted.memberCode, "MEMB-ERAB-CDEF");
  assert.equal(discounted.memberName, "Alex R.");
  // A custom plan sells only what it prices, at its own length.
  assert.equal(await code({ memberCode: "FIXE-DPRI-CEAA", items: [{ itemSlug: "example-service-1", minutes: 60 }] }), "UNKNOWN_ITEM");
  assert.equal(await code({ memberCode: "FIXE-DPRI-CEAA", time: "17:00", items: [{ itemSlug: "example-service-2", minutes: 60 }] }), "checkout");
  assert.equal((await all(doubles)).find((item) => item.time === "17:00")!.total, 5000);
  const without = shop({ memberPricing: false });
  assert.deepEqual(await without.reservations.reserve(request({ memberCode: "MEMB-ERAB-CDEF" }), URLS), { ok: false, status: 400, code: "MEMBER_CODE_INVALID" });
});

test("a gift card must be usable, must match an item, and takes its value off the deposit", async () => {
  const doubles = shop();
  doubles.giftCards.add(card({ code: "AMOU-NTCA-RDAA", kind: "amount", amount: 2000 }));
  doubles.giftCards.add(card({ code: "CARD-SECN-DAAA", kind: "item", amount: 7000, itemName: "Example service 2", itemSlug: "example-service-2", minutes: 60 }));
  doubles.giftCards.add(card({ code: "CARD-NAME-DAAA", kind: "item", amount: 7000, itemName: "example service 1", itemSlug: null }));
  doubles.giftCards.add(card({ code: "EXPI-REDA-AAAA", kind: "amount", amount: 2000, expiresAt: at("2026-05-01T00:00:00Z") }));
  doubles.giftCards.add(card({ code: "USED-UPAA-AAAA", kind: "amount", amount: 2000, status: "redeemed", sessionsUsed: 1 }));
  const code = async (fields: Record<string, unknown>) => {
    const result = await doubles.reservations.reserve(request(fields), URLS);
    return result.ok ? result.kind : result.code;
  };
  for (const giftCardCode of ["NOPE-NOPE-NOPE", "EXPI-REDA-AAAA", "USED-UPAA-AAAA"]) assert.equal(await code({ giftCardCode }), "GIFT_CARD_INVALID");
  assert.equal(await code({ giftCardCode: "CARD-SECN-DAAA" }), "GIFT_CARD_NOT_APPLICABLE");
  assert.equal((await all(doubles)).length, 0);
  assert.equal(await code({ giftCardCode: "amou-ntca-rdaa" }), "checkout");
  const amount = await one(doubles);
  assert.deepEqual([amount.giftCardCode, amount.giftCardValue, amount.total, amount.deposit, amount.balance], ["AMOU-NTCA-RDAA", 2000, 7000, 1500, 3500]);
  assert.equal(doubles.payments.requests[0].lineItems[0].amount, 1500);
  // An item card matched by name pays the item's full price: no deposit is left.
  assert.equal(await code({ giftCardCode: "CARD-NAME-DAAA", time: "17:00" }), "confirmed");
  const covered = (await all(doubles)).find((item) => item.time === "17:00")!;
  assert.deepEqual([covered.giftCardValue, covered.deposit, covered.balance, covered.status], [7000, 0, 0, "confirmed"]);
  const without = shop({ giftCards: false });
  assert.deepEqual(await without.reservations.reserve(request({ giftCardCode: "AMOU-NTCA-RDAA" }), URLS), { ok: false, status: 400, code: "GIFT_CARD_INVALID" });
});

test("a gift card is held by confirmed bookings and by checkouts younger than holdMinutes, up to its sessions left", async () => {
  const doubles = shop();
  doubles.giftCards.add(card({ code: "PACK-OFTW-OAAA", kind: "item", amount: 12000, itemName: "Example service 1", itemSlug: "example-service-1", sessionsTotal: 2 }));
  doubles.giftCards.add(card({ code: "AMOU-NTCA-RDAA", kind: "amount", amount: 2000 }));
  const kind = async (fields: Record<string, unknown>) => {
    const result = await doubles.reservations.reserve(request(fields), URLS);
    return result.ok ? result.kind : result.code;
  };
  assert.equal(await kind({ giftCardCode: "PACK-OFTW-OAAA", time: "10:00" }), "confirmed");
  assert.equal(await kind({ giftCardCode: "PACK-OFTW-OAAA", time: "11:00" }), "confirmed");
  assert.equal(await kind({ giftCardCode: "PACK-OFTW-OAAA", time: "12:00" }), "GIFT_CARD_IN_USE");
  assert.equal(await kind({ giftCardCode: "AMOU-NTCA-RDAA", time: "16:00" }), "checkout");
  assert.equal(await kind({ giftCardCode: "AMOU-NTCA-RDAA", time: "17:00" }), "GIFT_CARD_IN_USE");
  doubles.advance(39);
  assert.equal(await kind({ giftCardCode: "AMOU-NTCA-RDAA", time: "17:00" }), "GIFT_CARD_IN_USE");
  doubles.advance(1);
  assert.equal(await kind({ giftCardCode: "AMOU-NTCA-RDAA", time: "17:00" }), "checkout");
  // A checkout that could not be opened holds nothing.
  doubles.payments.fail.push("createCheckout");
  doubles.giftCards.add(card({ code: "THIR-DCAR-DAAA", kind: "amount", amount: 2000 }));
  assert.equal((await captured(() => kind({ giftCardCode: "THIR-DCAR-DAAA", time: "18:00" }))).value, "CHECKOUT_FAILED");
  assert.equal(await kind({ giftCardCode: "THIR-DCAR-DAAA", time: "18:00" }), "checkout");
});

test("bookings made at once with one gift card: the card stays with the first stored, as many as it has sessions left", async () => {
  const doubles = shop();
  doubles.giftCards.add(card({ code: "CARD-SNGL-EAAA", kind: "item", amount: 7000, itemName: "Example service 1", itemSlug: "example-service-1", sessionsTotal: 1 }));
  doubles.giftCards.add(card({ code: "PACK-OFTW-OAAA", kind: "item", amount: 12000, itemName: "Example service 1", itemSlug: "example-service-1", sessionsTotal: 2 }));
  doubles.giftCards.add(card({ code: "AMOU-NTCA-RDAA", kind: "amount", amount: 2000 }));
  const together = (code: string, date: string, times: string[]) =>
    Promise.all(times.map((time) => doubles.reservations.reserve(request({ giftCardCode: code, date, time, email: `sam.${time.replace(":", "")}@example.com` }), URLS)));
  const kinds = (results: Awaited<ReturnType<typeof together>>) => results.map((result) => (result.ok ? result.kind : result.code)).sort();
  assert.deepEqual(kinds(await together("CARD-SNGL-EAAA", "2026-05-06", ["10:00", "11:00", "12:00", "16:00", "17:00"])),
    ["GIFT_CARD_IN_USE", "GIFT_CARD_IN_USE", "GIFT_CARD_IN_USE", "GIFT_CARD_IN_USE", "confirmed"]);
  assert.deepEqual(kinds(await together("PACK-OFTW-OAAA", "2026-05-07", ["10:00", "11:00", "12:00"])), ["GIFT_CARD_IN_USE", "confirmed", "confirmed"]);
  // An amount card whose bookings still owe a deposit is held by their checkouts the same way.
  assert.deepEqual(kinds(await together("AMOU-NTCA-RDAA", "2026-05-08", ["16:00", "17:00"])), ["GIFT_CARD_IN_USE", "checkout"]);
  const stored = await all(doubles);
  for (const code of ["CARD-SNGL-EAAA", "PACK-OFTW-OAAA", "AMOU-NTCA-RDAA"]) {
    assert.equal(stored.filter((item) => item.giftCardCode === code).length, code === "PACK-OFTW-OAAA" ? 2 : 1, `${code}: only the kept bookings are stored`);
  }
  assert.equal(doubles.payments.requests.length, 1, "no checkout is opened for a booking that was taken back");
  assert.equal(doubles.notices.filter((notice) => notice.type === "confirmed").length, 3, "only the kept bookings are confirmed to anyone");
});

test("two server instances, the second's clock behind and its calendar slow: its booking reaches the store last with the earlier createdAt, and is refused", async () => {
  const doubles = shop();
  doubles.giftCards.add(card({ code: "CARD-SNGL-EAAA", kind: "item", amount: 7000, itemName: "Example service 1", itemSlug: "example-service-1", sessionsTotal: 1 }));
  const slow = { ...doubles.calendar, busy: async (query: Parameters<typeof doubles.calendar.busy>[0]) => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    return doubles.calendar.busy(query);
  } };
  const other = createReservations({ ...doubles.deps, calendar: slow, now: () => new Date(doubles.now().getTime() - 5000) } as never);
  const [late, first] = await Promise.all([
    other.reserve(request({ giftCardCode: "CARD-SNGL-EAAA", time: "10:00", email: "ana@example.com" }), URLS),
    doubles.reservations.reserve(request({ giftCardCode: "CARD-SNGL-EAAA", time: "12:00", email: "luis@example.com" }), URLS),
  ]);
  assert.deepEqual([first.ok && first.kind, late], ["confirmed", { ok: false, status: 400, code: "GIFT_CARD_IN_USE" }]);
  assert.deepEqual((await all(doubles)).map((item) => item.clientEmail), ["luis@example.com"]);
});

test("a gift card's lock left by a server that stopped is taken over once it ends; one still held past the wait refuses the booking", async () => {
  const doubles = shop();
  doubles.giftCards.add(card({ code: "PACK-OFTW-OAAA", kind: "item", amount: 12000, itemName: "Example service 1", itemSlug: "example-service-1", sessionsTotal: 2 }));
  const locks = doubles.store.collection("reservationLocks");
  const lock = (owner: string, minutes: number) => locks.insertOne({ _id: "gift-card:PACK-OFTW-OAAA", owner, expiresAt: new Date(doubles.now().getTime() + minutes * 60_000) });
  await lock("stopped", -1);
  const taken = await doubles.reservations.reserve(request({ giftCardCode: "PACK-OFTW-OAAA" }), URLS);
  assert.equal(taken.ok && taken.kind, "confirmed");
  assert.equal(await locks.findOne({ _id: "gift-card:PACK-OFTW-OAAA" }), null, "the booking lets go of the lock");
  await lock("running", 5);
  const refused = await doubles.reservations.reserve(request({ giftCardCode: "PACK-OFTW-OAAA", time: "12:00" }), URLS);
  assert.deepEqual(refused, { ok: false, status: 400, code: "GIFT_CARD_IN_USE" });
  assert.equal((await all(doubles)).length, 1, "nothing is stored for the refused booking");
});

test("the time is checked against every busy calendar just before the booking is stored", async () => {
  const doubles = shop();
  doubles.calendar.block("travel", at("2026-05-06T08:59:00Z"), at("2026-05-06T10:00:00Z"));
  assert.deepEqual(await doubles.reservations.reserve(request(), URLS), { ok: false, status: 409, code: "SLOT_TAKEN" });
  assert.deepEqual(doubles.calendar.busyQueries.at(-1), { calendars: ["bookings", "travel"], from: at("2026-05-06T08:00:00Z"), to: at("2026-05-06T09:00:00Z") });
  assert.equal((await all(doubles)).length, 0);
  assert.equal(doubles.payments.requests.length, 0);
  // A block that only touches the booking leaves it free.
  doubles.calendar.block("bookings", at("2026-05-06T14:00:00Z"), at("2026-05-06T15:00:00Z"));
  assert.equal((await doubles.reservations.reserve(request({ time: "17:00" }), URLS)).ok, true);
});

test("a calendar that cannot be reached lets the booking through, logged", async () => {
  const doubles = shop();
  doubles.calendar.unavailable = true;
  const open = await captured(() => doubles.reservations.reserve(request(), URLS));
  assert.equal(open.value.ok && open.value.kind, "checkout");
  assert.ok(open.logged.some((line) => line.includes("cannot be reached")));
  const throwing = shop({}, { calendar: { busy: async () => { throw new Error("socket hang up"); }, createEvent: async () => null, deleteEvent: async () => false } });
  const result = await captured(() => throwing.reservations.reserve(request(), URLS));
  assert.equal(result.value.ok, true);
  assert.ok(result.logged.some((line) => line.includes("socket hang up")));
});

test("with nothing to pay the booking is confirmed at once: its event, then the confirmed notice", async () => {
  const doubles = shop({ policy: { depositPercent: 0 } });
  const confirmed = await doubles.reservations.reserve(request({ message: "Back pain" }), URLS);
  const stored = await one(doubles);
  assert.deepEqual(confirmed, { ok: true, kind: "confirmed", id: stored._id, token: "token-1" });
  assert.equal(stored.status, "confirmed");
  assert.equal(doubles.payments.requests.length, 0);
  const [[eventId, event]] = [...doubles.calendar.events.entries()];
  assert.deepEqual(stored.calendarEvent, { id: eventId, calendar: "bookings" });
  assert.deepEqual([event.start, event.end, event.timeZone], [at("2026-05-06T08:00:00Z"), at("2026-05-06T09:00:00Z"), "Europe/Madrid"]);
  assert.equal(event.summary, "Example service 1 - Sam P.");
  assert.equal(event.description, "Client: Sam P.\nPhone: +34 600 000 000\nEmail: sam@example.com\nNotes: Back pain\n\nTo collect: €70");
  assert.equal(doubles.notices.length, 1);
  const notice = doubles.notices[0];
  assert.equal(notice.type, "confirmed");
  assert.deepEqual(notice.reservation, stored);
  assert.deepEqual([notice.language, notice.deposit, notice.balance], ["en", 0, 7000]);
  assert.equal(notice.cancelUrl, "https://shop.example.com/en/reservations/cancel?token=token-1");
  assert.equal(notice.ownerCancelUrl, "https://shop.example.com/en/reservations/cancel?token=token-2");
  assert.deepEqual(notice.freeCancellationDeadline, at("2026-05-05T08:00:00Z"));
  const owner = shop({ policy: { depositPercent: 0 } }, { ownerLanguage: "es" });
  await owner.reservations.reserve(request(), URLS);
  assert.equal(owner.notices[0].ownerCancelUrl, "https://shop.example.com/reservations/cancel?token=token-2");
});

test("a failing notice or calendar is logged and never undoes the booking", async () => {
  const doubles = shop({ policy: { depositPercent: 0 } });
  doubles.failNotify(true);
  const notified = await captured(() => doubles.reservations.reserve(request(), URLS));
  assert.deepEqual([notified.value.ok, notified.value.ok && notified.value.kind], [true, "confirmed"]);
  assert.ok(notified.logged.some((line) => line.includes("the mail service is down")));
  assert.equal((await one(doubles)).status, "confirmed");
  doubles.failNotify(false);
  doubles.calendar.unavailable = true;
  const unreachable = await captured(() => doubles.reservations.reserve(request({ time: "17:00" }), URLS));
  assert.deepEqual([unreachable.value.ok, unreachable.value.ok && unreachable.value.kind], [true, "confirmed"]);
  const second = (await all(doubles)).find((item) => item.time === "17:00")!;
  assert.equal(second.calendarEvent, null);
  assert.equal(doubles.notices.at(-1)!.type, "confirmed");
});

test("a deposit opens a checkout for the booking that expires at checkoutExpiry", async () => {
  const doubles = shop();
  const result = await doubles.reservations.reserve(request({ language: "es" }), {
    kind: "checkout", successUrl: "https://shop.example.com/reserve/success?checkout={CHECKOUT_ID}", cancelUrl: "https://shop.example.com/reserve/cancelled" });
  const stored = await one(doubles);
  assert.deepEqual(result, {
    ok: true, kind: "checkout", id: stored._id, token: "token-1", checkout: { id: stored.checkoutId, url: `https://payments.example.com/pay/${stored.checkoutId}` },
  });
  assert.deepEqual(doubles.payments.requests, [{
    lineItems: [{ name: "Depósito de la reserva: 6 de mayo de 2026, 10:00", amount: 3500, quantity: 1 }], customerEmail: "sam@example.com", language: "es",
    metadata: { kind: "reservation", reservationId: stored._id }, successUrl: "https://shop.example.com/reserve/success?checkout={CHECKOUT_ID}",
    cancelUrl: "https://shop.example.com/reserve/cancelled", expiresAt: at("2026-05-04T08:35:00Z"),
  }]);
  assert.deepEqual([stored.status, stored.deposit, stored.balance, stored.cancelToken, stored.ownerCancelToken], ["awaiting_payment", 3500, 3500, "token-1", "token-2"]);
  assert.equal(doubles.notices.length, 0);
  assert.equal(doubles.calendar.events.size, 0);
  assert.deepEqual(await doubles.reservations.status(stored.checkoutId), { status: "awaiting_payment" });
  assert.equal(DEFAULT_DEPOSIT_LABEL.en, "Booking deposit: {date}, {time}");
  const labelled = shop({}, { depositLabel: { en: "Deposit for {time} on {date}" } });
  await labelled.reservations.reserve(request(), URLS);
  assert.equal(labelled.payments.requests[0].lineItems[0].name, "Deposit for 10:00 on May 6, 2026");
});

test("a checkout that cannot be opened is a 500 and the booking is cancelled", async () => {
  const doubles = shop();
  doubles.payments.fail.push("createCheckout");
  const failed = await captured(() => doubles.reservations.reserve(request(), URLS));
  assert.deepEqual(failed.value, { ok: false, status: 500, code: "CHECKOUT_FAILED" });
  assert.ok(failed.logged[0].includes("PROVIDER_ERROR"));
  const stored = await one(doubles);
  assert.deepEqual([stored.status, stored.cancelReason, stored.cancelledBy], ["cancelled", "checkout_failed", "shop"]);
  const down = async () => { throw new Error("network down"); };
  const thrown = shop({}, { payments: { currency: "EUR", createCheckout: down, createSheetPayment: down, refund: async () => ({ ok: true, id: null, already: true }) } });
  assert.deepEqual((await captured(() => thrown.reservations.reserve(request(), URLS))).value, { ok: false, status: 500, code: "CHECKOUT_FAILED" });
  assert.deepEqual((await captured(() => thrown.reservations.reserve(request({ time: "17:00" }), SHEET))).value, { ok: false, status: 500, code: "CHECKOUT_FAILED" });
  await assert.rejects(doubles.reservations.reserve(request(), { successUrl: URLS.successUrl, cancelUrl: URLS.cancelUrl } as never), RangeError);
});

test("an app's payment sheet pays the deposit: a sheet payment in the SDK's API version, which confirms the booking when it succeeds", async () => {
  const doubles = shop();
  const result = await doubles.reservations.reserve(request({ language: "es" }), SHEET);
  const stored = await one(doubles);
  assert.deepEqual(result, {
    ok: true, kind: "sheet", id: stored._id, token: "token-1",
    sheet: { id: "pi_test_1", clientSecret: "pi_test_1_secret", customer: "cus_test_1", ephemeralKey: "ek_test_1" },
  });
  assert.equal(stored.checkoutId, "pi_test_1");
  assert.deepEqual(doubles.payments.sheetRequests, [{
    lineItems: [{ name: "Depósito de la reserva: 6 de mayo de 2026, 10:00", amount: 3500, quantity: 1 }], customerEmail: "sam@example.com",
    metadata: { kind: "reservation", reservationId: stored._id }, ephemeralKeyVersion: "2020-08-27",
  }]);
  assert.equal(doubles.payments.requests.length, 0);
  assert.deepEqual(await doubles.reservations.confirmPayment(doubles.payments.simulated.complete("pi_test_1") as never), { outcome: "confirmed" });
  assert.equal((await one(doubles)).paymentReference, "pi_test_1");
});

test("a booking is read by its id and the customer's token: the policy's answers for now, expired once its payment's end has passed", async () => {
  const doubles = shop();
  const made = await doubles.reservations.reserve(request({ email: " Sam@Example.COM " }), SHEET);
  assert.ok(made.ok && made.kind === "sheet");
  const stored = await one(doubles);
  assert.equal(stored.clientEmail, "sam@example.com");
  const view = await doubles.reservations.find(made.id, made.token);
  assert.deepEqual(view, {
    id: stored._id, token: "token-1", status: "awaiting_payment", language: "en", date: "2026-05-06", time: "10:00", timeZone: "Europe/Madrid",
    startsAt: at("2026-05-06T08:00:00Z"), endsAt: at("2026-05-06T09:00:00Z"), minutes: 60, items: stored.items, currency: "EUR", total: 7000,
    calloutFee: 0, deposit: 3500, balance: 3500, depositPaid: false, homeVisit: null, memberCode: null, giftCardCode: null, giftCardValue: 0,
    freeCancellationDeadline: at("2026-05-05T08:00:00Z"), refundOnCancel: false, paymentExpiresAt: at("2026-05-04T08:35:00Z"),
    createdAt: at("2026-05-04T08:00:00Z"), cancelledAt: null, cancelledBy: null, cancelReason: null, refundStatus: null,
  });
  for (const [id, token] of [[made.id, "token-2"], ["missing", made.token], [made.id, ""], [made.id, 7], [made.id, "t".repeat(201)]]) {
    assert.equal(await doubles.reservations.find(id, token), null, `${id} ${token}`);
  }
  doubles.advance(35);
  assert.equal((await doubles.reservations.find(made.id, made.token))?.status, "awaiting_payment");
  doubles.advance(1);
  assert.equal((await doubles.reservations.find(made.id, made.token))?.status, "expired");
  // The sheet payment does not end: a late payment confirms the booking while its time is free.
  assert.deepEqual(await doubles.reservations.confirmPayment(doubles.payments.simulated.complete("pi_test_1") as never), { outcome: "confirmed" });
  const paid = await doubles.reservations.find(made.id, made.token);
  assert.deepEqual([paid?.status, paid?.depositPaid, paid?.refundOnCancel, paid?.paymentExpiresAt], ["confirmed", true, true, null]);
  doubles.setTime("2026-05-05T09:00:00.000Z");
  assert.equal((await doubles.reservations.find(made.id, made.token))?.refundOnCancel, false);
  await doubles.reservations.cancel(made.token);
  const cancelled = await doubles.reservations.find(made.id, made.token);
  assert.deepEqual([cancelled?.status, cancelled?.cancelledBy, cancelled?.refundStatus, cancelled?.refundOnCancel], ["cancelled", "customer", "not_eligible", false]);
  assert.deepEqual(cancelled?.cancelledAt, at("2026-05-05T09:00:00Z"));
});

test("the bookings of an address, for the customer's wallet: soonest first, every state, those ending after a moment when asked", async () => {
  const doubles = shop();
  const later = await doubles.reservations.reserve(request({ date: "2026-05-07", email: "SAM@example.com" }), URLS);
  const sooner = await doubles.reservations.reserve(request(), URLS);
  const free = await doubles.reservations.reserve(request({ time: "17:00", giftCardCode: "", message: "" }), SHEET);
  await doubles.reservations.reserve(request({ time: "18:00", email: "alex@example.com" }), URLS);
  assert.ok(later.ok && sooner.ok && free.ok && later.kind !== "ignored" && sooner.kind !== "ignored" && free.kind !== "ignored");
  const found = await doubles.reservations.bookingsByEmail("  Sam@Example.com");
  assert.deepEqual(found.map((item) => [item.id, item.token, item.status]), [[sooner.id, sooner.token, "awaiting_payment"], [free.id, free.token, "awaiting_payment"], [later.id, later.token, "awaiting_payment"]]);
  assert.deepEqual((await doubles.reservations.bookingsByEmail("sam@example.com", { endsAfter: at("2026-05-06T09:00:00Z") })).map((item) => item.id), [free.id, later.id]);
  assert.deepEqual((await doubles.reservations.bookingsByEmail("sam@example.com", { endsAfter: at("2026-05-06T08:59:59Z") })).length, 3);
  doubles.advance(36);
  assert.deepEqual((await doubles.reservations.bookingsByEmail("sam@example.com")).map((item) => item.status), ["expired", "expired", "expired"]);
  for (const address of ["nobody@example.com", "sam", "", null, 7]) assert.deepEqual(await doubles.reservations.bookingsByEmail(address), [], String(address));
  await assert.rejects(doubles.reservations.bookingsByEmail("sam@example.com", { endsAfter: "2026-05-06" as never }), RangeError);
});

test("the quote prices a booking as reserve does: member prices, the call-out fee in the area, the gift card's value and the deposit", async () => {
  const doubles = shop();
  doubles.memberPricing.add({ code: "MEMB-ERAB-CDEF", rule: { mode: "discount", discountPercent: 20, itemSlugs: [], categorySlugs: ["example-category-1"], allItems: false }, expiresAt: at("2027-01-01T00:00:00Z") });
  doubles.giftCards.add(card({ code: "AMOU-NTCA-RDAA", kind: "amount", amount: 2000, balance: 1500 }));
  doubles.giftCards.add(card({ code: "CARD-SECN-DAAA", kind: "item", itemSlug: "example-service-2", itemName: "Example service 2", amount: 9500 }));
  const lines = [{ itemSlug: "example-service-1", minutes: 60 }];
  const plain = await doubles.reservations.quote({ items: lines, date: "2026-05-06", time: "10:00", language: "es" });
  assert.deepEqual(plain, {
    ok: true, lines: [{ itemSlug: "example-service-1", itemName: "Servicio de ejemplo 1", minutes: 60, price: 7000, listPrice: 7000, available: true }], minutes: 60,
    calloutFee: 0, total: 7000, deposit: 3500, balance: 3500, depositPercent: 50, member: "none", giftCard: { status: "none", value: 0 },
    homeVisit: { status: "none", distanceKm: null }, freeCancellationDeadline: at("2026-05-05T08:00:00Z"),
  });
  const member = await doubles.reservations.quote({ items: lines, memberCode: " memb-erab-cdef ", giftCardCode: "amou-ntca-rdaa" });
  assert.deepEqual([member.ok && member.member, member.ok && member.lines[0].price, member.ok && member.lines[0].listPrice, member.ok && member.giftCard, member.ok && member.total],
    ["applied", 5600, 7000, { status: "applied", value: 1500 }, 5600]);
  assert.equal(member.ok && member.freeCancellationDeadline, null);
  const second_card = await doubles.reservations.quote({ items: lines, giftCardCode: "CARD-SECN-DAAA" });
  assert.deepEqual(second_card.ok && second_card.giftCard, { status: "not_applicable", value: 0 });
  const unknown = await doubles.reservations.quote({ items: [...lines, { itemSlug: "unknown-item", minutes: 60 }], memberCode: "NOPE-NOPE-NOPE", giftCardCode: "NOPE" });
  assert.deepEqual(unknown.ok && [unknown.lines.map((line) => line.available), unknown.member, unknown.giftCard.status, unknown.total], [[true, false], "invalid", "invalid", 7000]);
  const home = await doubles.reservations.quote({ items: lines, isHomeVisit: true, point: { lat: 40.45, lng: -3.70 } });
  assert.ok(home.ok && home.homeVisit.status === "inside" && home.calloutFee === 5000 && home.total === 12000);
  const far = await doubles.reservations.quote({ items: lines, isHomeVisit: true, point: { lat: 41.6, lng: -0.9 } });
  assert.ok(far.ok && far.homeVisit.status === "outside" && far.calloutFee === 0);
  const shortVisit = await doubles.reservations.quote({ items: [{ itemSlug: "example-service-1", minutes: 30 }], isHomeVisit: true, point: { lat: 40.45, lng: -3.70 } });
  assert.deepEqual(shortVisit.ok && shortVisit.homeVisit, { status: "unavailable", distanceKm: null });
  const noVisits = shop({ homeVisits: false });
  assert.deepEqual((await noVisits.reservations.quote({ items: lines, isHomeVisit: true, point: { lat: 40.45, lng: -3.70 } })).ok, true);
  assert.deepEqual(await doubles.reservations.quote({ items: "example-service-1" }), { ok: false, status: 400, code: "MISSING_FIELDS" });
  assert.equal((await all(doubles)).length, 0);
});

test("a paid checkout confirms its booking once: event, payment reference and notice", async () => {
  const doubles = shop();
  await doubles.reservations.reserve(request(), URLS);
  const awaiting = await one(doubles);
  const unpaid = (await doubles.payments.checkout(awaiting.checkoutId))!;
  const ignored = (reason: string) => ({ outcome: "ignored", reason });
  const quietly = async (summary: unknown) => (await captured(() => doubles.reservations.confirmPayment(summary as never))).value;
  assert.deepEqual(await quietly(unpaid), ignored("payment_mismatch"));
  const summary = doubles.payments.simulated.complete(awaiting.checkoutId)!;
  assert.deepEqual(await quietly({ ...summary, amountTotal: 3749 }), ignored("payment_mismatch"));
  assert.deepEqual(await quietly({ ...summary, currency: "GBP" }), ignored("payment_mismatch"));
  assert.deepEqual(await quietly({ ...summary, metadata: { kind: "gift" } }), ignored("not_reservation"));
  assert.deepEqual(await quietly({ ...summary, metadata: { kind: "reservation" } }), ignored("not_found"));
  assert.deepEqual(await quietly({ ...summary, metadata: { kind: "reservation", reservationId: "000000000000000000000000" } }), ignored("not_found"));
  assert.equal((await one(doubles)).status, "awaiting_payment");
  doubles.advance(5);
  const outcomes = await Promise.all([doubles.reservations.confirmPayment(summary as never), doubles.reservations.confirmPayment(summary as never)]);
  assert.deepEqual(outcomes.map((item) => item.outcome).sort(), ["confirmed", "ignored"]);
  assert.deepEqual(await doubles.reservations.confirmPayment(summary as never), ignored("not_awaiting_payment"));
  const confirmed = await one(doubles);
  assert.deepEqual([confirmed.status, confirmed.paymentReference, confirmed.paidAt], ["confirmed", summary.paymentReference, at("2026-05-04T08:05:00Z")]);
  assert.equal(doubles.calendar.events.size, 1);
  assert.deepEqual(doubles.notices.map((item) => item.type), ["confirmed"]);
  assert.deepEqual([doubles.notices[0].deposit, doubles.notices[0].balance], [3500, 3500]);
  assert.deepEqual(await doubles.reservations.status(awaiting.checkoutId), { status: "confirmed" });
});

test("a paid checkout whose time was lost is cancelled and refunded under refund:<id>", async () => {
  const doubles = shop();
  await doubles.reservations.reserve(request(), URLS);
  const awaiting = await one(doubles);
  doubles.calendar.block("bookings", at("2026-05-06T08:30:00Z"), at("2026-05-06T09:30:00Z"));
  const summary = doubles.payments.simulated.complete(awaiting.checkoutId)!;
  assert.deepEqual(await doubles.reservations.confirmPayment(summary as never), { outcome: "cancelled", reason: "slot_lost", refund: "refunded" });
  assert.deepEqual(doubles.payments.refunds, [{ paymentReference: summary.paymentReference, idempotencyKey: `refund:${awaiting._id}` }]);
  assert.equal(doubles.payments.refundedOf(summary.paymentReference), 3500);
  const cancelled = await one(doubles);
  assert.deepEqual([cancelled.status, cancelled.cancelReason, cancelled.cancelledBy, cancelled.refundStatus, cancelled.refundId],
    ["cancelled", "slot_lost", "shop", "refunded", "re_test_1"]);
  assert.deepEqual(doubles.notices.map((item) => [item.type, item.reason, item.refund, item.deposit]), [["payment-cancelled", "slot_lost", "refunded", 3500]]);
  assert.equal(doubles.calendar.events.size, 1);
  assert.deepEqual(await doubles.reservations.confirmPayment(summary as never), { outcome: "ignored", reason: "not_awaiting_payment" });
  assert.deepEqual(await doubles.reservations.status(awaiting.checkoutId), { status: "cancelled", cancelReason: "slot_lost" });
});

test("the lead time is checked again against the booking's createdAt under the schedule in force", async () => {
  const doubles = shop();
  await doubles.reservations.reserve(request({ date: "2026-05-05", time: "10:00" }), URLS);
  const awaiting = await one(doubles);
  // Its payment is settled after the booking's start: still in time, because the check is as of createdAt.
  doubles.setTime("2026-05-04T08:20:00Z");
  const paid = doubles.payments.simulated.complete(awaiting.checkoutId)!;
  doubles.setTime("2026-05-05T09:00:00Z");
  assert.deepEqual(await doubles.reservations.confirmPayment(paid as never), { outcome: "confirmed" });
  // A schedule that no longer opens the booking's day cancels it as too late.
  await doubles.reservations.reserve(request({ date: "2026-05-13", time: "10:00" }), URLS);
  const later = (await all(doubles)).find((item) => item.date === "2026-05-13")!;
  doubles.useSchedule("quiet");
  assert.deepEqual(await doubles.reservations.confirmPayment(doubles.payments.simulated.complete(later.checkoutId) as never),
    { outcome: "cancelled", reason: "too_late", refund: "refunded" });
});

test("a refund that fails is recorded and the owner is told to refund by hand", async () => {
  const doubles = shop();
  await doubles.reservations.reserve(request(), URLS);
  const awaiting = await one(doubles);
  doubles.calendar.block("travel", at("2026-05-06T08:00:00Z"), at("2026-05-06T09:00:00Z"));
  doubles.payments.fail.push("refund");
  const failed = await captured(() => doubles.reservations.confirmPayment(doubles.payments.simulated.complete(awaiting.checkoutId) as never));
  assert.deepEqual(failed.value, { outcome: "cancelled", reason: "slot_lost", refund: "failed" });
  assert.equal((await one(doubles)).refundStatus, "failed");
  assert.deepEqual(doubles.notices.map((item) => [item.type, item.refund ?? item.reason]), [["payment-cancelled", "failed"], ["refund-failed", "slot_lost"]]);
  assert.ok(doubles.notices[1].error.includes("simulated failure"));
  // A paid checkout without a payment reference cannot be refunded.
  const second = shop();
  await second.reservations.reserve(request(), URLS);
  const unreferenced = await one(second);
  second.calendar.block("bookings", at("2026-05-06T08:00:00Z"), at("2026-05-06T09:00:00Z"));
  const summary = { ...second.payments.simulated.complete(unreferenced.checkoutId)!, paymentReference: null };
  assert.deepEqual((await captured(() => second.reservations.confirmPayment(summary as never))).value, { outcome: "cancelled", reason: "slot_lost", refund: "failed" });
  assert.equal(second.payments.refunds.length, 0);
});

test("the cancellation page previews a booking by either secret", async () => {
  const doubles = shop();
  doubles.giftCards.add(card({ code: "AMOU-NTCA-RDAA", kind: "amount", amount: 2000 }));
  assert.equal(await doubles.reservations.preview("token-1"), null);
  await doubles.reservations.reserve(request({ giftCardCode: "AMOU-NTCA-RDAA" }), URLS);
  assert.equal(await doubles.reservations.preview("token-1"), null);
  const confirmed = await one(doubles);
  await doubles.reservations.confirmPayment(doubles.payments.simulated.complete(confirmed.checkoutId) as never);
  assert.deepEqual(await doubles.reservations.preview("token-1"), {
    items: [{ itemName: "Example service 1", minutes: 60 }], date: "2026-05-06", time: "10:00", timeZone: "Europe/Madrid", startsAt: at("2026-05-06T08:00:00Z"),
    minutes: 60, clientName: "Sam P.", status: "confirmed", by: "customer", refundEligible: true, giftCardForfeited: false,
    freeCancellationDeadline: at("2026-05-05T08:00:00Z"), language: "en", deposit: 1500, currency: "EUR", giftCardCode: "AMOU-NTCA-RDAA", homeVisit: false,
  });
  doubles.setTime("2026-05-05T08:00:00Z");
  const late = (await doubles.reservations.preview("token-1"))!;
  assert.deepEqual([late.refundEligible, late.giftCardForfeited], [false, true]);
  const owner = (await doubles.reservations.preview("token-2"))!;
  assert.deepEqual([owner.by, owner.refundEligible, owner.giftCardForfeited], ["owner", true, false]);
  for (const token of [undefined, "", 7, "token-3"]) assert.equal(await doubles.reservations.preview(token), null);
  const free = shop({ policy: { depositPercent: 0 } });
  await free.reservations.reserve(request(), URLS);
  assert.deepEqual([(await free.reservations.preview("token-1"))!.deposit, (await free.reservations.preview("token-1"))!.refundEligible], [null, false]);
});

test("a customer cancelling in time gets the deposit back; the event is deleted and the notice sent", async () => {
  const doubles = shop();
  const confirmed = await paidBooking(doubles);
  doubles.setTime("2026-05-05T07:59:00Z");
  assert.deepEqual(await doubles.reservations.cancel("token-1"), { ok: true, refund: "refunded", by: "customer", cardConsumed: false });
  const cancelled = await one(doubles);
  assert.deepEqual([cancelled.status, cancelled.cancelledBy, cancelled.cancelReason, cancelled.refundStatus, cancelled.cancelledAt],
    ["cancelled", "customer", undefined, "refunded", at("2026-05-05T07:59:00Z")]);
  assert.equal(doubles.calendar.events.size, 0);
  assert.deepEqual(doubles.payments.refunds.map((item) => item.idempotencyKey), [`refund:${confirmed._id}`]);
  const notice = doubles.notices.at(-1)!;
  assert.deepEqual([notice.type, notice.by, notice.refund, notice.cardConsumed, notice.deposit, notice.reservation.status], ["cancelled", "customer", "refunded", false, 3500, "cancelled"]);
  assert.deepEqual(await doubles.reservations.cancel("token-1"), { ok: false, status: 400, code: "ALREADY_CANCELLED" });
  assert.deepEqual(await doubles.reservations.cancel("token-2"), { ok: false, status: 400, code: "ALREADY_CANCELLED" });
});

test("a late customer cancellation keeps the deposit and uses up the gift card; the owner always refunds in full", async () => {
  const doubles = shop();
  doubles.giftCards.add(card({ code: "AMOU-NTCA-RDAA", kind: "amount", amount: 2000 }));
  doubles.giftCards.add(card({ code: "OWNE-RCAR-DAAA", kind: "amount", amount: 2000 }));
  await paidBooking(doubles, { giftCardCode: "AMOU-NTCA-RDAA" });
  doubles.setTime("2026-05-05T08:00:00Z");
  assert.deepEqual(await doubles.reservations.cancel("token-1"), { ok: true, refund: "not_eligible", by: "customer", cardConsumed: true });
  assert.deepEqual([doubles.giftCards.cards.get("AMOU-NTCA-RDAA")!.sessionsUsed, doubles.giftCards.cards.get("AMOU-NTCA-RDAA")!.status], [1, "redeemed"]);
  const kept = await one(doubles);
  assert.deepEqual([kept.refundStatus, kept.giftCardConsumed], ["not_eligible", true]);
  assert.equal(doubles.payments.refunds.length, 0);

  doubles.setTime("2026-05-04T08:00:00Z");
  await paidBooking(doubles, { giftCardCode: "OWNE-RCAR-DAAA", time: "17:00" });
  doubles.setTime("2026-05-06T14:00:00Z");
  assert.deepEqual(await doubles.reservations.cancel("token-4"), { ok: true, refund: "refunded", by: "owner", cardConsumed: false });
  const business = (await all(doubles)).find((item) => item.time === "17:00")!;
  assert.deepEqual([business.cancelReason, business.cancelledBy, business.giftCardConsumed], ["business", "owner", false]);
  assert.equal(doubles.giftCards.cards.get("OWNE-RCAR-DAAA")!.sessionsUsed, 0);
  assert.equal(doubles.payments.refunds.length, 1);
});

test("a card that paid in full is used up only by a late customer cancellation (booking-policy cardConsumedByCancellation)", async () => {
  const doubles = shop();
  doubles.giftCards.add(card({ code: "FULL-CARD-AAAA", kind: "item", amount: 7000, itemName: "Example service 1", itemSlug: "example-service-1" }));
  doubles.giftCards.add(card({ code: "LATE-CARD-AAAA", kind: "item", amount: 7000, itemName: "Example service 1", itemSlug: "example-service-1" }));
  assert.equal((await doubles.reservations.reserve(request({ giftCardCode: "FULL-CARD-AAAA" }), URLS)).ok, true);
  assert.deepEqual(await doubles.reservations.cancel("token-1"), { ok: true, refund: "none", by: "customer", cardConsumed: false });
  assert.equal(doubles.giftCards.cards.get("FULL-CARD-AAAA")!.sessionsUsed, 0);
  await doubles.reservations.reserve(request({ giftCardCode: "LATE-CARD-AAAA", time: "17:00" }), URLS);
  doubles.setTime("2026-05-06T10:00:00Z");
  assert.deepEqual(await doubles.reservations.cancel("token-3"), { ok: true, refund: "none", by: "customer", cardConsumed: true });
  const without = shop({ giftCards: false, policy: { depositPercent: 0 } });
  await without.reservations.reserve(request(), URLS);
  await without.store.collection(RESERVATIONS_COLLECTION).updateOne({ cancelToken: "token-1" }, { $set: { giftCardCode: "GONE-CARD-AAAA" } });
  without.setTime("2026-05-06T07:00:00Z");
  const logged = await captured(() => without.reservations.cancel("token-1"));
  assert.deepEqual(logged.value, { ok: true, refund: "none", by: "customer", cardConsumed: false });
  assert.ok(logged.logged[0].includes("no gift cards service"));
});

test("a booking is cancelled once however many requests race for it, and only when it is confirmed", async () => {
  const doubles = shop();
  await paidBooking(doubles);
  const results = await Promise.all([doubles.reservations.cancel("token-1"), doubles.reservations.cancel("token-2"), doubles.reservations.cancel("token-1")]);
  assert.equal(results.filter((item) => item.ok).length, 1);
  assert.equal(results.filter((item) => !item.ok && item.code === "ALREADY_CANCELLED").length, 2);
  assert.equal(doubles.payments.refunds.length, 1);
  assert.equal(doubles.notices.filter((item) => item.type === "cancelled").length, 1);
  assert.deepEqual(await doubles.reservations.cancel(undefined), { ok: false, status: 400, code: "MISSING_TOKEN" });
  assert.deepEqual(await doubles.reservations.cancel("token-9"), { ok: false, status: 404, code: "NOT_FOUND" });
  await doubles.reservations.reserve(request({ time: "17:00" }), URLS);
  assert.deepEqual(await doubles.reservations.cancel("token-3"), { ok: false, status: 404, code: "NOT_FOUND" });
  await doubles.store.collection(RESERVATIONS_COLLECTION).updateOne({ cancelToken: "token-3" }, { $set: { status: "completed" } });
  assert.deepEqual(await doubles.reservations.cancel("token-4"), { ok: false, status: 400, code: "ALREADY_COMPLETED" });
});

test("a failed refund on cancellation is recorded and the owner is told; a calendar that cannot delete is logged", async () => {
  const doubles = shop();
  await paidBooking(doubles);
  doubles.payments.fail.push("refund");
  doubles.calendar.unavailable = true;
  const cancelled = await captured(() => doubles.reservations.cancel("token-2"));
  assert.deepEqual(cancelled.value, { ok: true, refund: "failed", by: "owner", cardConsumed: false });
  assert.ok(cancelled.logged.some((line) => line.includes("not deleted")));
  assert.equal((await one(doubles)).refundStatus, "failed");
  assert.deepEqual(doubles.notices.slice(-2).map((item) => [item.type, item.reason ?? item.refund]), [["refund-failed", "business_cancel"], ["cancelled", "failed"]]);
});

test("the success page reads a checkout's booking status", async () => {
  const doubles = shop();
  for (const value of [undefined, "", 42, "x".repeat(256), "cs_unknown"]) assert.equal(await doubles.reservations.status(value), null);
  await doubles.reservations.reserve(request(), URLS);
  const { checkoutId } = await one(doubles);
  assert.deepEqual(await doubles.reservations.status(checkoutId), { status: "awaiting_payment" });
});

test("availability offers the starts that fit the schedule and the busy calendars", async () => {
  const doubles = shop();
  const starts = async (query: Record<string, unknown>) => {
    const result = await doubles.reservations.availability(query as never);
    return result.ok ? result.slots.map((slot) => slot.start) : result.code;
  };
  assert.deepEqual(await starts({ date: "2026-05-06", minutes: 60 }),
    ["10:00", "10:30", "11:00", "11:30", "12:00", "12:30", "13:00", "16:00", "16:30", "17:00", "17:30", "18:00", "18:30", "19:00"]);
  doubles.calendar.block("travel", at("2026-05-06T09:00:00Z"), at("2026-05-06T10:00:00Z"));
  assert.deepEqual((await starts({ date: "2026-05-06", minutes: "60" })).slice(0, 3), ["12:10", "12:40", "16:00"]);
  assert.deepEqual(doubles.calendar.busyQueries.at(-1), { calendars: ["bookings", "travel"], from: at("2026-05-06T08:00:00Z"), to: at("2026-05-06T18:00:00Z") });
  // A home visit keeps its travel time free on both sides, as the source's 30-minute buffer.
  assert.deepEqual((await starts({ date: "2026-05-06", minutes: 60, travel: true })).slice(0, 3), ["12:30", "13:00", "16:00"]);
  assert.deepEqual(await starts({ date: "2026-05-10", minutes: 60 }), []);
  for (const minutes of [14, 361, "60m", 59.5, undefined]) assert.equal(await starts({ date: "2026-05-06", minutes }), "INVALID_DURATION");
  assert.equal(await starts({ date: "2026-5-6", minutes: 60 }), "INVALID_DATE");
  assert.equal(await starts({ date: "2026-05-04", minutes: 60 }), "TOO_SOON");
  doubles.calendar.unavailable = true;
  const unreachable = await captured(() => starts({ date: "2026-05-06", minutes: 60 }));
  assert.deepEqual(unreachable.value, []);
  assert.ok(unreachable.logged[0].includes("cannot be reached"));
  // With no lead days, today's starts that have passed are not offered.
  const today = shop({}, { leadDays: 0 });
  const result = await today.reservations.availability({ date: "2026-05-04", minutes: 60 });
  assert.deepEqual(result.ok && result.slots.slice(0, 2).map((slot) => slot.start), ["10:30", "11:00"]);
});

test("the schedule in force for the booking page", async () => {
  const doubles = shop();
  const regular = await doubles.reservations.scheduleInfo();
  assert.deepEqual([regular.id, regular.closedDays, regular.byAppointmentDays, regular.updatedAt], ["regular", [0], [], null]);
  doubles.useSchedule("quiet");
  const quiet = await doubles.reservations.scheduleInfo();
  assert.deepEqual([quiet.id, quiet.closedDays, quiet.byAppointmentDays, quiet.updatedAt], ["quiet", [0, 3, 6], [3], at("2026-05-04T08:00:00Z")]);
});

const HOME = { street: "Calle Ejemplo 1", city: "Madrid", postalCode: "28013", notes: "Ring twice", lat: 40.42, lng: -3.7 };

test("a home visit needs a full address in the area and adds the call-out fee", async () => {
  const doubles = shop();
  const code = async (fields: Record<string, unknown>) => {
    const result = await doubles.reservations.reserve(request({ isHomeVisit: true, ...fields }), URLS);
    return result.ok ? result.kind : result.code;
  };
  assert.equal(await code({}), "MISSING_FIELDS");
  assert.equal(await code({ homeVisitAddress: { ...HOME, postalCode: "" } }), "MISSING_FIELDS");
  assert.equal(await code({ homeVisitAddress: { ...HOME, lat: "40.42" } }), "MISSING_FIELDS");
  assert.equal(await code({ homeVisitAddress: { ...HOME, lat: 41.65, lng: -0.88 } }), "OUTSIDE_AREA");
  assert.equal((await all(doubles)).length, 0);
  assert.equal(await code({ homeVisitAddress: HOME }), "checkout");
  const stored = await one(doubles);
  assert.deepEqual(stored.homeVisit, { address: HOME, distanceKm: stored.homeVisit.distanceKm, travelMinutes: 30 });
  assert.ok(stored.homeVisit.distanceKm > 0 && stored.homeVisit.distanceKm < 1);
  assert.deepEqual([stored.calloutFee, stored.total, stored.deposit, stored.balance], [5000, 12000, 6000, 6000]);
  // The time it keeps busy includes the travel time on both sides.
  assert.deepEqual(doubles.calendar.busyQueries.at(-1), { calendars: ["bookings", "travel"], from: at("2026-05-06T07:30:00Z"), to: at("2026-05-06T09:30:00Z") });
  doubles.calendar.block("bookings", at("2026-05-06T15:00:00Z"), at("2026-05-06T15:20:00Z"));
  assert.equal(await code({ homeVisitAddress: HOME, time: "17:30" }), "SLOT_TAKEN");
});

test("a home visit is refused for items not offered at home or too short", async () => {
  const doubles = shop();
  const code = async (items: unknown) => {
    const result = await doubles.reservations.reserve(request({ isHomeVisit: true, homeVisitAddress: HOME, items }), URLS);
    return result.ok ? result.kind : result.code;
  };
  assert.equal(await code([{ itemSlug: "example-service-2", minutes: 60 }]), "HOME_VISIT_INELIGIBLE");
  assert.equal(await code([{ itemSlug: "example-service-1", minutes: 60 }, { itemSlug: "example-service-2", minutes: 60 }]), "HOME_VISIT_INELIGIBLE");
  assert.equal(await code([{ itemSlug: "example-service-1", minutes: 45 }]), "HOME_VISIT_TOO_SHORT");
  const without = shop({ homeVisits: false });
  assert.deepEqual(await without.reservations.reserve(request({ isHomeVisit: true, homeVisitAddress: HOME }), URLS), { ok: false, status: 400, code: "HOME_VISIT_INELIGIBLE" });
  assert.equal((await without.reservations.reserve(request({ isHomeVisit: false, homeVisitAddress: HOME }), URLS)).ok, true);
});

test("a confirmed home visit is an event on the travel calendar widened by the travel time, with the visit in its text", async () => {
  const doubles = shop();
  doubles.memberPricing.add({ code: "MEMB-ERAB-CDEF", name: "Alex R.", expiresAt: at("2027-01-01T00:00:00Z"),
    rule: { mode: "discount", discountPercent: 10, itemSlugs: [], categorySlugs: [], allItems: true } });
  const confirmed = await paidBooking(doubles, {
    isHomeVisit: true, homeVisitAddress: HOME, memberCode: "MEMB-ERAB-CDEF", message: "Second floor",
    items: [{ itemSlug: "example-service-1", minutes: 60 }, { itemSlug: "example-service-3", minutes: 90 }],
  });
  const event = doubles.calendar.events.get(confirmed.calendarEvent.id)!;
  assert.equal(confirmed.calendarEvent.calendar, "travel");
  assert.deepEqual([event.calendar, event.start, event.end], ["travel", at("2026-05-06T07:30:00Z"), at("2026-05-06T11:05:00Z")]);
  assert.equal(event.summary, "\u{1F3E0} Example service 1 + 1 more [member price] - Sam P.");
  assert.equal(event.description, [
    "Client: Sam P.", "Phone: +34 600 000 000", "Email: sam@example.com", "Notes: Second floor", "",
    "Services:", "1. Example service 1 (60 min)", "   + 5 min gap", "2. Example service 3 (90 min)", "Total duration: 155 min", "",
    "HOME VISIT", "Address: Calle Ejemplo 1, Madrid, 28013", "Special instructions: Ring twice", "Callout fee: €50",
    "Travel time: 30 min before and 30 min after", "Service time: 10:00-12:35", "",
    "Member: Alex R.", "Deposit paid: €99.25", "To collect: €99.25",
  ].join("\n"));
  assert.ok(!`${event.summary}\n${event.description}`.includes("MEMB-ERAB-CDEF"), "the member code stays out of the event");
  assert.deepEqual([confirmed.total, confirmed.deposit], [19850, 9925]);
});

test("the event text takes the shop's own words", async () => {
  const doubles = shop({ policy: { depositPercent: 0 } });
  doubles.giftCards.add(card({ code: "AMOU-NTCA-RDAA", kind: "amount", amount: 2000 }));
  await doubles.reservations.reserve(request({ language: "es", giftCardCode: "AMOU-NTCA-RDAA" }), URLS);
  const stored = (await one(doubles)) as never;
  const spanish = { language: "es", client: "Cliente", phone: "Teléfono", email: "Correo", giftCard: "Tarjeta regalo", balance: "A cobrar" };
  assert.deepEqual(doubles.reservations.eventText(stored, spanish), {
    summary: "Servicio de ejemplo 1 - Sam P.",
    description: "Cliente: Sam P.\nTeléfono: +34 600 000 000\nCorreo: sam@example.com\n\nTarjeta regalo: 20\u00a0€\nA cobrar: 50\u00a0€",
  });
  assert.deepEqual(eventText(stored, { hours, money, labels: { ...DEFAULT_LABELS, homeVisitMark: "", memberMark: "" } }).summary, "Servicio de ejemplo 1 - Sam P.");
});

test("the stored booking has the shape of reservation.schema.json, as a records export writes it", async () => {
  const doubles = shop();
  await paidBooking(doubles, { isHomeVisit: true, homeVisitAddress: HOME });
  await doubles.reservations.cancel("token-2");
  const schema = JSON.parse(readFileSync(new URL("../interfaces/reservation.schema.json", import.meta.url), "utf8"));
  const [line] = doubles.store.exportAll().trim().split("\n").map((text) => JSON.parse(text)).filter((item) => item.document);
  assert.equal(line.collection, RESERVATIONS_COLLECTION);
  for (const key of schema.required) assert.ok(key in line.document, key);
  for (const key of Object.keys(line.document)) assert.ok(key in schema.properties, key);
  for (const key of ["startsAt", "createdAt", "paidAt", "cancelledAt", "refundedAt"]) assert.deepEqual(Object.keys(line.document[key]), ["$date"], key);
  assert.deepEqual(Object.keys(line.document.homeVisit).sort(), Object.keys(schema.properties.homeVisit.oneOf[0].properties).sort());
});

test("the example's routes book, pay, show and cancel", async () => {
  const doubles = createDoubles();
  const routes = await bookingRoutes(doubles.deps as never, "https://shop.example.com");
  assert.equal((await routes.availability(new URLSearchParams("date=2026-05-06&minutes=60"))).status, 200);
  assert.deepEqual((await routes.availability(new URLSearchParams("date=2026-05-06&minutes=1"))), { status: 400, body: { code: "INVALID_DURATION" } });
  assert.equal(((await routes.availability(new URLSearchParams("info=schedule"))).body as { id: string }).id, "regular");
  assert.equal(((await routes.quote({ items: [{ itemSlug: "example-service-1", minutes: 60 }] })).body as { deposit: number }).deposit, 3500);
  const answer = await routes.reserve(request(), "/en");
  assert.equal(answer.status, 200);
  const stored = (await doubles.store.collection(RESERVATIONS_COLLECTION).findOne({}))!;
  assert.deepEqual(answer.body, { id: stored._id, token: stored.cancelToken, url: `https://payments.example.com/pay/${stored.checkoutId}` });
  assert.equal(((await routes.booking(new URLSearchParams(`id=${stored._id}&token=${stored.cancelToken}`))).body as { status: string }).status, "awaiting_payment");
  assert.equal(doubles.payments.requests[0].successUrl, "https://shop.example.com/en/reserve/success?checkout={CHECKOUT_ID}");
  assert.equal(await routes.paid(doubles.payments.simulated.complete(stored.checkoutId as string) as never), "confirmed");
  assert.deepEqual(await routes.status(new URLSearchParams(`checkout=${stored.checkoutId}`)), { status: 200, body: { status: "confirmed" } });
  assert.equal((await routes.preview(new URLSearchParams(`token=${stored.cancelToken}`))).status, 200);
  assert.deepEqual(await routes.cancel({ token: stored.cancelToken }), { status: 200, body: { ok: true, refund: "refunded", by: "customer", cardConsumed: false } });
  assert.equal((await routes.booking(new URLSearchParams(`id=${stored._id}&token=wrong`))).status, 404);
  assert.deepEqual(await routes.cancel({}), { status: 400, body: { code: "MISSING_TOKEN" } });
  assert.deepEqual(await routes.reserve(request({ honeypot: "x" }), "/en"), { status: 200, body: { url: "/en/" } });
});
