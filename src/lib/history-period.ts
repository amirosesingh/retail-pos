import { shiftCalendarDay } from "./time-zone";

export type CalendarRange = { from: string; to: string };

export function validDay(day: string) {
  return (
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    day >= "0001-01-01" &&
    Number.isFinite(Date.parse(day)) &&
    shiftCalendarDay(day, 0) === day
  );
}

export function monthRange(month: string): CalendarRange | null {
  const from = month + "-01";
  if (!validDay(from)) return null;
  const to = new Date(from + "T00:00:00Z");
  to.setUTCMonth(to.getUTCMonth() + 1, 0);
  return { from, to: to.toISOString().slice(0, 10) };
}

export function recentDays(today: string, days: number) {
  return { from: shiftCalendarDay(today, 1 - days), to: today };
}

export function periodText({ from, to }: CalendarRange) {
  const label = (day: string) =>
    new Date(day + "T00:00:00Z").toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    });
  return from === to ? label(from) : label(from) + " – " + label(to);
}
