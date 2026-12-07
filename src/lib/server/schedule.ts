import "@tanstack/react-start/server-only";
import { addDays, format } from "date-fns";
import type { ScheduleCategory, ScheduleEvent, Weekday } from "@/lib/aduf-types";
import { getOwnerSettings, isQuietNow } from "./owner-settings";
import { createInsight } from "./insights";
import { sendEmailToOwner, sendTelegramToOwner } from "./notify";
import { getSupabaseAdmin } from "./supabase";
import {
  isValidScheduleDate,
  isValidScheduleTimeRange,
  localScheduleTimeToUtc,
  nextDateForWeekday,
  reminderStageFor,
  weekdayForDate,
} from "@/lib/schedule-policy";

interface ScheduleEventRow {
  id: string;
  title: string;
  day: Weekday;
  event_date: string | null;
  start_time: string;
  end_time: string;
  category: ScheduleCategory;
  notes: string;
  done: boolean;
}

const SELECT_COLUMNS = "id, title, day, event_date, start_time, end_time, category, notes, done";

function fromRow(row: ScheduleEventRow): ScheduleEvent {
  return {
    id: row.id,
    title: row.title,
    day: row.day,
    eventDate: row.event_date ?? nextDateForWeekday(row.day),
    startTime: row.start_time,
    endTime: row.end_time,
    category: row.category,
    notes: row.notes,
    done: row.done,
  };
}

/** Every event belonging to this user. Returns [] if no backend is
 *  configured — the app runs fine without persistence, the week just
 *  won't survive a reload. */
export async function listScheduleEvents(userId: string): Promise<ScheduleEvent[]> {
  const db = getSupabaseAdmin();
  if (!db) return [];

  const { data, error } = await db
    .from("schedule_events")
    .select(SELECT_COLUMNS)
    .eq("user_id", userId)
    .order("created_at", { ascending: true });
  if (error) {
    console.error("[schedule] failed to list schedule events", error);
    return [];
  }
  return (data ?? []).map(fromRow);
}

export async function createScheduleEvent(
  userId: string,
  input: {
    title: string;
    day: Weekday;
    eventDate?: string;
    startTime: string;
    endTime: string;
    category: ScheduleCategory;
    notes: string;
  },
): Promise<ScheduleEvent | null> {
  const db = getSupabaseAdmin();
  if (!db) return null;
  if (
    (input.eventDate !== undefined && !isValidScheduleDate(input.eventDate)) ||
    !isValidScheduleTimeRange(input.startTime, input.endTime)
  ) {
    return null;
  }

  const { data, error } = await db
    .from("schedule_events")
    .insert({
      user_id: userId,
      title: input.title,
      day: input.eventDate ? weekdayForDate(input.eventDate) : input.day,
      event_date: input.eventDate ?? nextDateForWeekday(input.day),
      start_time: input.startTime,
      end_time: input.endTime,
      category: input.category,
      notes: input.notes,
    })
    .select(SELECT_COLUMNS)
    .single();
  if (error || !data) {
    console.error("[schedule] failed to create schedule event", error);
    return null;
  }
  return fromRow(data);
}

export async function toggleScheduleEventDone(
  userId: string,
  id: string,
): Promise<ScheduleEvent | null> {
  const db = getSupabaseAdmin();
  if (!db) return null;

  const { data: existing, error: readError } = await db
    .from("schedule_events")
    .select("done")
    .eq("user_id", userId)
    .eq("id", id)
    .single();
  if (readError || !existing) {
    console.error("[schedule] failed to read event before toggle", readError);
    return null;
  }

  const { data, error } = await db
    .from("schedule_events")
    .update({ done: !existing["done"], updated_at: new Date().toISOString() })
    .eq("user_id", userId)
    .eq("id", id)
    .select(SELECT_COLUMNS)
    .single();
  if (error || !data) {
    console.error("[schedule] failed to toggle event done", error);
    return null;
  }
  return fromRow(data);
}

export async function updateScheduleEvent(
  userId: string,
  id: string,
  patch: { title?: string; day?: Weekday; startTime?: string; endTime?: string; notes?: string },
): Promise<ScheduleEvent | null> {
  const db = getSupabaseAdmin();
  if (!db) return null;
  const { data: existing, error: existingError } = await db
    .from("schedule_events")
    .select("start_time, end_time")
    .eq("user_id", userId)
    .eq("id", id)
    .maybeSingle();
  if (existingError || !existing) return null;
  const startTime = patch.startTime ?? String(existing["start_time"]);
  const endTime = patch.endTime ?? String(existing["end_time"]);
  if (!isValidScheduleTimeRange(startTime, endTime)) return null;
  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (patch.title !== undefined) updates["title"] = patch.title;
  if (patch.day !== undefined) updates["day"] = patch.day;
  if (patch.startTime !== undefined) updates["start_time"] = patch.startTime;
  if (patch.endTime !== undefined) updates["end_time"] = patch.endTime;
  if (patch.notes !== undefined) updates["notes"] = patch.notes;
  if (patch.day !== undefined) updates["event_date"] = nextDateForWeekday(patch.day);
  const { data, error } = await db
    .from("schedule_events")
    .update(updates)
    .eq("user_id", userId)
    .eq("id", id)
    .select(SELECT_COLUMNS)
    .single();
  if (error || !data) {
    console.error("[schedule] failed to update schedule event", error);
    return null;
  }
  return fromRow(data);
}

export async function deleteScheduleEvent(userId: string, id: string): Promise<boolean> {
  const db = getSupabaseAdmin();
  if (!db) return false;

  const { error } = await db.from("schedule_events").delete().eq("user_id", userId).eq("id", id);
  if (error) {
    console.error("[schedule] failed to delete schedule event", error);
    return false;
  }
  return true;
}

