import { app } from "@azure/functions";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import nitroModule from "../../.output/server/index.mjs";

const nitro = nitroModule.default ?? nitroModule;
const publicRoot = resolve(fileURLToPath(new URL("../../.output/public/", import.meta.url)));
const publicRootPrefix = `${publicRoot}${sep}`;

const CONTENT_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

async function servePublicAsset(request) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 404 });
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url).pathname);
  } catch {
    return new Response(null, { status: 404 });
  }

  const candidate = resolve(publicRoot, `.${pathname}`);
  if (!candidate.startsWith(publicRootPrefix)) return new Response(null, { status: 404 });

  try {
    const actualPath = await realpath(candidate);
    if (!actualPath.startsWith(publicRootPrefix) || !(await stat(actualPath)).isFile()) {
      return new Response(null, { status: 404 });
    }

    const headers = new Headers({
      "content-type":
        CONTENT_TYPES[extname(actualPath).toLowerCase()] ?? "application/octet-stream",
      "x-content-type-options": "nosniff",
      "cache-control": pathname.startsWith("/assets/")
        ? "public, max-age=31536000, immutable"
        : "public, max-age=300",
    });
    const body = request.method === "HEAD" ? null : await readFile(actualPath);
    return new Response(body, { headers });
  } catch {
    return new Response(null, { status: 404 });
  }
}

function parseCookies(setCookieHeaders) {
  return setCookieHeaders.flatMap((header) => {
    const [pair, ...attributes] = header.split(";");
    const separator = pair.indexOf("=");
    if (separator <= 0) return [];

    const cookie = {
      name: pair.slice(0, separator).trim(),
      value: pair.slice(separator + 1).trim(),
    };
    for (const attribute of attributes) {
      const equals = attribute.indexOf("=");
      const key = (equals < 0 ? attribute : attribute.slice(0, equals)).trim().toLowerCase();
      const value = equals < 0 ? "" : attribute.slice(equals + 1).trim();
      if (key === "domain" || key === "path") cookie[key] = value;
      else if (key === "expires") {
        const expires = new Date(value);
        if (!Number.isNaN(expires.getTime())) cookie.expires = expires;
      } else if (key === "max-age") {
        const maxAge = Number(value);
        if (Number.isFinite(maxAge)) cookie.maxAge = maxAge;
      } else if (key === "samesite") {
        const normalized = value.toLowerCase();
        if (normalized === "strict") cookie.sameSite = "Strict";
        else if (normalized === "lax") cookie.sameSite = "Lax";
        else if (normalized === "none") cookie.sameSite = "None";
      } else if (key === "secure") cookie.secure = true;
      else if (key === "httponly") cookie.httpOnly = true;
    }
    return [cookie];
  });
}

export async function handleHttpRequest(request, context) {
  try {
    const method = request.method.toUpperCase();
    const requestInit = { method, headers: request.headers };
    if (method !== "GET" && method !== "HEAD" && request.body) {
      requestInit.body = request.body;
      requestInit.duplex = "half";
    }

    const webRequest = new Request(request.url, requestInit);
    const response = await nitro.fetch(
      webRequest,
      { ...process.env, ASSETS: { fetch: servePublicAsset } },
      {
        waitUntil(promise) {
          void Promise.resolve(promise).catch((error) => context.error(error));
        },
      },
    );

    const headers = new Headers(response.headers);
    const cookies = parseCookies(response.headers.getSetCookie?.() ?? []);
    headers.delete("set-cookie");
    return {
      status: response.status,
      headers,
      cookies,
      body: method === "HEAD" ? null : response.body,
    };
  } catch (error) {
    context.error(error);
    return {
      status: 500,
      headers: { "content-type": "text/plain; charset=utf-8" },
      body: "Internal Server Error",
    };
  }
}

app.setup({ enableHttpStream: true });
app.http("liquidBrain", {
  methods: ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"],
  authLevel: "anonymous",
  route: "{*path}",
  handler: handleHttpRequest,
});
