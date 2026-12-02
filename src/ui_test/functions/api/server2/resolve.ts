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

async function searchAniwavesId(titles: string[]): Promise<string | null> {
  const validTitles = [...new Set(titles.filter((t) => Boolean(t && t.trim())))];
  if (validTitles.length === 0) return null;

  let bestId: string | null = null;
  let bestScore = 0;

  for (const rawTitle of validTitles.slice(0, 3)) {
    const clean = rawTitle.replace(/[:!?]/g, " ").replace(/\s+/g, " ").trim();
    if (!clean) continue;

    try {
      const res = await fetch(
        `https://aniwaves.tv/ajax/anime/search?keyword=${encodeURIComponent(clean)}`,
        {
          headers: {
            "User-Agent": USER_AGENT,
            "X-Requested-With": "XMLHttpRequest",
            Referer: "https://aniwaves.tv/",
          },
        },
      );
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
        }
      }

      if (bestScore >= 90 && bestId) break;
    } catch {
      // ignore network/parse errors on individual queries
    }
  }

  return bestId;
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

    const aniwavesId = await searchAniwavesId(titles);
    if (!aniwavesId) {
      return fail("Stream not found on aniwaves.tv", 404);
    }

    const serverListRes = await fetch(
      `https://aniwaves.tv/ajax/server/list?servers=${encodeURIComponent(aniwavesId)}&eps=${encodeURIComponent(String(episodeNumber))}`,
      {
        headers: {
          "User-Agent": USER_AGENT,
          "X-Requested-With": "XMLHttpRequest",
          Referer: `https://aniwaves.tv/watch/${aniwavesId}/ep-${episodeNumber}`,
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

    const priority = ["datsav", "vidplay", "mycloud", "filemoon"];
    servers.sort((a, b) => {
      const ia = priority.indexOf(a.name.toLowerCase());
      const ib = priority.indexOf(b.name.toLowerCase());
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });

    for (const srv of servers) {
      try {
        const srcRes = await fetch(
          `https://aniwaves.tv/ajax/sources?id=${encodeURIComponent(srv.linkId)}`,
          {
            headers: {
              "User-Agent": USER_AGENT,
              "X-Requested-With": "XMLHttpRequest",
              Referer: `https://aniwaves.tv/watch/${aniwavesId}/ep-${episodeNumber}`,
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

    return fail("Stream not found on aniwaves.tv", 404);
  } catch {
    return fail("Internal server error", 500);
  }
};
