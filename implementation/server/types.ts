// The parts of the required interfaces this component calls, as structural types (the application passes the providing
// components' objects), and the documents and results of this one.

export type Money = number;
export type LocalText = Record<string, string>;

export type RecordsDoc = { _id: string; [field: string]: unknown };
export type RecordsCollection = {
  insertOne(doc: Record<string, unknown>): Promise<{ insertedId: string }>;
  findOne(filter: Record<string, unknown>, options?: { projection?: Record<string, 0 | 1> }): Promise<RecordsDoc | null>;
  find(filter: Record<string, unknown>): Promise<RecordsDoc[]>;
  updateOne(filter: Record<string, unknown>, update: Record<string, unknown>): Promise<unknown>;
  deleteOne(filter: Record<string, unknown>): Promise<unknown>;
  findOneAndUpdate(filter: Record<string, unknown>, update: Record<string, unknown>, options?: { returnDocument?: "before" | "after" }): Promise<RecordsDoc | null>;
  createIndexes(indexes: Array<{ key: Record<string, 1 | -1>; unique?: boolean; sparse?: boolean }>): Promise<unknown>;
};
export type RecordsStore = { collection(name: string): unknown };

export type CheckoutRequest = {
  lineItems: Array<{ name: string; amount: Money; quantity?: number }>; customerEmail?: string; language?: string; metadata: Record<string, string>;
  successUrl: string; cancelUrl: string; expiresAt?: Date;
};
export type CheckoutSummary = {
  id: string; paid: boolean; amountTotal: Money; currency: string; metadata: Record<string, string>; paymentReference: string | null; customerEmail: string | null;
};
export type Failure = { ok: false; code: string; message: string };
export type SheetRequest = { lineItems: CheckoutRequest["lineItems"]; customerEmail?: string; metadata: Record<string, string>; ephemeralKeyVersion: string };
export type SheetPayment = { id: string; clientSecret: string; customer: string; ephemeralKey: string };
export type PaymentsClient = {
  readonly currency: string;
  createCheckout(request: CheckoutRequest): Promise<{ ok: true; id: string; url: string } | Failure>;
  createSheetPayment(request: SheetRequest): Promise<({ ok: true } & SheetPayment) | Failure>;
  refund(request: { paymentReference: string; idempotencyKey: string; amount?: Money }): Promise<{ ok: true; id: string | null; already: boolean } | Failure>;
};

export type BusyBlock = { start: string; end: string };
export type CalendarEventReference = { id: string; calendar: string };
export type CalendarClient = {
  busy(query: { calendars: string[]; from: Date; to: Date }): Promise<BusyBlock[] | null>;
  createEvent(event: { calendar: string; start: Date; end: Date; summary: string; description: string; timeZone: string }):
    Promise<{ id: string; link: string | null; calendar: string } | null>;
  deleteEvent(event: CalendarEventReference): Promise<boolean>;
};

export type Window = { open: string; close: string };
export type WeekHours = Record<string, Window[]>;
export type Schedule = { id: string; name?: LocalText; hours: WeekHours; byAppointmentDays?: number[] };
export type BookingCalendar = { timeZone: string; schedules: Schedule[]; defaultSchedule: string };
export type ScheduleState = { schedule: Schedule; updatedAt: Date | null };
export type BookingCheck = { ok: true } | { ok: false; code: "INVALID_FORMAT" | "TOO_SOON" | "CLOSED_DAY" | "OUTSIDE_HOURS" };
export type OpeningHoursModule = {
  isDate(text: unknown): boolean;
  isTime(text: unknown): boolean;
  checkBooking(date: unknown, time: unknown, hours: WeekHours, options: { timeZone: string; leadDays: number; now?: () => Date }): BookingCheck;
  windowsOn(hours: WeekHours, date: string): Window[];
  closedDays(hours: WeekHours): number[];
  earliestBookableDate(timeZone: string, leadDays: number, now?: () => Date): string;
  zonedInstant(date: string, time: string, timeZone: string): Date;
  wallTime(instant: Date, timeZone: string): string;
};

export type Slot = { start: string; end: string };
export type AppointmentSlotsModule = {
  availableSlots(hours: OpeningHoursModule, request: {
    date: string; windows: Window[]; timeZone: string; durationMinutes: number; bufferMinutes?: number; stepMinutes?: number; busy: BusyBlock[];
  }): Slot[];
  eventInterval(hours: OpeningHoursModule, request: { date: string; time: string; timeZone: string; durationMinutes: number; travelMinutes?: number }):
    { start: Date; end: Date };
  overlaps(start: Date, end: Date, busy: Array<{ start?: string | null; end?: string | null }>): boolean;
  busyWindow(hours: OpeningHoursModule, date: string, windows: Window[], timeZone: string): { from: Date; to: Date } | null;
};

