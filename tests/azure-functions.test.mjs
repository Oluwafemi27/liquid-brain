import assert from "node:assert/strict";
import { test } from "node:test";
import { handleHttpRequest } from "../.azure-functions/azure/functions/index.mjs";

const context = {
  error(error) {
    throw error;
  },
};

async function invoke(url, method = "GET") {
  const request = new Request(url, { method });
  const result = await handleHttpRequest(request, context);
  return new Response(result.body, {
    status: result.status,
    headers: result.headers,
  });
}

test("Azure Functions adapter serves the SSR health route", async () => {
  const response = await invoke("https://example.test/api/health");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /application\/json/);
  assert.equal((await response.json()).ok, true);
});

test("Azure Functions adapter serves a static image from the Nitro public bundle", async () => {
  const response = await invoke("https://example.test/favicon-32.png");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.ok(Number(response.headers.get("content-length") ?? "0") >= 0);
  assert.ok((await response.arrayBuffer()).byteLength > 0);
});

test("Azure Functions adapter suppresses the body for HEAD requests", async () => {
  const response = await invoke("https://example.test/favicon-32.png", "HEAD");
  assert.equal(response.status, 200);
  assert.equal(response.body, null);
});
