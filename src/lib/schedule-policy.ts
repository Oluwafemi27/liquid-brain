import { addDays, format, parseISO } from "date-fns";
import type { Weekday } from "@/lib/aduf-types";

const WEEKDAYS: Weekday[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Returns the next calendar date for a weekday, including today. */
export function nextDateForWeekday(day: Weekday, now = new Date()): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekday = (today.getDay() + 6) % 7;
  const target = WEEKDAYS.indexOf(day);
  return format(addDays(today, (target - weekday + 7) % 7), "yyyy-MM-dd");
}

export function weekdayForDate(eventDate: string): Weekday {
  const date = parseISO(`${eventDate}T00:00:00`);
  return WEEKDAYS[(date.getDay() + 6) % 7] ?? "Mon";
}

export function isValidScheduleDate(eventDate: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) return false;
  const date = new Date(`${eventDate}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === eventDate;
}

export function isValidScheduleTimeRange(startTime: string, endTime: string): boolean {
  return (
    /^([01]\d|2[0-3]):[0-5]\d$/.test(startTime) &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(endTime) &&
    endTime > startTime
  );
}

/** Convert an owner's local date/time into an instant, including DST offset changes. */
export function localScheduleTimeToUtc(
  eventDate: string,
  eventTime: string,
  timeZone: string,
): Date {
  const [year, month, day] = eventDate.split("-").map(Number);
  const [hour, minute] = eventTime.split(":").map(Number);
  const target = Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1, hour ?? 0, minute ?? 0);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(target));
  const values = Object.fromEntries(parts.map((part) => [part.type, Number(part.value)]));
  const represented = Date.UTC(
    values["year"] ?? 0,
    (values["month"] ?? 1) - 1,
    values["day"] ?? 1,
    values["hour"] ?? 0,
    values["minute"] ?? 0,
  );
  return new Date(target - (represented - target));
}

/** Selects one progressively closer reminder stage for an upcoming event. */
export function reminderStageFor(minutesUntil: number): "24h" | "6h" | "1h" | null {
  if (minutesUntil < 0 || minutesUntil >= 24 * 60) return null;
  if (minutesUntil <= 60) return "1h";
  if (minutesUntil <= 6 * 60) return "6h";
  return "24h";
}
