import type { EventLabels, MoneyModule, OpeningHoursModule, Reservation } from "./types.ts";

// The words of a booking's calendar event, in English; the application passes its own (labels) for another language.
export const DEFAULT_LABELS: EventLabels = {
  language: "en", client: "Client", phone: "Phone", email: "Email", notes: "Notes", items: "Treatments", gap: "+ {minutes} min gap",
  totalDuration: "Total duration", minutes: "{minutes} min", more: "+ {count} more", homeVisitMark: "\u{1F3E0}", homeVisit: "HOME VISIT",
  address: "Address", instructions: "Special instructions", calloutFee: "Callout fee", travel: "Travel time: {minutes} min before and {minutes} min after",
  treatmentTime: "Treatment time", memberCode: "Member", memberMark: "member price", giftCard: "Gift card", deposit: "Deposit paid",
  balance: "To collect",
};

const fill = (template: string, values: Record<string, string | number>) =>
  template.replace(/\{([A-Za-z]+)\}/g, (match, key: string) => (key in values ? String(values[key]) : match));

// The summary and description of a booking's calendar event.
export function eventText(reservation: Reservation, tools: { hours: OpeningHoursModule; money: MoneyModule; labels: EventLabels }): { summary: string; description: string } {
  const { labels } = tools;
  const amount = (value: number) => tools.money.formatMoney(value, reservation.currency, labels.language);
  const [first, ...rest] = reservation.items;
  let title = rest.length > 0 ? `${first.itemName} ${fill(labels.more, { count: rest.length })}` : first.itemName;
  if (reservation.memberCode !== null && labels.memberMark) title += ` [${labels.memberMark}]`;
  if (reservation.homeVisit !== null && labels.homeVisitMark) title = `${labels.homeVisitMark} ${title}`;

  const sections: string[][] = [[
    `${labels.client}: ${reservation.clientName}`, `${labels.phone}: ${reservation.clientPhone}`, `${labels.email}: ${reservation.clientEmail}`,
    ...(reservation.message ? [`${labels.notes}: ${reservation.message}`] : []),
  ]];
  if (rest.length > 0) {
    const itemMinutes = reservation.items.reduce((sum, item) => sum + item.minutes, 0);
    const gap = Math.max(0, Math.round((reservation.minutes - itemMinutes) / rest.length));
    const list = [`${labels.items}:`];
    reservation.items.forEach((item, index) => {
      list.push(`${index + 1}. ${item.itemName} (${fill(labels.minutes, { minutes: item.minutes })})`);
      if (index < rest.length && gap > 0) list.push(`   ${fill(labels.gap, { minutes: gap })}`);
    });
    list.push(`${labels.totalDuration}: ${fill(labels.minutes, { minutes: reservation.minutes })}`);
    sections.push(list);
  }
  const visit = reservation.homeVisit;
  if (visit !== null) {
    const { address } = visit;
    const end = new Date(reservation.startsAt.getTime() + reservation.minutes * 60_000);
    sections.push([
      labels.homeVisit,
      `${labels.address}: ${[address.street, address.city, address.postalCode].join(", ")}`,
      ...(address.notes ? [`${labels.instructions}: ${address.notes}`] : []),
      `${labels.calloutFee}: ${amount(reservation.calloutFee)}`,
      ...(visit.travelMinutes > 0 ? [fill(labels.travel, { minutes: visit.travelMinutes })] : []),
      `${labels.treatmentTime}: ${tools.hours.wallTime(reservation.startsAt, reservation.timeZone)}-${tools.hours.wallTime(end, reservation.timeZone)}`,
    ]);
  }
  // The member's and the gift card's codes stay out: an event is copied into calendars and feeds, and a code pays.
  sections.push([
    ...(reservation.memberCode !== null ? [reservation.memberName ? `${labels.memberCode}: ${reservation.memberName}` : labels.memberCode] : []),
    ...(reservation.giftCardCode !== null ? [`${labels.giftCard}: ${amount(reservation.giftCardValue)}`] : []),
    ...(reservation.deposit > 0 ? [`${labels.deposit}: ${amount(reservation.deposit)}`] : []),
    `${labels.balance}: ${amount(reservation.balance)}`,
  ]);
  return { summary: `${title} - ${reservation.clientName}`, description: sections.map((lines) => lines.join("\n")).join("\n\n") };
}