export type BookingPolicySettings = {
  depositPercent: number; freeCancellationHours: number; holdMinutes: number; checkoutMinutes: number; minimumMinutes: number; maximumMinutes: number;
};
export type CancellationTerms = { startsAt: Date; now: Date; by: "customer" | "owner"; freeCancellationHours: number };
export type BookingPolicyModule = {
  depositAndBalance(total: Money, cardValue: Money, depositPercent: number): { deposit: Money; balance: Money };
  freeCancellationDeadline(startsAt: Date, hours: number): Date;
  refundEligible(input: CancellationTerms & { hasDeposit: boolean }): boolean;
  cardConsumedByCancellation(input: CancellationTerms & { hasCard: boolean }): boolean;
  holdActive(createdAt: Date, now: Date, holdMinutes: number): boolean;
  checkoutExpiry(now: Date, checkoutMinutes: number): Date;
  checkDuration(minutes: unknown, settings: { minimumMinutes: number; maximumMinutes: number }): { ok: true } | { ok: false; code: "INVALID_DURATION" };
};

export type PriceOption = { minutes: number | null; price: Money };
export type CatalogueItem = { slug: string; categorySlug: string; title: string; options: readonly PriceOption[] };
export type CatalogueQuery = {
  languages(): string[];
  item(slug: string, language: string): CatalogueItem | null;
  option(slug: string, minutes: number, language: string): PriceOption | null;
};

export type RequestedLine = { itemSlug: string; minutes: number; categorySlug?: string };
export type BasketModule = {
  parseRequestedLines(raw: unknown, options?: { maximumLines?: number }): { ok: true; lines: RequestedLine[] } | { ok: false; code: string };
  totalMinutes(lines: ReadonlyArray<{ minutes: number }>, gapMinutes: number): number;
};

export type MoneyModule = { formatMoney(amount: Money, currency: string, language: string): string };

export type GiftCard = { code: string; kind: string; amount: Money; itemName: string; itemSlug: string | null; [field: string]: unknown };
export type GiftCardsService = {
  readonly currency: string;
  usable(code: string): Promise<{ ok: true; card: GiftCard; sessionsLeft: number } | { ok: false; reason: string }>;
  cardValue(card: GiftCard, lines: Array<{ itemSlug: string; itemName: string; price: Money }>): Money;
  consume(code: string): Promise<boolean>;
};

export type PricingRule = Record<string, unknown>;
export type MemberPricingService = {
  activeRule(code: string): Promise<{ rule: PricingRule; voucher: { code: string; name: string } } | null>;
  resolveItemPrice(rule: PricingRule | null, slug: string, categorySlug: string, options: readonly PriceOption[], minutes: number):
    { price: Money; minutes: number } | null;
};

export type Point = { lat: number; lng: number };
export type HomeAddress = { street: string; city: string; postalCode: string; notes: string; lat: number; lng: number };
export type HomeVisitSettings = { radiusKm: number; calloutFee: Money; travelMinutes: number; minimumMinutes: number; gapMinutes: number };
export type HomeVisitsModule = {
  eligibility(lines: Array<{ itemSlug: string; minutes: number }>, eligibleSlugs: readonly string[], options: { minimumMinutes: number; gapMinutes: number }):
    { status: "eligible" } | { status: "duration_shortfall"; totalMinutes: number } | { status: "ineligible" };
  quote(base: Point, point: Point, options: { radiusKm: number; calloutFee: Money; travelMinutes: number }):
    { ok: true; distanceKm: number; calloutFee: Money; travelMinutes: number } | { ok: false; code: "OUTSIDE_AREA"; distanceKm: number };
  parseAddress(raw: unknown): HomeAddress | null;
};

export type ReservationStatus = "awaiting_payment" | "confirmed" | "cancelled" | "completed";
// A booking's state now: expired is a booking still awaiting payment after its payment's end (booking-policy's checkoutExpiry
// from createdAt). A payment that still arrives confirms it when the time is free, and is refunded otherwise.
export type BookingState = ReservationStatus | "expired";
export type CancelReason = "too_late" | "slot_lost" | "business" | "checkout_failed";
export type RefundOutcome = "none" | "refunded" | "not_eligible" | "failed";
export type ReservationItem = { itemSlug: string; itemName: string; categorySlug: string; minutes: number; price: Money };
export type HomeVisit = { address: HomeAddress; distanceKm: number; travelMinutes: number };

