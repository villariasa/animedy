import type { PagesFunction } from "../_lib/types";
import { ok, fail } from "../_lib/http";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/&amp;/g, "and")
    .replace(/&/g, "and")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function scoreMatch(candidateTitles: string[], targetTitles: string[]): number {
  let best = 0;
  for (const candRaw of candidateTitles) {
    const cand = normalizeTitle(candRaw);
    if (!cand) continue;
    for (const tgtRaw of targetTitles) {
      const tgt = normalizeTitle(tgtRaw);
      if (!tgt) continue;
      if (cand === tgt) return 100;
      if (cand.includes(tgt) || tgt.includes(cand)) {
        const ratio = Math.min(cand.length, tgt.length) / Math.max(cand.length, tgt.length);
        best = Math.max(best, Math.round(60 + ratio * 35));
      } else {
        const candWords = new Set(cand.split(" "));
        const tgtWords = tgt.split(" ");
        const overlap = tgtWords.filter((w) => candWords.has(w)).length;
        const score = Math.round((overlap / Math.max(candWords.size, tgtWords.length)) * 60);
        best = Math.max(best, score);
      }
    }
  }
  return best;
}

const ANIWAVES_ORIGINS = [
  "https://aniwaves.tv",
  "https://lite.aniwaves.tv",
  "https://aniwaves.si",
];

