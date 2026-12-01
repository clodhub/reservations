# Reservations instructions

## For the agent
Include this component in the reservations slot when the shop takes bookings. Connect `records`, `payments`, `calendar`, `opening-hours`, `appointment-slots`, `booking-policy`, `shop-catalogue`, `basket` and `money` to their slots, and `gift-cards`, `member-pricing` and `home-visits` when the design includes those features (each is optional). It has no settings: set the deposit, cancellation and hold times on booking-policy, the lead days on opening-hours, the step and buffer on appointment-slots, and the home visit radius, fee and travel time on home-visits. Give it the calendars to book into and to check, and the site's address.

- Select package `pkg:clod/com.clodhub/reservations` version `0.3.0`.
- No installer settings.
- Connect the provided `reservations` (com.clodhub/reservations 2.0.0) to the consumer that needs it.
- Supply `records` (com.clodhub/records 1.0.0) from the component that provides it.
- Supply `payments` (com.clodhub/payments 1.0.0) from the component that provides it.
- Supply `calendar` (com.clodhub/calendar 1.1.0) from the component that provides it.
- Supply `opening-hours` (com.clodhub/opening-hours 1.0.0) from the component that provides it.
- Supply `appointment-slots` (com.clodhub/appointment-slots 1.1.0) from the component that provides it.
- Supply `booking-policy` (com.clodhub/booking-policy 1.0.0) from the component that provides it.
- Supply `shop-catalogue` (com.clodhub/shop-catalogue 2.0.0) from the component that provides it.
- Supply `basket` (com.clodhub/basket 1.0.0) from the component that provides it.
- Supply `money` (com.clodhub/money 1.0.0) from the component that provides it.
- Supply `gift-cards` from its slot when the design includes it; it is optional, and without it the matching requests are refused (see CONTRACT.md).
- Supply `member-pricing` from its slot when the design includes it; it is optional, and without it the matching requests are refused (see CONTRACT.md).
- Supply `home-visits` from its slot when the design includes it; it is optional, and without it the matching requests are refused (see CONTRACT.md).
- No accounts or keys are needed.

## For the developer
Create the service once per server process and call `ensureIndexes()` once. Pass `activeSchedule` as opening-hours' `createActiveSchedule({ records, calendar }).get`, `leadDays` from opening-hours' installed settings, `bufferMinutes` and `stepMinutes` from appointment-slots', booking-policy's module with its `settings`, the basket module with its `gapMinutes` (and `maximumLines`), the money module with its `currency` (it must equal the payments client's and the gift cards service's), and for home visits the module with the shop's point as `base`, the slugs offered at home as `eligibleSlugs` and its `settings`. `calendars.busy` lists every calendar whose events block a booking. Render the emails in `notify` from the event: the customer's confirmation with `cancelUrl`, the owner's with `ownerCancelUrl`, the cancellation notices, and a `refund-failed` alert to the owner. Give `labels` and `depositLabel` for event and payment page words in the shop's languages. The success page's address must keep `{CHECKOUT_ID}`, which the payments client fills in.

## How to check
From the component directory:

- `node --test tests/web.test.ts` (web, required-local; tools: node 26.5)
- The reservations class's own suite runs in review: `node classes/reservations-class/check.mjs` (whole bookings with doubles of every collaborator).
- `python3 -m clod review <digest> --store STORE --policy POLICY --trusted --allow-network` runs the packaged checks.