// One booking as the reservations collection keeps it (reservation.schema.json).
export type Reservation = {
  _id: string;
  status: ReservationStatus;
  items: ReservationItem[];
  date: string;
  time: string;
  timeZone: string;
  startsAt: Date;
  minutes: number;
  clientName: string;
  clientPhone: string;
  clientEmail: string;
  message: string;
  language: string;
  currency: string;
  total: Money;
  deposit: Money;
  balance: Money;
  calloutFee: Money;
  homeVisit: HomeVisit | null;
  memberCode: string | null;
  memberName: string | null;
  giftCardCode: string | null;
  giftCardValue: Money;
  giftCardConsumed: boolean;
  cancelToken: string;
  ownerCancelToken: string;
  calendarEvent: CalendarEventReference | null;
  createdAt: Date;
  checkoutId?: string;
  paymentReference?: string;
  paidAt?: Date;
  refundStatus?: "pending" | "refunded" | "not_eligible" | "failed";
  refundId?: string;
  refundedAt?: Date;
  cancelledAt?: Date;
  cancelledBy?: "customer" | "owner" | "shop";
  cancelReason?: CancelReason;
};

export type ReservationEvent =
  | { type: "confirmed"; reservation: Reservation; language: string; deposit: Money; balance: Money; cancelUrl: string; ownerCancelUrl: string; freeCancellationDeadline: Date }
  | { type: "cancelled"; reservation: Reservation; language: string; by: "customer" | "owner"; refund: RefundOutcome; cardConsumed: boolean; deposit: Money }
  | { type: "payment-cancelled"; reservation: Reservation; language: string; reason: "too_late" | "slot_lost"; refund: "refunded" | "failed"; deposit: Money }
  | { type: "refund-failed"; reservation: Reservation; language: string; reason: "too_late" | "slot_lost" | "business_cancel" | "customer_cancel"; deposit: Money; error?: string };

export type EventLabels = {
  language: string; client: string; phone: string; email: string; notes: string; items: string; gap: string; totalDuration: string; minutes: string;
  more: string; homeVisitMark: string; homeVisit: string; address: string; instructions: string; calloutFee: string; travel: string;
  treatmentTime: string; memberCode: string; memberMark: string; giftCard: string; deposit: string; balance: string;
};

export type ReservationsDeps = {
  records: RecordsStore;
  payments: PaymentsClient;
  calendar: CalendarClient;
  calendars: { bookings: string; travel?: string; busy: string[] };
  hours: OpeningHoursModule;
  slots: AppointmentSlotsModule;
  policy: BookingPolicyModule & { settings: BookingPolicySettings };
  catalogue: CatalogueQuery;
  basket: BasketModule & { gapMinutes: number; maximumLines?: number };
  money: MoneyModule & { currency: string };
  bookingCalendar: BookingCalendar;
  activeSchedule: () => Promise<ScheduleState>;
  leadDays: number;
  bufferMinutes: number;
  stepMinutes: number;
  giftCards?: GiftCardsService;
  memberPricing?: MemberPricingService;
  homeVisits?: HomeVisitsModule & { base: Point; eligibleSlugs: readonly string[]; settings: HomeVisitSettings };
  notify: (event: ReservationEvent) => Promise<void>;
  siteAddress: string;
  pathPrefix: (language: string) => string;
  ownerLanguage?: string;
  labels?: Partial<EventLabels>;
  depositLabel?: LocalText;
  now?: () => Date;
  newToken?: () => string;
};

export type ReserveCode =
  | "MISSING_FIELDS" | "INVALID_EMAIL" | "TOO_LONG" | "INVALID_FORMAT" | "TOO_SOON" | "CLOSED_DAY" | "OUTSIDE_HOURS" | "INVALID_DURATION"
  | "HOME_VISIT_INELIGIBLE" | "HOME_VISIT_TOO_SHORT" | "OUTSIDE_AREA" | "MEMBER_CODE_INVALID" | "GIFT_CARD_INVALID" | "GIFT_CARD_IN_USE"
  | "GIFT_CARD_NOT_APPLICABLE" | "UNKNOWN_ITEM" | "SLOT_TAKEN" | "CHECKOUT_FAILED";
