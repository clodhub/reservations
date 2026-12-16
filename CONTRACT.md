# Reservations component

## Purpose and facilities
The booking path of the shop, from the source's reserve, cancel, status and availability routes. `availability` gives the starts a booking of a given length can take on a date, from the schedule in force and the busy calendars. `quote` prices a booking before it is asked for, as `reserve` prices it. `reserve` checks a booking request (a honeypot, the fields, the lead time and the opening hours, the length), prices every item from the catalogue (through the member's plan with a member code), takes a home visit's call-out fee and a gift card's value, works out the deposit, checks the time against the busy calendars once more and stores the booking (with a gift card, under the card's lock, so that bookings made at once with one card take it in turn and the first ones stored keep it, as many as it has sessions left; the others are refused with `GIFT_CARD_IN_USE` and nothing is stored for them), answering its id and the customer's token: confirmed at once when no deposit is due, else waiting for the deposit's payment on the provider's checkout page or in an app's payment sheet. `find` shows a booking to the holder of its id and token, with the booking policy's answers for now; a booking still awaiting payment after its payment's end is expired. `bookingsByEmail` gives a customer's wallet the bookings of a confirmed address. `confirmPayment` settles a paid deposit: it confirms the booking, or cancels and refunds it when the time was lost or the schedule no longer opens it. `cancel` cancels by the customer's or the owner's secret, refunding and using up gift cards by booking policy, and `preview` and `status` serve the cancellation and success pages. Every collaborator is passed in; emails are the application's (`notify`).

Facilities: `booking` (Booking requests quoted, checked against the lead time, the schedule and the busy calendars and priced from the catalogue, confirmed at once or after the deposit's checkout or sheet payment, and read by id and token or by address); `availability` (The starts a booking of a given length can take on a date, and the schedule in force); `cancellation` (Cancellation by the customer's or the owner's secret link, with refunds, gift card use and calendar clean-up by policy).

## User inputs
No settings of its own: the numbers come from its collaborators' settings (booking-policy's deposit, cancellation and hold times, opening-hours' lead days, appointment-slots' step and buffer, home-visits' radius, fee and travel time), which the application passes in.

## Artefacts and dependencies
`component.json` maps every `implementation/` source into `components/reservations/`:

- `implementation/server/event-text.ts` -> `components/reservations/server/event-text.ts`
- `implementation/server/index.ts` -> `components/reservations/server/index.ts`
- `implementation/server/reservations.ts` -> `components/reservations/server/reservations.ts`
- `implementation/server/types.ts` -> `components/reservations/server/types.ts`

Dependencies: none.
`tools.lock.json` pins verification tools: node 26.5. Licence: `Apache-2.0` (`LICENCE`, `NOTICE`).

## Provided interfaces
- `interfaces/reservations.json` defines `reservations` (com.clodhub/reservations) version 2.0.0.

## Required interfaces
- `records` (com.clodhub/records) version 1.0.0, supplied by the recipe or application.
- `payments` (com.clodhub/payments) version 1.0.0, supplied by the recipe or application.
- `calendar` (com.clodhub/calendar) version 1.1.0, supplied by the recipe or application.
- `opening-hours` (com.clodhub/opening-hours) version 1.0.0, supplied by the recipe or application.
- `appointment-slots` (com.clodhub/appointment-slots) version 1.1.0, supplied by the recipe or application.
- `booking-policy` (com.clodhub/booking-policy) version 1.0.0, supplied by the recipe or application.
- `shop-catalogue` (com.clodhub/shop-catalogue) version 2.0.0, supplied by the recipe or application.
- `basket` (com.clodhub/basket) version 1.0.0, supplied by the recipe or application.
- `money` (com.clodhub/money) version 1.0.0, supplied by the recipe or application.
- `gift-cards` (com.clodhub/gift-cards) version 1.0.0, supplied by the recipe or application (optional; may stay unconnected).
- `member-pricing` (com.clodhub/member-pricing) version 1.0.0, supplied by the recipe or application (optional; may stay unconnected).
- `home-visits` (com.clodhub/home-visits) version 1.1.0, supplied by the recipe or application (optional; may stay unconnected).

Without gift-cards every gift card code is `GIFT_CARD_INVALID`, without member-pricing every member code is `MEMBER_CODE_INVALID`, and without home-visits a home visit request is `HOME_VISIT_INELIGIBLE`; a late cancellation of a booking that holds a gift card then logs that the card was not used up.

## Integration
Server only. The application creates the service once per process with `createReservations(deps)`, calls `ensureIndexes()` once, and serves the source's routes from it: `POST /api/reserve` answers `reserve(body, { kind: "checkout", successUrl: <site><prefix>/reserve/success?checkout={CHECKOUT_ID}, cancelUrl: <site><prefix>/reserve/cancelled })` (an ignored request with its `path` as the source's `{url}`, a confirmed one as `{confirmed: true}`, a checkout as its `checkout.url`, a refusal with its status and code), and an app's booking passes `{ kind: "sheet", ephemeralKeyVersion }` and gets the `sheet` its payment sheet needs; the booking page's summary uses `quote(body)`; the customer keeps the answer's `id` and `token`, which `find(id, token)` reads; a customer's wallet asks `bookingsByEmail(email, { endsAfter })` once email verification has confirmed the address; the payment webhook passes checkouts and sheet payments whose `metadata.kind` is `reservation` to `confirmPayment`; `GET`/`POST /api/reservations/cancel` use `preview(token)` and `cancel(token)`; `GET /api/reservations/status` uses `status(checkoutId)`; `GET /api/availability` uses `availability` and `scheduleInfo`. `examples/consumer.ts` shows each route. `deps` carries the records store, the payments and calendar clients with the calendars to book into and to check (`calendars: { bookings, travel?, busy }`), the opening-hours, appointment-slots and booking-policy modules (booking-policy with its `settings`), the catalogue query, the basket module with `gapMinutes`, the money module with `currency`, the booking calendar and `activeSchedule` (opening-hours' `createActiveSchedule(...).get`), `leadDays`, `bufferMinutes`, `stepMinutes`, the optional gift cards and member pricing services and the home-visits module with `base`, `eligibleSlugs` and `settings`, `notify`, `siteAddress` and `pathPrefix`. `notify(event)` receives `confirmed`, `cancelled`, `payment-cancelled` and `refund-failed` events, each with the stored booking (both secrets included: the owner's cancellation address goes only to the owner) and its language; a failing `notify` is logged and never undoes a booking. Store failures throw; answer them with a 500 as the source did.

## Visual definition and connected examples
`visual/definition.json` maps its ports to the provided and required interfaces. `visual/examples/connected.json` connects the component to an illustrative application consumer. Both image formats and a text description are retained under `visual/output/`.

## Infrastructure
No service of its own: the bookings are documents in the records store's `reservations` collection, a few kilobytes each, with the source's indexes and unique indexes on both cancellation secrets. While a booking with a gift card is counted and stored, a document of the `reservationLocks` collection holds the card for at most ten seconds. Payments, calendars and email are the collaborators'.

## Verification
`tests/web.test.ts` drives whole bookings with doubles of every collaborator written from their class documents (`tests/fixtures/doubles.ts`, a byte copy of the class's, over memory-records' engine and opening-hours' zone functions): the checked collaborators and indexes, the honeypot, missing and malformed fields, the lead time and the schedule, prices from the catalogue and through member plans, gift card checks and holds (also for bookings made at once with one card, from two server instances whose clocks differ, and with a lock left by a stopped server), the time checked again (taken, touching, failing open), confirmation at once and its event and notice, the deposit checkout and its failure, an app's sheet payment and its failure, the booking read by its id and token (the policy's answers, expired after its payment's end, then paid late), the bookings of an address, the quote (member prices, gift card values, the call-out fee, refusals), paid checkouts confirmed once or cancelled and refunded (slot lost, too late as of createdAt, a failed or impossible refund), the cancellation preview, cancellation in time, late, by the owner and racing, gift card use, the success page status, availability and the schedule, home visits (address, area, fee, items offered at home, travel time in the busy check and the event), the event text in the shop's words and without the member's or the gift card's code, the stored document's shape, and the example's routes. The class's own suite (`classes/reservations-class/check.mjs`) checks the same contract with the same doubles.

- `node --test tests/web.test.ts` (web, required-local; tools: node 26.5)

## Scenarios and presentation
A customer books a 60-minute service for Wednesday at 10:00: the summary shows the price and the deposit, the time is free, half the price is due, the payment page opens (or the app's payment sheet), and when the payment arrives the booking is confirmed, the event appears in the bookings calendar and the application emails both sides. Another customer pays with a gift card that covers the deposit: no payment page, confirmed at once. A home visit adds the call-out fee and keeps the travel time free in the calendar. The owner cancels a booking from the link in the owner's email and the deposit goes back in full; a customer cancelling the evening before keeps nothing back and uses up the gift card.

## Updates and removal
Patch updates replace the files only; the booking documents follow `interfaces/reservation.schema.json`, which every version reads. Removing the component leaves the reservations collection in the records store.