async function searchAniwavesId(
  titles: string[],
): Promise<{ id: string | null; origin: string; debug: string }> {
  const validTitles = [...new Set(titles.filter((t) => Boolean(t && t.trim())))];
  if (validTitles.length === 0) return { id: null, origin: ANIWAVES_ORIGINS[0]!, debug: "no-titles" };

  let bestId: string | null = null;
  let bestOrigin = ANIWAVES_ORIGINS[0]!;
  let bestScore = 0;
  const statuses: string[] = [];

  for (const baseOrigin of ANIWAVES_ORIGINS) {
    for (const rawTitle of validTitles.slice(0, 2)) {
      const clean = rawTitle.replace(/[:!?]/g, " ").replace(/\s+/g, " ").trim();
      if (!clean) continue;

      try {
        const res = await fetch(
          `${baseOrigin}/ajax/anime/search?keyword=${encodeURIComponent(clean)}`,
          {
            headers: {
              "User-Agent": USER_AGENT,
              "X-Requested-With": "XMLHttpRequest",
              Referer: `${baseOrigin}/`,
            },
          },
        );
        statuses.push(`${new URL(baseOrigin).host}:${res.status}`);
        if (!res.ok) continue;

        const data = (await res.json()) as { status?: number; result?: { html?: string } };
        const html = data.result?.html;
        if (!html) continue;

        const itemRegex =
          /<a[^>]*class=["'][^"']*\bitem\b[^"']*["'][^>]*href=["']\/watch\/[^"']*-(\d+)["'][^>]*>([\s\S]*?)<\/a>/gi;
        let match: RegExpExecArray | null;
        while ((match = itemRegex.exec(html)) !== null) {
          const id = match[1];
          const inner = match[2] ?? "";
          if (!id) continue;

          const nameMatch = inner.match(
            /<div[^>]*class=["'][^"']*d-title[^"']*["'][^>]*data-jp=["']([^"']*)["'][^>]*>([^<]*)<\/div>/i,
          );
          const candidates = [nameMatch?.[1] ?? "", nameMatch?.[2] ?? ""].filter(Boolean);
          const score = scoreMatch(candidates, validTitles);

          if (score > bestScore) {
            bestScore = score;
            bestId = id;
            bestOrigin = baseOrigin;
          }
        }

        if (bestScore >= 90 && bestId) break;
      } catch {
        // ignore network/parse errors on individual queries
      }
    }
    if (bestId) break;
  }

  return { id: bestId, origin: bestOrigin, debug: statuses.join(",") || "no-match" };
}

export const onRequestPost: PagesFunction = async ({ request }) => {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      anime_id?: unknown;
      episode_number?: unknown;
      titles?: unknown;
    };

    const episodeNumber = Number(body.episode_number);
    const titles = Array.isArray(body.titles)
      ? body.titles.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      : [];

    if (!Number.isFinite(episodeNumber) || episodeNumber < 1 || titles.length === 0) {
      return fail("Invalid request body", 422);
    }

    const searchRes = await searchAniwavesId(titles);
    const aniwavesId = searchRes.id;
    const baseOrigin = searchRes.origin;
    if (!aniwavesId) {
      return fail(`Stream not found on aniwaves.tv (${searchRes.debug})`, 404);
    }

    const serverListRes = await fetch(
      `${baseOrigin}/ajax/server/list?servers=${encodeURIComponent(aniwavesId)}&eps=${encodeURIComponent(String(episodeNumber))}`,
      {
        headers: {
          "User-Agent": USER_AGENT,
          "X-Requested-With": "XMLHttpRequest",
          Referer: `${baseOrigin}/watch/${aniwavesId}/ep-${episodeNumber}`,
        },
      },
    );
    if (!serverListRes.ok) {
      return fail("Stream not found on aniwaves.tv", 404);
    }

    const serverListJson = (await serverListRes.json()) as { status?: number; result?: string };
    const serverHtml = serverListJson.result;
    if (!serverHtml) {
      return fail("Stream not found on aniwaves.tv", 404);
    }

    const servers: Array<{ name: string; linkId: string }> = [];
    const liRegex = /<li[^>]*data-link-id=["']([^"']+)["'][^>]*>([^<]*)<\/li>/gi;
    let liMatch: RegExpExecArray | null;
    while ((liMatch = liRegex.exec(serverHtml)) !== null) {
      const linkId = liMatch[1]?.trim();
      const name = (liMatch[2] ?? "").trim();
      if (linkId) servers.push({ name, linkId });
    }

    if (servers.length === 0) {
      return fail("No servers available on aniwaves.tv", 404);
    }

    const priority = ["byfms", "dghg", "filemoon", "datsav", "vidplay", "mycloud"];
    servers.sort((a, b) => {
      const ia = priority.indexOf(a.name.toLowerCase());
      const ib = priority.indexOf(b.name.toLowerCase());
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });

    let fallbackVhscdn: { embedUrl: string; serverName: string } | null = null;

    for (const srv of servers) {
      try {
        const srcRes = await fetch(
          `${baseOrigin}/ajax/sources?id=${encodeURIComponent(srv.linkId)}`,
          {
            headers: {
              "User-Agent": USER_AGENT,
              "X-Requested-With": "XMLHttpRequest",
              Referer: `${baseOrigin}/watch/${aniwavesId}/ep-${episodeNumber}`,
            },
          },
        );
        if (!srcRes.ok) continue;

        const srcJson = (await srcRes.json()) as {
          status?: number;
          result?: { url?: string };
        };
        const embedUrl = srcJson.result?.url;
        if (embedUrl && embedUrl.startsWith("http")) {
          // vhscdn.to often returns 502 from Cloudflare Workers; prefer non-vhscdn hosts
          if (embedUrl.includes("vhscdn.to")) {
            if (!fallbackVhscdn) {
              fallbackVhscdn = { embedUrl, serverName: srv.name };
            }
            continue;
          }
          return ok(
            {
              embed_url: `/api/server2/player?u=${encodeURIComponent(embedUrl)}`,
              raw_stream: embedUrl,
              server_name: srv.name,
            },
            "aniwaves stream resolved",
          );
        }
      } catch {
        // try next server
      }
    }

    if (fallbackVhscdn) {
      return ok(
        {
          embed_url: `/api/server2/player?u=${encodeURIComponent(fallbackVhscdn.embedUrl)}`,
          raw_stream: fallbackVhscdn.embedUrl,
          server_name: fallbackVhscdn.serverName,
        },
        "aniwaves stream resolved",
      );
    }

    return fail("Stream not found on aniwaves.tv", 404);
  } catch {
    return fail("Internal server error", 500);
  }
};
