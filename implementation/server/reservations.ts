import { DEFAULT_LABELS, eventText } from "./event-text.ts";
import type {
  BookingView, CancelPreview, CancelResult, CheckoutSummary, ConfirmOutcome, EventLabels, Failure, GiftCard, HomeVisit, LocalText, PaymentChoice, QuoteLine,
  QuoteResult, RecordsCollection, RefundOutcome, Reservation, ReservationEvent, ReservationItem, Reservations, ReservationsDeps, ReserveCode, ReserveResult,
} from "./types.ts";

export const RESERVATIONS_COLLECTION = "reservations";
// One document per gift card while a booking with it is counted and stored.
const LOCKS_COLLECTION = "reservationLocks";
// How long a lock lasts if its server stops before letting go, and how a booking waits for a card another booking holds:
// LOCK_ATTEMPTS tries LOCK_WAIT_MS apart, two seconds in all.
const LOCK_SECONDS = 10;
const LOCK_ATTEMPTS = 100;
const LOCK_WAIT_MS = 20;

// The deposit's line on the payment page; {date} and {time} are the booking's.
export const DEFAULT_DEPOSIT_LABEL: LocalText = { en: "Booking deposit: {date}, {time}", es: "Depósito de la reserva: {date}, {time}" };

const LANGUAGE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LIMITS = { name: 100, phone: 40, email: 254, message: 2000 };
const ORIGIN = /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const whole = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const isSecret = (value: unknown): value is string => typeof value === "string" && value !== "" && value.length <= 200;
const isDuplicateKey = (error: unknown) => isObject(error) && error.code === "duplicate-key";
// An address as bookings keep it: trimmed and in lower case.
const addressOf = (value: unknown) => text(value).toLowerCase();

function functions(value: unknown, name: string, names: string[]): void {
  if (!isObject(value)) throw new RangeError(`${name} is required`);
  for (const key of names) if (typeof value[key] !== "function") throw new RangeError(`${name}.${key} is a function`);
}

function checkDeps(deps: ReservationsDeps): void {
  if (!isObject(deps)) throw new RangeError("deps is an object");
  functions(deps.records, "records", ["collection"]);
  functions(deps.payments, "payments", ["createCheckout", "createSheetPayment", "refund"]);
  functions(deps.calendar, "calendar", ["busy", "createEvent", "deleteEvent"]);
  functions(deps.hours, "hours", ["isDate", "isTime", "checkBooking", "windowsOn", "closedDays", "earliestBookableDate", "zonedInstant", "wallTime"]);
  functions(deps.slots, "slots", ["availableSlots", "eventInterval", "overlaps", "busyWindow"]);
  functions(deps.policy, "policy",
    ["depositAndBalance", "freeCancellationDeadline", "refundEligible", "cardConsumedByCancellation", "holdActive", "checkoutExpiry", "checkDuration"]);
  functions(deps.catalogue, "catalogue", ["languages", "item", "option"]);
  functions(deps.basket, "basket", ["parseRequestedLines", "totalMinutes"]);
  functions(deps.money, "money", ["formatMoney"]);
  for (const name of ["activeSchedule", "notify", "pathPrefix"] as const) {
    if (typeof deps[name] !== "function") throw new RangeError(`${name} is a function`);
  }
  const settings = deps.policy.settings;
  if (!isObject(settings)) throw new RangeError("policy.settings holds the booking policy's settings");
  for (const key of ["depositPercent", "freeCancellationHours", "holdMinutes", "checkoutMinutes", "minimumMinutes", "maximumMinutes"] as const) {
    if (!whole(settings[key])) throw new RangeError(`policy.settings.${key} is a whole number`);
  }
  const calendars = deps.calendars;
  const named = (value: unknown) => typeof value === "string" && value.trim() !== "";
  if (!isObject(calendars) || !named(calendars.bookings) || (calendars.travel !== undefined && !named(calendars.travel))
    || !Array.isArray(calendars.busy) || calendars.busy.length === 0 || !calendars.busy.every(named)) {
    throw new RangeError("calendars names bookings, optionally travel, and the busy calendars");
  }
  for (const key of ["leadDays", "bufferMinutes", "stepMinutes"] as const) if (!whole(deps[key])) throw new RangeError(`${key} is a whole number`);
  if (deps.stepMinutes < 1) throw new RangeError("stepMinutes is at least 1");
  if (!Number.isSafeInteger(deps.basket.gapMinutes) || deps.basket.gapMinutes < 0) throw new RangeError("basket.gapMinutes is a whole number");
  if (!isObject(deps.bookingCalendar) || typeof deps.bookingCalendar.timeZone !== "string") throw new RangeError("bookingCalendar names the shop's time zone");
  try {
    new Intl.DateTimeFormat("en", { timeZone: deps.bookingCalendar.timeZone });
  } catch {
    throw new RangeError(`bookingCalendar.timeZone ${deps.bookingCalendar.timeZone} is not a time zone`);
  }
  if (typeof deps.money.currency !== "string" || !/^[A-Z]{3}$/.test(deps.money.currency)) throw new RangeError("money.currency is an ISO 4217 code");
  if (deps.payments.currency !== deps.money.currency) throw new RangeError(`the payments client takes ${deps.payments.currency}, the shop's money is ${deps.money.currency}`);
  if (typeof deps.siteAddress !== "string" || !ORIGIN.test(deps.siteAddress.replace(/\/+$/, ""))) throw new RangeError("siteAddress is the site's origin, such as https://example.com");
  if (deps.ownerLanguage !== undefined && (typeof deps.ownerLanguage !== "string" || !LANGUAGE.test(deps.ownerLanguage))) throw new RangeError("ownerLanguage is a language code");
  if (deps.giftCards !== undefined) {
    functions(deps.giftCards, "giftCards", ["usable", "cardValue", "consume"]);
    if (deps.giftCards.currency !== deps.money.currency) throw new RangeError(`gift cards are in ${deps.giftCards.currency}, the shop's money is ${deps.money.currency}`);
  }
  if (deps.memberPricing !== undefined) functions(deps.memberPricing, "memberPricing", ["activeRule", "resolveItemPrice"]);
  if (deps.homeVisits !== undefined) {
    functions(deps.homeVisits, "homeVisits", ["eligibility", "quote", "parseAddress"]);
    const visits = deps.homeVisits;
    if (!isObject(visits.base) || typeof visits.base.lat !== "number" || typeof visits.base.lng !== "number") throw new RangeError("homeVisits.base is the shop's point");
    if (!Array.isArray(visits.eligibleSlugs)) throw new RangeError("homeVisits.eligibleSlugs lists the items offered at home");
    if (!isObject(visits.settings)) throw new RangeError("homeVisits.settings holds the home visit settings");
  }
  if (deps.labels !== undefined && !isObject(deps.labels)) throw new RangeError("labels is an object of event words");
  if (deps.depositLabel !== undefined && !isObject(deps.depositLabel)) throw new RangeError("depositLabel is text by language code");
}

