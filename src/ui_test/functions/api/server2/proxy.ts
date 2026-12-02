import type { PagesFunction } from "../_lib/types";

export const onRequest: PagesFunction = async ({ request }) => {
  const url = new URL(request.url);
  const targetUrl = url.searchParams.get("u");
  if (!targetUrl || !targetUrl.startsWith("http")) {
    return new Response("Invalid proxy URL", { status: 400 });
  }

  const targetOrigin = new URL(targetUrl).origin;
  const headers = new Headers();
  headers.set(
    "User-Agent",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  );
  headers.set("Origin", targetOrigin);
  headers.set("Referer", `${targetOrigin}/`);

  const forwardHeaders = ["content-type", "accept", "x-embed-parent", "x-requested-with"];
  for (const h of forwardHeaders) {
    const val = request.headers.get(h);
    if (val) {
      headers.set(
        h,
        val
          .replace(/animedy\.villarias\.dev/gi, "aniwaves.tv")
          .replace(/[a-z0-9-]+\.animedy\.pages\.dev/gi, "aniwaves.tv"),
      );
    }
  }

  let body: string | undefined;
  if (request.method !== "GET" && request.method !== "HEAD") {
    const raw = await request.text();
    body = raw
      .replace(/animedy\.villarias\.dev/gi, "aniwaves.tv")
      .replace(/[a-z0-9-]+\.animedy\.pages\.dev/gi, "aniwaves.tv");
  }

  const res = await fetch(targetUrl, {
    method: request.method,
    headers,
    body,
  });

  const respHeaders = new Headers(res.headers);
  respHeaders.delete("content-security-policy");
  respHeaders.delete("x-frame-options");
  respHeaders.set("Access-Control-Allow-Origin", "*");

  return new Response(res.body, {
    status: res.status,
    headers: respHeaders,
  });
};
