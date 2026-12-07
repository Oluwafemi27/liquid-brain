import { createFileRoute } from "@tanstack/react-router";
import {
  deleteExpiredScheduleEvents,
  sendDueScheduleRemindersForAllUsers,
} from "@/lib/server/schedule";
import { getSupabaseAdmin } from "@/lib/server/supabase";
import { safeEqual } from "@/lib/server/signed-links";

export const Route = createFileRoute("/api/cron/schedule")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const secret = process.env["CRON_SECRET"];
        if (!secret || !safeEqual(request.headers.get("authorization"), `Bearer ${secret}`)) {
          return new Response("Unauthorized", { status: 401 });
        }
        if (!getSupabaseAdmin())
          return Response.json({ ok: false, error: "no backend" }, { status: 503 });

        const [reminders, expired] = await Promise.all([
          sendDueScheduleRemindersForAllUsers(),
          deleteExpiredScheduleEvents(),
        ]);
        return Response.json({ ok: true, reminders, expired });
      },
    },
  },
});