function checkPayment(payment: PaymentChoice): void {
  const ok = payment?.kind === "checkout" ? typeof payment.successUrl === "string" && typeof payment.cancelUrl === "string"
    : payment?.kind === "sheet" && typeof payment.ephemeralKeyVersion === "string" && payment.ephemeralKeyVersion !== "";
  if (!ok) throw new RangeError("payment is {kind: checkout, successUrl, cancelUrl} or {kind: sheet, ephemeralKeyVersion}");
}

const refuse = (code: ReserveCode, status: 400 | 409 | 500 = 400): ReserveResult => ({ ok: false, status, code });
const ignored = (reason: Extract<ConfirmOutcome, { outcome: "ignored" }>["reason"]): ConfirmOutcome => ({ outcome: "ignored", reason });

// The shop's bookings over the reservations collection, with every collaborator passed in.
export function createReservations(deps: ReservationsDeps): Reservations {
  checkDeps(deps);
  const now = deps.now ?? (() => new Date());
  const newToken = deps.newToken ?? (() => crypto.randomUUID());
  const timeZone = deps.bookingCalendar.timeZone;
  const settings = deps.policy.settings;
  const currency = deps.money.currency;
  const siteAddress = deps.siteAddress.replace(/\/+$/, "");
  const languages = deps.catalogue.languages();
  if (!Array.isArray(languages) || languages.length === 0) throw new RangeError("the catalogue has no language");
  const ownerLanguage = deps.ownerLanguage ?? languages[0];
  const labels: EventLabels = { ...DEFAULT_LABELS, ...deps.labels };
  const depositLabel: LocalText = { ...DEFAULT_DEPOSIT_LABEL, ...deps.depositLabel };
  const travelCalendar = deps.calendars.travel ?? deps.calendars.bookings;
  const busyCalendars = [...deps.calendars.busy];
  const reservations = () => deps.records.collection(RESERVATIONS_COLLECTION) as RecordsCollection;
  const log = (message: string, error?: unknown) =>
    error === undefined ? console.error(`reservations: ${message}`) : console.error(`reservations: ${message}:`, error);

  // The booking's language: one the catalogue has, else its base language, else the catalogue's first.
  function languageOf(value: unknown): string {
    if (typeof value !== "string" || !LANGUAGE.test(value)) return languages[0];
    if (languages.includes(value)) return value;
    const base = value.split("-")[0];
    return languages.includes(base) ? base : languages[0];
  }

  function depositText(language: string, date: string, time: string): string {
    const template = depositLabel[language] ?? depositLabel[language.split("-")[0]] ?? depositLabel.en ?? "{date} {time}";
    const [year, month, day] = date.split("-").map(Number);
    let shown = date;
    try {
      shown = new Intl.DateTimeFormat(language, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, day)));
    } catch {
      // A language Intl does not know keeps the date as YYYY-MM-DD.
    }
    return template.replace(/\{date\}/g, shown).replace(/\{time\}/g, time);
  }

  async function notify(event: ReservationEvent): Promise<void> {
    try {
      await deps.notify(event);
    } catch (error) {
      log(`the ${event.type} notice for ${event.reservation._id} failed`, error);
    }
  }

  const cancelUrl = (reservation: Reservation) =>
    `${siteAddress}${deps.pathPrefix(reservation.language)}/reservations/cancel?token=${encodeURIComponent(reservation.cancelToken)}`;
  const ownerCancelUrl = (reservation: Reservation) =>
    `${siteAddress}${deps.pathPrefix(ownerLanguage)}/reservations/cancel?token=${encodeURIComponent(reservation.ownerCancelToken)}`;

  // The instants a booking keeps busy: its length, widened by the travel time of a home visit.
  const span = (reservation: Pick<Reservation, "date" | "time" | "timeZone" | "minutes" | "homeVisit">) =>
    deps.slots.eventInterval(deps.hours, {
      date: reservation.date, time: reservation.time, timeZone: reservation.timeZone, durationMinutes: reservation.minutes,
      travelMinutes: reservation.homeVisit?.travelMinutes ?? 0,
    });

  // Whether the busy calendars leave the time free; unknown when they cannot be reached, and the booking goes ahead.
  async function slotState(start: Date, end: Date): Promise<"free" | "taken" | "unknown"> {
    let busy;
    try {
      busy = await deps.calendar.busy({ calendars: [...busyCalendars], from: start, to: end });
    } catch (error) {
      log("the busy calendars failed; the time is not checked", error);
      return "unknown";
    }
    if (busy === null) {
      log("the busy calendars cannot be reached; the time is not checked");
      return "unknown";
    }
    return deps.slots.overlaps(start, end, busy) ? "taken" : "free";
  }

  async function read(id: string): Promise<Reservation | null> {
    return (await reservations().findOne({ _id: id })) as Reservation | null;
  }

  // The calendar event and the confirmed notice; neither undoes the booking when it fails.
  async function afterConfirmation(reservation: Reservation): Promise<void> {
    let stored = reservation;
    try {
      const { start, end } = span(reservation);
      const words = eventText(reservation, { hours: deps.hours, money: deps.money, labels });
      const created = await deps.calendar.createEvent({
        calendar: reservation.homeVisit !== null ? travelCalendar : deps.calendars.bookings, start, end, summary: words.summary,
        description: words.description, timeZone: reservation.timeZone,
      });
      if (created === null) {
        log(`booking ${reservation._id} has no calendar event`);
      } else {
        const calendarEvent = { id: created.id, calendar: created.calendar };
        await reservations().updateOne({ _id: reservation._id }, { $set: { calendarEvent } });
        stored = { ...reservation, calendarEvent };
      }
    } catch (error) {
      log(`the calendar event of booking ${reservation._id} failed`, error);
    }
    await notify({
      type: "confirmed", reservation: stored, language: stored.language, deposit: stored.deposit, balance: stored.balance,
      cancelUrl: cancelUrl(stored), ownerCancelUrl: ownerCancelUrl(stored),
      freeCancellationDeadline: deps.policy.freeCancellationDeadline(stored.startsAt, settings.freeCancellationHours),
    });
  }

  // The whole deposit back, once per booking: the key refund:<id> makes a repeat return the first refund.
  async function refund(reservation: Reservation): Promise<{ ok: true; id: string | null } | { ok: false; error: string }> {
    if (!reservation.paymentReference) return { ok: false, error: "the payment has no reference" };
    try {
      const result = await deps.payments.refund({ paymentReference: reservation.paymentReference, idempotencyKey: `refund:${reservation._id}` });
      return result.ok ? { ok: true, id: result.id } : { ok: false, error: `${result.code}: ${result.message}` };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  }

  async function recordRefund(id: string, outcome: { ok: true; id: string | null } | { ok: false; error: string }): Promise<void> {
    try {
      await reservations().updateOne({ _id: id }, {
        $set: outcome.ok ? { refundStatus: "refunded", refundedAt: now(), ...(outcome.id ? { refundId: outcome.id } : {}) } : { refundStatus: "failed" },
      });
    } catch (error) {
      log(`the refund of booking ${id} was not recorded`, error);
    }
  }

  // Bookings that hold a gift card: confirmed ones, and those waiting for payment for less than holdMinutes.
  async function cardHolds(code: string): Promise<number> {
    const found = await reservations().find({ giftCardCode: code, status: { $in: ["confirmed", "awaiting_payment"] } });
    const at = now();
    return found.filter((doc) => doc.status === "confirmed" || deps.policy.holdActive(doc.createdAt as Date, at, settings.holdMinutes)).length;
  }

  // Runs `work` while this booking holds the gift card's lock, a document of the records store that every server instance
  // sees, so bookings with one card are counted and stored one at a time. A lock left by a server that stopped is taken over
  // once it ends. Null when the card stays locked for LOCK_ATTEMPTS tries.
  async function withCardLock<T>(code: string, work: () => Promise<T>): Promise<T | null> {
    const locks = deps.records.collection(LOCKS_COLLECTION) as RecordsCollection;
    const id = `gift-card:${code}`;
    const owner = crypto.randomUUID();
    for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt++) {
      const at = now();
      const lock = { owner, expiresAt: new Date(at.getTime() + LOCK_SECONDS * 1000) };
      let held: boolean;
      try {
        await locks.insertOne({ _id: id, ...lock });
        held = true;
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
        held = (await locks.findOneAndUpdate({ _id: id, expiresAt: { $lte: at } }, { $set: lock }, { returnDocument: "after" })) !== null;
      }
      if (held) {
        try {
          return await work();
        } finally {
          await locks.deleteOne({ _id: id, owner });
        }
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_WAIT_MS));
    }
    return null;
  }

  // A booking as its customer's token shows it: expired once a booking awaiting payment is past its payment's end.
  function viewOf(found: Reservation): BookingView {
    const at = now();
    const startsAt = found.startsAt;
    const paymentExpiresAt = found.status === "awaiting_payment" ? deps.policy.checkoutExpiry(found.createdAt, settings.checkoutMinutes) : null;
    const hasDeposit = Boolean(found.paymentReference);
    return {
      id: found._id, token: found.cancelToken, status: paymentExpiresAt !== null && at.getTime() > paymentExpiresAt.getTime() ? "expired" : found.status,
      language: found.language, date: found.date, time: found.time, timeZone: found.timeZone, startsAt,
      endsAt: new Date(startsAt.getTime() + found.minutes * 60_000), minutes: found.minutes, items: found.items.map((item) => ({ ...item })),
      currency: found.currency, total: found.total, calloutFee: found.calloutFee, deposit: found.deposit, balance: found.balance,
      depositPaid: found.deposit > 0 && found.paidAt !== undefined, homeVisit: found.homeVisit, memberCode: found.memberCode,
      giftCardCode: found.giftCardCode, giftCardValue: found.giftCardValue,
      freeCancellationDeadline: deps.policy.freeCancellationDeadline(startsAt, settings.freeCancellationHours),
      refundOnCancel: found.status === "confirmed"
        && deps.policy.refundEligible({ startsAt, now: at, by: "customer", freeCancellationHours: settings.freeCancellationHours, hasDeposit }),
      paymentExpiresAt, createdAt: found.createdAt, cancelledAt: found.cancelledAt ?? null, cancelledBy: found.cancelledBy ?? null,
      cancelReason: found.cancelReason ?? null, refundStatus: found.refundStatus ?? null,
    };
  }

  return {
    async ensureIndexes() {
      await reservations().createIndexes([
        { key: { clientEmail: 1 } }, { key: { date: 1, time: 1 } }, { key: { status: 1 } }, { key: { createdAt: -1 } }, { key: { checkoutId: 1 }, sparse: true },
        { key: { cancelToken: 1 }, unique: true, sparse: true }, { key: { ownerCancelToken: 1 }, unique: true, sparse: true },
      ]);
    },

    async scheduleInfo() {
      const { schedule, updatedAt } = await deps.activeSchedule();
      return { id: schedule.id, hours: schedule.hours, closedDays: deps.hours.closedDays(schedule.hours), byAppointmentDays: schedule.byAppointmentDays ?? [], updatedAt };
    },

    // The source's GET /api/availability (see SOURCE.md).
    async availability(query) {
      const asked: Record<string, unknown> = isObject(query) ? query : {};
      const minutes = typeof asked.minutes === "number" ? asked.minutes
        : typeof asked.minutes === "string" && /^\d{1,5}$/.test(asked.minutes) ? Number(asked.minutes) : Number.NaN;
      if (!deps.policy.checkDuration(minutes, settings).ok) return { ok: false, status: 400, code: "INVALID_DURATION" };
      if (!deps.hours.isDate(asked.date)) return { ok: false, status: 400, code: "INVALID_DATE" };
      const date = asked.date as string;
      if (date < deps.hours.earliestBookableDate(timeZone, deps.leadDays, now)) return { ok: false, status: 400, code: "TOO_SOON" };
      const { schedule } = await deps.activeSchedule();
      const windows = deps.hours.windowsOn(schedule.hours, date);
      const range = deps.slots.busyWindow(deps.hours, date, windows, timeZone);
      if (range === null) return { ok: true, date, minutes, slots: [] };
      let busy = null;
      try {
        busy = await deps.calendar.busy({ calendars: [...busyCalendars], from: range.from, to: range.to });
      } catch (error) {
        log("the busy calendars failed", error);
      }
      if (busy === null) {
        log(`no slots offered on ${date}: the busy calendars cannot be reached`);
        return { ok: true, date, minutes, slots: [] };
      }
      const travel = asked.travel === true && deps.homeVisits !== undefined;
      const bufferMinutes = travel ? deps.homeVisits!.settings.travelMinutes : deps.bufferMinutes;
      const offered = deps.slots.availableSlots(deps.hours, { date, windows, timeZone, durationMinutes: minutes, bufferMinutes, stepMinutes: deps.stepMinutes, busy });
      const at = now().getTime();
      return { ok: true, date, minutes, slots: offered.filter((slot) => deps.hours.zonedInstant(date, slot.start, timeZone).getTime() > at) };
    },

    // What the booking page shows before the request is sent, priced as reserve prices it: catalogue prices (member prices with an
    // active member code), the call-out fee within the area, the gift card's value and the deposit. reserve checks the request
    // again in full, with the gift card's holds and the calendars.
    async quote(input): Promise<QuoteResult> {
      const fields: Record<string, unknown> = isObject(input) ? input : {};
      const language = languageOf(fields.language);
      const parsed = deps.basket.parseRequestedLines(fields.items, deps.basket.maximumLines === undefined ? {} : { maximumLines: deps.basket.maximumLines });
      if (!parsed.ok) return { ok: false, status: 400, code: "MISSING_FIELDS" };

      const memberCode = text(fields.memberCode);
      const active = memberCode && deps.memberPricing !== undefined ? await deps.memberPricing.activeRule(memberCode) : null;
      const lines: QuoteLine[] = parsed.lines.map((line) => {
        const item = deps.catalogue.item(line.itemSlug, language);
        const listed = item === null ? null : deps.catalogue.option(item.slug, line.minutes, language);
        const resolved = item === null ? null
          : active !== null ? deps.memberPricing!.resolveItemPrice(active.rule, item.slug, item.categorySlug, item.options, line.minutes) : listed;
        return {
          itemSlug: line.itemSlug, itemName: item?.title ?? line.itemSlug, minutes: line.minutes, price: resolved?.price ?? 0,
          listPrice: listed?.price ?? resolved?.price ?? 0, available: resolved !== null,
        };
      });
      const sold = lines.filter((line) => line.available);

      let calloutFee = 0;
      let homeVisit: Extract<QuoteResult, { ok: true }>["homeVisit"] = { status: "none", distanceKm: null };
      if (fields.isHomeVisit === true) {
        const visits = deps.homeVisits;
        const point = isObject(fields.point) ? fields.point : {};
        if (visits === undefined || typeof point.lat !== "number" || typeof point.lng !== "number"
          || visits.eligibility(sold, visits.eligibleSlugs, visits.settings).status !== "eligible") {
          homeVisit = { status: "unavailable", distanceKm: null };
        } else {
          const visit = visits.quote(visits.base, { lat: point.lat, lng: point.lng }, visits.settings);
          homeVisit = { status: visit.ok ? "inside" : "outside", distanceKm: visit.distanceKm };
          if (visit.ok) calloutFee = visit.calloutFee;
        }
      }
      const total = sold.reduce((sum, line) => sum + line.price, 0) + calloutFee;

      let giftCard: Extract<QuoteResult, { ok: true }>["giftCard"] = { status: "none", value: 0 };
      const giftCardCode = text(fields.giftCardCode);
      if (giftCardCode) {
        const usable = deps.giftCards === undefined ? null : await deps.giftCards.usable(giftCardCode);
        if (usable === null || !usable.ok) {
          giftCard = { status: "invalid", value: 0 };
        } else {
          const value = deps.giftCards!.cardValue(usable.card, sold);
          giftCard = value > 0 ? { status: "applied", value } : { status: "not_applicable", value: 0 };
        }
      }
      const { deposit, balance } = deps.policy.depositAndBalance(total, giftCard.value, settings.depositPercent);
      const freeCancellationDeadline = deps.hours.isDate(fields.date) && deps.hours.isTime(fields.time)
        ? deps.policy.freeCancellationDeadline(deps.hours.zonedInstant(fields.date as string, fields.time as string, timeZone), settings.freeCancellationHours)
        : null;
      return {
        ok: true, lines, minutes: deps.basket.totalMinutes(lines, deps.basket.gapMinutes), calloutFee, total, deposit, balance,
        depositPercent: settings.depositPercent, member: !memberCode ? "none" : active !== null ? "applied" : "invalid", giftCard, homeVisit,
        freeCancellationDeadline,
      };
    },

    // The source's POST /api/reserve (see SOURCE.md).
    async reserve(input, payment) {
      checkPayment(payment);
      const body: Record<string, unknown> = isObject(input) ? input : {};
      const language = languageOf(body.language);
      if (body.honeypot) return { ok: true, kind: "ignored", path: `${deps.pathPrefix(language)}/` };
      if (!Array.isArray(body.items)) return refuse("MISSING_FIELDS");
      const name = text(body.name);
      const phone = text(body.phone);
      const email = addressOf(body.email);
      const message = text(body.message);
      if (!body.date || !body.time || !name || !phone || !email) return refuse("MISSING_FIELDS");
      if (!EMAIL.test(email)) return refuse("INVALID_EMAIL");
      if (name.length > LIMITS.name || phone.length > LIMITS.phone || email.length > LIMITS.email || message.length > LIMITS.message) return refuse("TOO_LONG");

      const { schedule } = await deps.activeSchedule();
      const check = deps.hours.checkBooking(body.date, body.time, schedule.hours, { timeZone, leadDays: deps.leadDays, now });
      if (!check.ok) return refuse(check.code);
      const date = body.date as string;
      const time = body.time as string;

      if (body.items.length === 0) return refuse("MISSING_FIELDS");
      const parsed = deps.basket.parseRequestedLines(body.items, deps.basket.maximumLines === undefined ? {} : { maximumLines: deps.basket.maximumLines });
      if (!parsed.ok) return refuse("MISSING_FIELDS");
      const lines = parsed.lines;
      const minutes = deps.basket.totalMinutes(lines, deps.basket.gapMinutes);
      if (!deps.policy.checkDuration(minutes, settings).ok) return refuse("INVALID_DURATION");

      // A visit at the customer's address: a full address with its point, within the area, and only items offered at home,
      // long enough.
      let homeVisit: HomeVisit | null = null;
      let calloutFee = 0;
      if (body.isHomeVisit === true) {
        const visits = deps.homeVisits;
        if (visits === undefined) return refuse("HOME_VISIT_INELIGIBLE");
        const address = visits.parseAddress(body.homeVisitAddress);
        if (address === null) return refuse("MISSING_FIELDS");
        const quote = visits.quote(visits.base, { lat: address.lat, lng: address.lng }, visits.settings);
        if (!quote.ok) return refuse("OUTSIDE_AREA");
        const fit = visits.eligibility(lines.map((line) => ({ itemSlug: line.itemSlug, minutes: line.minutes })), visits.eligibleSlugs, visits.settings);
        if (fit.status === "ineligible") return refuse("HOME_VISIT_INELIGIBLE");
        if (fit.status === "duration_shortfall") return refuse("HOME_VISIT_TOO_SHORT");
        homeVisit = { address, distanceKm: quote.distanceKm, travelMinutes: quote.travelMinutes };
        calloutFee = quote.calloutFee;
      }

      // A member's voucher prices the items.
      const memberCode = text(body.memberCode);
      let member: Awaited<ReturnType<NonNullable<ReservationsDeps["memberPricing"]>["activeRule"]>> = null;
      if (memberCode) {
        member = deps.memberPricing === undefined ? null : await deps.memberPricing.activeRule(memberCode);
        if (member === null) return refuse("MEMBER_CODE_INVALID");
      }

      // A gift card can pay when it is usable and fewer open bookings hold it than it has sessions left.
      const giftCardCode = text(body.giftCardCode);
      let card: GiftCard | null = null;
      let sessionsLeft = 0;
      if (giftCardCode) {
        const usable = deps.giftCards === undefined ? null : await deps.giftCards.usable(giftCardCode);
        if (usable === null || !usable.ok) return refuse("GIFT_CARD_INVALID");
        if ((await cardHolds(usable.card.code)) >= usable.sessionsLeft) return refuse("GIFT_CARD_IN_USE");
        card = usable.card;
        sessionsLeft = usable.sessionsLeft;
      }

      // Every price from the catalogue, through the member's rule when there is one.
      const items: ReservationItem[] = [];
      for (const line of lines) {
        const item = deps.catalogue.item(line.itemSlug, language);
        if (item === null) return refuse("UNKNOWN_ITEM");
        let priced: { price: number; minutes: number } | null;
        if (member !== null) {
          priced = deps.memberPricing!.resolveItemPrice(member.rule, item.slug, item.categorySlug, item.options, line.minutes);
        } else {
          const option = deps.catalogue.option(item.slug, line.minutes, language);
          priced = option === null ? null : { price: option.price, minutes: line.minutes };
        }
        if (priced === null || !whole(priced.price)) return refuse("UNKNOWN_ITEM");
        items.push({ itemSlug: item.slug, itemName: item.title, categorySlug: item.categorySlug, minutes: line.minutes, price: priced.price });
      }

      const total = items.reduce((sum, item) => sum + item.price, 0) + calloutFee;
      const giftCardValue = card === null ? 0 : deps.giftCards!.cardValue(card, items);
      if (card !== null && giftCardValue === 0) return refuse("GIFT_CARD_NOT_APPLICABLE");
      const { deposit, balance } = deps.policy.depositAndBalance(total, giftCardValue, settings.depositPercent);

      // The time again, just before the booking is stored.
      const planned = { date, time, timeZone, minutes, homeVisit };
      const busySpan = span(planned);
      if ((await slotState(busySpan.start, busySpan.end)) === "taken") return refuse("SLOT_TAKEN", 409);

      const cancelToken = newToken();
      const ownerCancelToken = newToken();
      if (typeof cancelToken !== "string" || !cancelToken || cancelToken === ownerCancelToken) throw new RangeError("newToken gives a different text each time");
      const createdAt = now();
      const document = {
        status: deposit === 0 ? "confirmed" : "awaiting_payment", items, date, time, timeZone, startsAt: deps.hours.zonedInstant(date, time, timeZone), minutes,
        clientName: name, clientPhone: phone, clientEmail: email, message, language, currency, total, deposit, balance, calloutFee, homeVisit,
        memberCode: member === null ? null : member.voucher.code, memberName: member === null ? null : member.voucher.name,
        giftCardCode: card === null ? null : card.code, giftCardValue, giftCardConsumed: false, cancelToken, ownerCancelToken, calendarEvent: null,
        createdAt,
      };
      // With a gift card, the holds are counted again under the card's lock and the booking is stored before the lock goes, so
      // bookings made at the same moment with one card take it in turn: the first ones stored keep it, as many as it has
      // sessions left, and the others are refused before anything is stored.
      const held = card;
      const stored = held === null ? await reservations().insertOne(document)
        : await withCardLock(held.code, async () => ((await cardHolds(held.code)) < sessionsLeft ? reservations().insertOne(document) : null));
      if (stored === null) return refuse("GIFT_CARD_IN_USE");
      const { insertedId } = stored;
      const reservation = { _id: insertedId, ...document } as Reservation;

      // Nothing to pay online: confirmed at once.
      if (deposit === 0) {
        await afterConfirmation(reservation);
        return { ok: true, kind: "confirmed", id: insertedId, token: cancelToken };
      }

      // The deposit through a checkout, or an app's sheet payment, that comes back with the booking's id.
      const lineItems = [{ name: depositText(language, date, time), amount: deposit, quantity: 1 }];
      const metadata = { kind: "reservation", reservationId: insertedId };
      let started: { ok: true; paymentId: string; result: ReserveResult } | Failure;
      try {
        if (payment.kind === "checkout") {
          const made = await deps.payments.createCheckout({
            lineItems, customerEmail: email, language, metadata, successUrl: payment.successUrl, cancelUrl: payment.cancelUrl,
            expiresAt: deps.policy.checkoutExpiry(createdAt, settings.checkoutMinutes),
          });
          started = !made.ok ? made
            : { ok: true, paymentId: made.id, result: { ok: true, kind: "checkout", id: insertedId, token: cancelToken, checkout: { id: made.id, url: made.url } } };
        } else {
          const made = await deps.payments.createSheetPayment({ lineItems, customerEmail: email, metadata, ephemeralKeyVersion: payment.ephemeralKeyVersion });
          started = !made.ok ? made : {
            ok: true, paymentId: made.id,
            result: { ok: true, kind: "sheet", id: insertedId, token: cancelToken, sheet: { id: made.id, clientSecret: made.clientSecret, customer: made.customer, ephemeralKey: made.ephemeralKey } },
          };
        }
      } catch (error) {
        started = { ok: false, code: "PROVIDER_ERROR", message: String(error) };
      }
      if (!started.ok) {
        log(`no payment for booking ${insertedId}: ${started.code} ${started.message}`);
        await reservations().updateOne({ _id: insertedId, status: "awaiting_payment" },
          { $set: { status: "cancelled", cancelledAt: now(), cancelledBy: "shop", cancelReason: "checkout_failed" } });
        return refuse("CHECKOUT_FAILED", 500);
      }
      await reservations().updateOne({ _id: insertedId }, { $set: { checkoutId: started.paymentId } });
      return started.result;
    },

    async find(id, token) {
      if (!isSecret(id) || !isSecret(token)) return null;
      const found = (await reservations().findOne({ _id: id, cancelToken: token })) as Reservation | null;
      return found === null ? null : viewOf(found);
    },

    // The bookings made with an address, soonest first; the application confirms the address (email verification) first.
    async bookingsByEmail(address, options = {}) {
      const email = addressOf(address);
      if (!EMAIL.test(email) || email.length > LIMITS.email) return [];
      const after = options?.endsAfter;
      if (after !== undefined && !(after instanceof Date && Number.isFinite(after.getTime()))) throw new RangeError("endsAfter is a Date");
      const found = (await reservations().find({ clientEmail: email })) as Reservation[];
      return found.map(viewOf)
        .filter((view) => after === undefined || view.endsAt.getTime() > after.getTime())
        .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    },

    // The source's payment webhook for bookings (see SOURCE.md).
    async confirmPayment(summary: CheckoutSummary) {
      if (!isObject(summary) || !isObject(summary.metadata) || summary.metadata.kind !== "reservation") return ignored("not_reservation");
      const id = summary.metadata.reservationId;
      if (typeof id !== "string" || id === "") return ignored("not_found");
      const reservation = await read(id);
      if (reservation === null) return ignored("not_found");
      if (reservation.status !== "awaiting_payment") return ignored("not_awaiting_payment");
      if (summary.paid !== true || summary.amountTotal !== reservation.deposit || summary.currency !== reservation.currency) {
        log(`booking ${id}: the checkout did not pay its deposit (paid ${String(summary.paid)}, ${String(summary.amountTotal)} ${String(summary.currency)})`);
        return ignored("payment_mismatch");
      }
      const paymentReference = typeof summary.paymentReference === "string" && summary.paymentReference !== "" ? summary.paymentReference : null;
      if (paymentReference === null) log(`booking ${id}: the payment has no reference, so it cannot be refunded here`);
      const reference = paymentReference === null ? {} : { paymentReference };

      // The lead time and the hours as they were when the booking was made, under the schedule in force now, then the time.
      const { schedule } = await deps.activeSchedule();
      const check = deps.hours.checkBooking(reservation.date, reservation.time, schedule.hours,
        { timeZone: reservation.timeZone, leadDays: deps.leadDays, now: () => reservation.createdAt });
      let reason: "too_late" | "slot_lost" | null = null;
      if (!check.ok) {
        reason = "too_late";
      } else {
        const { start, end } = span(reservation);
        if ((await slotState(start, end)) === "taken") reason = "slot_lost";
      }

      if (reason !== null) {
        const claimed = await reservations().findOneAndUpdate({ _id: id, status: "awaiting_payment" },
          { $set: { status: "cancelled", cancelledAt: now(), cancelledBy: "shop", cancelReason: reason, refundStatus: "pending", ...reference } },
          { returnDocument: "after" });
        if (claimed === null) return ignored("already_handled");
        const outcome = await refund(claimed as Reservation);
        await recordRefund(id, outcome);
        const stored = (await read(id)) ?? (claimed as Reservation);
        const refundOutcome = outcome.ok ? "refunded" : "failed";
        await notify({ type: "payment-cancelled", reservation: stored, language: stored.language, reason, refund: refundOutcome, deposit: stored.deposit });
        if (!outcome.ok) {
          log(`the refund of booking ${id} failed: ${outcome.error}`);
          await notify({ type: "refund-failed", reservation: stored, language: stored.language, reason, deposit: stored.deposit, error: outcome.error });
        }
        return { outcome: "cancelled", reason, refund: refundOutcome };
      }

      const confirmed = await reservations().findOneAndUpdate({ _id: id, status: "awaiting_payment" },
        { $set: { status: "confirmed", paidAt: now(), ...reference } }, { returnDocument: "after" });
      if (confirmed === null) return ignored("already_handled");
      await afterConfirmation(confirmed as Reservation);
      return { outcome: "confirmed" };
    },

    // The source's GET /api/reservations/cancel (see SOURCE.md).
    async preview(token) {
      if (typeof token !== "string" || token === "") return null;
      const reservation = (await reservations().findOne({ $or: [{ cancelToken: token }, { ownerCancelToken: token }] })) as Reservation | null;
      if (reservation === null || reservation.status === "awaiting_payment") return null;
      const by = reservation.ownerCancelToken === token ? "owner" : "customer";
      const terms = { startsAt: reservation.startsAt, now: now(), by, freeCancellationHours: settings.freeCancellationHours } as const;
      const hasDeposit = Boolean(reservation.paymentReference);
      const preview: CancelPreview = {
        items: reservation.items.map((item) => ({ itemName: item.itemName, minutes: item.minutes })), date: reservation.date, time: reservation.time,
        timeZone: reservation.timeZone, startsAt: reservation.startsAt, minutes: reservation.minutes, clientName: reservation.clientName,
        status: reservation.status, by, refundEligible: deps.policy.refundEligible({ ...terms, hasDeposit }),
        giftCardForfeited: deps.policy.cardConsumedByCancellation({ ...terms, hasCard: reservation.giftCardCode !== null }),
        freeCancellationDeadline: deps.policy.freeCancellationDeadline(reservation.startsAt, settings.freeCancellationHours),
        language: reservation.language, deposit: hasDeposit ? reservation.deposit : null, currency: reservation.currency,
        giftCardCode: reservation.giftCardCode, homeVisit: reservation.homeVisit !== null,
      };
      return preview;
    },

    // The source's POST /api/reservations/cancel (see SOURCE.md).
    async cancel(token): Promise<CancelResult> {
      if (typeof token !== "string" || token === "") return { ok: false, status: 400, code: "MISSING_TOKEN" };
      const tokenFilter = { $or: [{ cancelToken: token }, { ownerCancelToken: token }] };
      const cancelledAt = now();
      const claimed = (await reservations().findOneAndUpdate({ ...tokenFilter, status: "confirmed" }, { $set: { status: "cancelled", cancelledAt } },
        { returnDocument: "before" })) as Reservation | null;
      if (claimed === null) {
        const existing = await reservations().findOne(tokenFilter);
        if (existing?.status === "cancelled") return { ok: false, status: 400, code: "ALREADY_CANCELLED" };
        if (existing?.status === "completed") return { ok: false, status: 400, code: "ALREADY_COMPLETED" };
        return { ok: false, status: 404, code: "NOT_FOUND" };
      }
      const id = claimed._id;
      const by = claimed.ownerCancelToken === token ? "owner" : "customer";
      try {
        await reservations().updateOne({ _id: id }, { $set: { cancelledBy: by, ...(by === "owner" ? { cancelReason: "business" } : {}) } });
      } catch (error) {
        log(`booking ${id}: who cancelled was not recorded`, error);
      }
      const terms = { startsAt: claimed.startsAt, now: cancelledAt, by, freeCancellationHours: settings.freeCancellationHours } as const;

      // A late cancellation by the customer uses up the gift card, like the deposit.
      let cardConsumed = false;
      if (claimed.giftCardCode !== null && deps.policy.cardConsumedByCancellation({ ...terms, hasCard: true })) {
        if (deps.giftCards === undefined) {
          log(`booking ${id}: gift card ${claimed.giftCardCode} should be used up, but the shop has no gift cards service`);
        } else {
          try {
            cardConsumed = await deps.giftCards.consume(claimed.giftCardCode);
            if (cardConsumed) await reservations().updateOne({ _id: id }, { $set: { giftCardConsumed: true } });
            else log(`booking ${id}: gift card ${claimed.giftCardCode} had no session left to use up`);
          } catch (error) {
            log(`booking ${id}: gift card ${claimed.giftCardCode} was not used up`, error);
          }
        }
      }

      let refundOutcome: RefundOutcome = "none";
      let refundError: string | null = null;
      if (claimed.paymentReference) {
        if (!deps.policy.refundEligible({ ...terms, hasDeposit: true })) {
          refundOutcome = "not_eligible";
          try {
            await reservations().updateOne({ _id: id }, { $set: { refundStatus: "not_eligible" } });
          } catch (error) {
            log(`booking ${id}: the refund status was not recorded`, error);
          }
        } else {
          const outcome = await refund(claimed);
          await recordRefund(id, outcome);
          refundOutcome = outcome.ok ? "refunded" : "failed";
          if (!outcome.ok) {
            refundError = outcome.error;
            log(`the refund of booking ${id} failed: ${outcome.error}`);
          }
        }
      }

      if (claimed.calendarEvent !== null) {
        try {
          if (!(await deps.calendar.deleteEvent(claimed.calendarEvent))) log(`booking ${id}: its calendar event was not deleted`);
        } catch (error) {
          log(`booking ${id}: its calendar event was not deleted`, error);
        }
      }

      let stored: Reservation = { ...claimed, status: "cancelled", cancelledAt };
      try {
        stored = (await read(id)) ?? stored;
      } catch (error) {
        log(`booking ${id} could not be read back`, error);
      }
      const deposit = claimed.paymentReference ? claimed.deposit : 0;
      if (refundError !== null) {
        await notify({ type: "refund-failed", reservation: stored, language: stored.language, reason: by === "owner" ? "business_cancel" : "customer_cancel", deposit, error: refundError });
      }
      await notify({ type: "cancelled", reservation: stored, language: stored.language, by, refund: refundOutcome, cardConsumed, deposit });
      return { ok: true, refund: refundOutcome, by, cardConsumed };
    },

    // The source's GET /api/reservations/status (see SOURCE.md).
    async status(checkoutId) {
      if (typeof checkoutId !== "string" || checkoutId === "" || checkoutId.length > 255) return null;
      const found = await reservations().findOne({ checkoutId }, { projection: { status: 1, cancelReason: 1 } });
      if (found === null) return null;
      return { status: found.status as Reservation["status"], ...(found.cancelReason ? { cancelReason: found.cancelReason as Reservation["cancelReason"] } : {}) };
    },

    eventText(reservation, override) {
      return eventText(reservation, { hours: deps.hours, money: deps.money, labels: { ...labels, ...override } });
    },
  };
}
