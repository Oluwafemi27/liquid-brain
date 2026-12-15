import { createFileRoute } from "@tanstack/react-router";
import { refreshExpiringN8nCredentials } from "@/lib/server/n8n-composio";
import { safeEqual } from "@/lib/server/signed-links";

/** Deprecated compatibility route. Credential refresh is disabled until an isolated ADUF-hosted n8n
 *  runtime exists; the handler returns `disabled: true` and performs no credential work. */
export const Route = createFileRoute("/api/cron/n8n-credentials")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const secret = process.env["CRON_SECRET"];
        if (!secret || !safeEqual(request.headers.get("authorization"), `Bearer ${secret}`))
          return new Response("Unauthorized", { status: 401 });
        return Response.json({ ok: true, ...(await refreshExpiringN8nCredentials()) });
      },
    },
  },
});