// How the customer pays the deposit: the provider's checkout page, or an app's payment sheet in the app SDK's Stripe API version.
export type PaymentChoice = { kind: "checkout"; successUrl: string; cancelUrl: string } | { kind: "sheet"; ephemeralKeyVersion: string };
// A booking just made: its id and the customer's token (to see or cancel it), and the deposit's payment when one is due.
export type ReserveResult =
  | { ok: true; kind: "ignored"; path: string }
  | { ok: true; kind: "confirmed"; id: string; token: string }
  | { ok: true; kind: "checkout"; id: string; token: string; checkout: { id: string; url: string } }
  | { ok: true; kind: "sheet"; id: string; token: string; sheet: SheetPayment }
  | { ok: false; status: 400 | 409 | 500; code: ReserveCode };
// A booking as its customer's token shows it, with the booking policy's answers for now.
export type BookingView = {
  id: string; token: string; status: BookingState; language: string;
  date: string; time: string; timeZone: string; startsAt: Date; endsAt: Date; minutes: number;
  items: ReservationItem[]; currency: string; total: Money; calloutFee: Money; deposit: Money; balance: Money; depositPaid: boolean;
  homeVisit: HomeVisit | null; memberCode: string | null; giftCardCode: string | null; giftCardValue: Money;
  freeCancellationDeadline: Date; refundOnCancel: boolean; paymentExpiresAt: Date | null; createdAt: Date;
  cancelledAt: Date | null; cancelledBy: "customer" | "owner" | "shop" | null; cancelReason: CancelReason | null;
  refundStatus: "pending" | "refunded" | "not_eligible" | "failed" | null;
};
// The price of a booking before it is asked for, as reserve prices it.
export type QuoteLine = { itemSlug: string; itemName: string; minutes: number; price: Money; listPrice: Money; available: boolean };
export type QuoteResult =
  | {
      ok: true; lines: QuoteLine[]; minutes: number; calloutFee: Money; total: Money; deposit: Money; balance: Money; depositPercent: number;
      member: "none" | "applied" | "invalid"; giftCard: { status: "none" | "applied" | "invalid" | "not_applicable"; value: Money };
      homeVisit: { status: "none" | "inside" | "outside" | "unavailable"; distanceKm: number | null }; freeCancellationDeadline: Date | null;
    }
  | { ok: false; status: 400; code: "MISSING_FIELDS" };
export type ConfirmOutcome =
  | { outcome: "confirmed" }
  | { outcome: "cancelled"; reason: "too_late" | "slot_lost"; refund: "refunded" | "failed" }
  | { outcome: "ignored"; reason: "not_reservation" | "not_found" | "not_awaiting_payment" | "payment_mismatch" | "already_handled" };
export type CancelResult =
  | { ok: true; refund: RefundOutcome; by: "customer" | "owner"; cardConsumed: boolean }
  | { ok: false; status: 400 | 404; code: "MISSING_TOKEN" | "NOT_FOUND" | "ALREADY_CANCELLED" | "ALREADY_COMPLETED" };
export type CancelPreview = {
  items: Array<{ itemName: string; minutes: number }>; date: string; time: string; timeZone: string; startsAt: Date; minutes: number; clientName: string;
  status: ReservationStatus; by: "customer" | "owner"; refundEligible: boolean; giftCardForfeited: boolean; freeCancellationDeadline: Date;
  language: string; deposit: Money | null; currency: string; giftCardCode: string | null; homeVisit: boolean;
};
export type ScheduleInfo = { id: string; hours: WeekHours; closedDays: number[]; byAppointmentDays: number[]; updatedAt: Date | null };
export type AvailabilityResult =
  | { ok: true; date: string; minutes: number; slots: Slot[] }
  | { ok: false; status: 400; code: "INVALID_DURATION" | "INVALID_DATE" | "TOO_SOON" };

export type Reservations = {
  ensureIndexes(): Promise<void>;
  scheduleInfo(): Promise<ScheduleInfo>;
  availability(query: { date: unknown; minutes: unknown; travel?: boolean }): Promise<AvailabilityResult>;
  quote(input: unknown): Promise<QuoteResult>;
  reserve(input: unknown, payment: PaymentChoice): Promise<ReserveResult>;
  find(id: unknown, token: unknown): Promise<BookingView | null>;
  bookingsByEmail(email: unknown, options?: { endsAfter?: Date }): Promise<BookingView[]>;
  confirmPayment(summary: CheckoutSummary): Promise<ConfirmOutcome>;
  preview(token: unknown): Promise<CancelPreview | null>;
  cancel(token: unknown): Promise<CancelResult>;
  status(checkoutId: unknown): Promise<{ status: ReservationStatus; cancelReason?: CancelReason } | null>;
  eventText(reservation: Reservation, labels?: Partial<EventLabels>): { summary: string; description: string };
};
