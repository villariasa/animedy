import type { PagesFunction } from "../../_lib/types";

export const onRequestGet: PagesFunction = async ({ request, params }) => {
  const rawPath = Array.isArray(params.path) ? params.path.join("/") : (params.path ?? "");
  const cleanPath = rawPath.replace(/^assets\//, "");
  if (!cleanPath) {
    return new Response("Not found", { status: 404 });
  }

  const url = new URL(request.url);
  const targetUrl = `https://mfw09.org/assets/${cleanPath}${url.search}`;

  const res = await fetch(targetUrl, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      Referer: "https://mfw09.org/",
    },
  });

  const headers = new Headers(res.headers);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.delete("content-security-policy");

  return new Response(res.body, {
    status: res.status,
    headers,
  });
};