export interface DueScheduleReminder {
  eventId: string;
  title: string;
  eventDate: string;
  startTime: string;
  stage: string;
}

/** Reminders are delivered to the owner's configured channel and deduplicated per event/stage. */
export async function sendDueScheduleReminders(
  userId: string,
  now = new Date(),
  options: { conversationEnd?: boolean } = {},
): Promise<DueScheduleReminder[]> {
  const db = getSupabaseAdmin();
  if (!db) return [];
  const settings = await getOwnerSettings(userId);
  const canSendNotification = settings.alertsEnabled && !isQuietNow(settings, now);
  if (!canSendNotification && !options.conversationEnd) return [];

  const { data, error } = await db
    .from("schedule_events")
    .select("id, title, event_date, start_time, end_time")
    .eq("user_id", userId)
    .eq("done", false)
    .gte("event_date", format(addDays(now, -1), "yyyy-MM-dd"))
    .lte("event_date", format(addDays(now, 2), "yyyy-MM-dd"))
    .limit(10_000)
    .order("event_date", { ascending: true });
  if (error) {
    console.error("[schedule] failed to load upcoming reminders", error.message);
    return [];
  }

  const sent: DueScheduleReminder[] = [];
  for (const row of data ?? []) {
    const eventDate = String(row["event_date"]);
    const startTime = String(row["start_time"]);
    const startAt = localScheduleTimeToUtc(eventDate, startTime, settings.timezone);
    const minutesUntil = (startAt.getTime() - now.getTime()) / 60_000;
    const stage = reminderStageFor(minutesUntil);
    if (!stage) continue;
    const reminder = {
      eventId: String(row["id"]),
      title: String(row["title"]),
      eventDate,
      startTime,
      stage,
    };
    if (options.conversationEnd) sent.push(reminder);
    if (!canSendNotification) continue;

    let { data: claim, error: claimError } = await db
      .from("schedule_reminder_deliveries")
      .insert({ event_id: row["id"], user_id: userId, stage })
      .select("id")
      .maybeSingle();
    if (claimError || !claim) {
      const { data: previous } = await db
        .from("schedule_reminder_deliveries")
        .select("id, sent_at, created_at")
        .eq("event_id", row["id"])
        .eq("stage", stage)
        .maybeSingle();
      const staleClaim =
        previous &&
        !previous["sent_at"] &&
        now.getTime() - new Date(String(previous["created_at"])).getTime() > 15 * 60_000;
      if (!staleClaim) continue;
      await db.from("schedule_reminder_deliveries").delete().eq("id", previous["id"]);
      const retry = await db
        .from("schedule_reminder_deliveries")
        .insert({ event_id: row["id"], user_id: userId, stage })
        .select("id")
        .maybeSingle();
      claim = retry.data;
      claimError = retry.error;
      if (claimError || !claim) continue;
    }

    const title = reminder.title;
    const message = `ADUF reminder: “${title}” is scheduled for ${eventDate} at ${startTime}.`;
    const insight = await createInsight(userId, {
      title: `Upcoming: ${title}`,
      body: message,
      severity: "info",
      source: "Schedule",
    });
    const delivery =
      settings.digestChannel === "telegram"
        ? await sendTelegramToOwner(userId, message)
        : await sendEmailToOwner(userId, `ADUF reminder: ${title}`, message);
    if (!delivery.ok && !insight) {
      await db.from("schedule_reminder_deliveries").delete().eq("id", claim["id"]);
      continue;
    }
    await db
      .from("schedule_reminder_deliveries")
      .update({ sent_at: now.toISOString() })
      .eq("id", claim["id"]);

    if (!options.conversationEnd) sent.push(reminder);
  }
  return sent;
}

/** Remove expired appointments only after their local end time has passed. */
export async function deleteExpiredScheduleEvents(now = new Date()): Promise<number> {
  const db = getSupabaseAdmin();
  if (!db) return 0;
  const { data, error } = await db
    .from("schedule_events")
    .select("id, user_id, event_date, end_time")
    .lte("event_date", format(now, "yyyy-MM-dd"))
    .limit(1000);
  if (error) {
    console.error("[schedule] failed to find expired events", error.message);
    return 0;
  }

  let deleted = 0;
  for (const row of data ?? []) {
    const userId = row["user_id"] == null ? null : String(row["user_id"]);
    if (!row["event_date"]) continue;
    const settings = userId ? await getOwnerSettings(userId) : null;
    const endAt = localScheduleTimeToUtc(
      String(row["event_date"]),
      String(row["end_time"]),
      settings?.timezone ?? "UTC",
    );
    if (endAt > now) continue;
    let deleteQuery = db.from("schedule_events").delete().eq("id", row["id"]);
    deleteQuery = userId ? deleteQuery.eq("user_id", userId) : deleteQuery.is("user_id", null);
    const { error: deleteError } = await deleteQuery;
    if (!deleteError) deleted++;
  }
  return deleted;
}

export async function sendDueScheduleRemindersForAllUsers(): Promise<number> {
  const db = getSupabaseAdmin();
  if (!db) return 0;
  const now = new Date();
  const { data, error } = await db
    .from("schedule_events")
    .select("user_id")
    .eq("done", false)
    .gte("event_date", format(addDays(now, -1), "yyyy-MM-dd"))
    .lte("event_date", format(addDays(now, 2), "yyyy-MM-dd"))
    .limit(10_000);
  if (error) {
    console.error("[schedule] failed to list owners for reminders", error.message);
    return 0;
  }
  const owners = [...new Set((data ?? []).map((row) => String(row["user_id"])).filter(Boolean))];
  let sent = 0;
  for (const userId of owners) sent += (await sendDueScheduleReminders(userId, now)).length;
  return sent;
}
