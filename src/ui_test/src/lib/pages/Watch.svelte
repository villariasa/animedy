<script lang="ts">
  import { ApiError } from "$lib/api/client";
  import {
    buildEpisodes,
    getAnimeDetails,
    getEpisodeMedia,
    getFranchise,
  } from "$lib/api/anilist";
  import type { AnimeDetails, EpisodeListItem, FranchiseEntry } from "$lib/api/types";
  import { getSkipSegments } from "$lib/api/aniskip";
  import { getCached, putCached } from "$lib/db/local";
  import {
    progressKey,
    saveLocalProgress,
    getLocalProgressFor,
    getLocalProgressForAnime,
  } from "$lib/db/local";
  import { displayTitle, formatAirDate, stripHtml } from "$lib/format";
  import { router } from "$lib/router.svelte";
  import { settings } from "$lib/stores/settings.svelte";
  import Player from "$lib/components/player/Player.svelte";
  import { resolveServer3Stream, Server3Error } from "$lib/api/server3";
  import { presence } from "$lib/sync/presence.svelte";
  import { hasToken, apiPutProgress } from "$lib/api/account";

  // episodeId in the route is the episode NUMBER — streams come from embed
  // providers keyed by (anilist id, episode number). No backend, no accounts.
  let { animeId, episodeId }: { animeId: number; episodeId: number } = $props();

  let anime = $state<AnimeDetails | null>(null);
  let episodes = $state<EpisodeListItem[]>([]);
  let loading = $state(true);
  let streamLoading = $state(false);
  let error = $state<string | null>(null);

  // Layout & View Mode States
  let drawerViewMode = $state<"list" | "grid">("list");
  let isTheaterMode = $state(false);
  let isCinemaMode = $state(false);
  let isSynopsisExpanded = $state(false);
  let mobileOptionsOpen = $state(false);
  let watchedEpisodeNumbers = $state<Set<number>>(new Set());
  let franchise = $state<FranchiseEntry[]>([]);
  let resumeToast = $state<string | null>(null);
  let resumeToastTimer: ReturnType<typeof setTimeout> | undefined;
  let upNextDismissed = $state(false);
  let upNextRemaining = $state<number | null>(null);
  let seasonEndVisible = $state(false);

  const bingeMode = $derived(
    settings.current.auto_skip_intro &&
      settings.current.auto_skip_outro &&
      settings.current.auto_next &&
      settings.current.auto_fullscreen
  );

  const nextFranchiseEntry = $derived.by(() => {
    if (franchise.length < 2) return null;
    const idx = franchise.findIndex((entry) => entry.anime_id === animeId);
    if (idx === -1 || idx + 1 >= franchise.length) return null;
    return franchise[idx + 1];
  });

  const DRAWER_CHUNK_SIZE = 50;

  // Presence heartbeat: report what this device is watching (admin dashboard).
  $effect(() => {
    presence.setWatching({
      anime_id: animeId,
      episode_number: episodeId,
      title: anime ? displayTitle(anime.title_english, anime.title_romaji) : null,
      cover_image: anime?.cover_image ?? null
    });
    return () => presence.setWatching(null);
  });
  let drawerChunkIndex = $state(0);
  let drawerQuery = $state("");

  const drawerChunks = $derived.by(() => {
    const total = episodes.length;
    if (total <= 30) return [];
    const list: Array<{ start: number; end: number; label: string }> = [];
    for (let i = 0; i < total; i += DRAWER_CHUNK_SIZE) {
      const start = i + 1;
      const end = Math.min(i + DRAWER_CHUNK_SIZE, total);
      list.push({ start, end, label: `${start}-${end}` });
    }
    return list;
  });

  $effect(() => {
    const epNum = episodeId;
    if (epNum > 0 && drawerChunks.length > 0) {
      const matchingIdx = drawerChunks.findIndex(
        (c) => epNum >= c.start && epNum <= c.end,
      );
      if (matchingIdx >= 0) {
        drawerChunkIndex = matchingIdx;
      }
    }
  });

  const displayedDrawerEpisodes = $derived.by(() => {
    const q = drawerQuery.trim();
    if (q) {
      return episodes.filter(
        (ep) =>
          String(ep.episode_number).includes(q) ||
          ep.title?.toLowerCase().includes(q.toLowerCase()),
      );
    }
    if (drawerChunks.length > 0) {
      const chunk = drawerChunks[drawerChunkIndex] ?? drawerChunks[0];
      if (chunk) {
        return episodes.slice(chunk.start - 1, chunk.end);
      }
    }
    return episodes;
  });

  type StreamServer =
    | "embed_animekai"
    | "embed_animix"
    | "native_resolver"
    | "embed_vidsrc_cc";

  const SERVER_STORAGE_KEY = "animedy_preferred_server";

  function getStoredServer(): StreamServer {
    try {
      const saved = localStorage.getItem(SERVER_STORAGE_KEY);
      if (
        saved === "embed_animekai" ||
        saved === "embed_animix" ||
        saved === "native_resolver" ||
        saved === "embed_vidsrc_cc"
      ) {
        return saved;
      }
    } catch {
      // ignore
    }
    return "embed_animekai";
  }

  const SERVER_NAMES: Record<StreamServer, string> = {
    embed_animekai: "Server 1",
    embed_animix: "Server 2",
    native_resolver: "Server 3",
    embed_vidsrc_cc: "Server 4",
  };

  function setServer(server: StreamServer, remember = true): void {
    selectedServer = server;
    serverReady = false;
    slowCountdown = null;
    if (remember) {
      fallbackNotice = null;
      try {
        localStorage.setItem(SERVER_STORAGE_KEY, server);
      } catch {
        // ignore
      }
    }
    if (settings.current.auto_fullscreen && !document.fullscreenElement) {
      void frameBox?.requestFullscreen().catch(() => undefined);
    }
  }

  let selectedServer = $state<StreamServer>(getStoredServer());
  let triedServers = $state<Set<StreamServer>>(new Set());
  let serverReady = $state(false);
  let slowCountdown = $state<number | null>(null);
  let fallbackNotice = $state<string | null>(null);
  let shortcutsOpen = $state(false);

  const server3Cache = new Map<string, { url: string; subtitles: { lang: string; url: string }[] }>();
  let prefetchedEpKey = "";

  function getAvailableServers(): StreamServer[] {
    const list: StreamServer[] = ["native_resolver"];
    if (malId !== null) list.push("embed_animekai");
    list.push("embed_animix");
    list.push("embed_vidsrc_cc");
    return list;
  }

  function fallbackToNextServer(reason: string): boolean {
    const nextTried = new Set(triedServers);
    nextTried.add(selectedServer);
    triedServers = nextTried;

    const candidates = getAvailableServers().filter((s) => !nextTried.has(s));
    const next = candidates[0];
    if (!next) {
      slowCountdown = null;
      return false;
    }

    const prevName = SERVER_NAMES[selectedServer];
    const nextName = SERVER_NAMES[next];
    fallbackNotice = `Switched from ${prevName} to ${nextName} (${reason}).`;
    setServer(next, false);
    return true;
  }

  function prefetchNextEpisodeStream(): void {
    if (!nextEpisode) return;
    const key = `${animeId}:${nextEpisode.episode_number}`;
    if (prefetchedEpKey === key || server3Cache.has(key)) return;
    prefetchedEpKey = key;
    void resolveServer3Stream(animeId, nextEpisode.episode_number)
      .then((res) => {
        server3Cache.set(key, { url: res.streamUrl, subtitles: res.subtitles });
      })
      .catch(() => {
        // Silent best-effort prefetch
      });
  }

  $effect(() => {
    // Reset fallback tracking whenever anime or episode changes
    void animeId;
    void episodeId;
    triedServers = new Set();
    serverReady = false;
    slowCountdown = null;
    fallbackNotice = null;
  });

  $effect(() => {
    const server = selectedServer;
    const ready = serverReady;
    const isResolving =
      (server === "native_resolver" && server3Loading) ||
      (server === "embed_animix" && server2Loading) ||
      (server === "embed_vidsrc_cc" && server4Loading);

    if (ready) {
      slowCountdown = null;
      return;
    }

    let remaining = isResolving ? 10 : 9;
    let interval: ReturnType<typeof setInterval> | undefined;
    const showTimer = setTimeout(() => {
      if (serverReady) return;
      slowCountdown = remaining;
      interval = setInterval(() => {
        if (serverReady) {
          clearInterval(interval);
          slowCountdown = null;
          return;
        }
        remaining -= 1;
        if (remaining <= 0) {
          clearInterval(interval);
          slowCountdown = null;
          void fallbackToNextServer("took too long to respond");
        } else {
          slowCountdown = remaining;
        }
      }, 1000);
    }, 3500);

    return () => {
      clearTimeout(showTimer);
      clearInterval(interval);
    };
  });
  let frameBox = $state<HTMLDivElement | null>(null);
  let isFullscreen = $state(false);
  let watchSeekFlash = $state<{ side: "left" | "right"; amount: number } | null>(null);
  let watchSeekFlashTimer: ReturnType<typeof setTimeout> | undefined;

  function showWatchSeekFlash(side: "left" | "right", amount: number): void {
    watchSeekFlash = { side, amount };
    clearTimeout(watchSeekFlashTimer);
    watchSeekFlashTimer = setTimeout(() => {
      watchSeekFlash = null;
    }, 700);
  }

  function seekWatchBy(delta: number): void {
    if (!usesAnichiBridge) return;
    const isFwd = delta > 0;
    const target = Math.max(0, realPos + delta);
    sendToPlayer({ cmd: "SEEK", value: realDur > 0 ? Math.min(target, realDur) : target });
    realPos = target;
    showWatchSeekFlash(isFwd ? "right" : "left", Math.abs(delta));
  }

  // Server 2: AniWaves.tv resolver + multi-layer ad-blocker proxy (sandbox bypassed)
  let animixUrl = $state<string | null>(null);
  let server2Loading = $state(false);
  let cropW = $state(0);

  async function loadServer2Stream(aId: number, epNum: number): Promise<void> {
    if (!anime) return;
    animixUrl = null;
    server2Loading = true;
    try {
      const titles = [
        anime.title_english,
        anime.title_romaji,
        ...(anime.synonyms ?? []),
      ].filter((t): t is string => Boolean(t && t.trim()));

      const res = await fetch("/api/server2/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          anime_id: aId,
          episode_number: epNum,
          titles,
        }),
      });

      if (res.ok) {
        const body = (await res.json()) as { data?: { embed_url?: string } };
        if (body.data?.embed_url && animeId === aId && episodeId === epNum) {
          animixUrl = body.data.embed_url;
        }
      }
    } catch {
      // fallback handled in finally
    } finally {
      if (animeId === aId && episodeId === epNum) {
        server2Loading = false;
        if (!animixUrl && selectedServer === "embed_animix") {
          fallbackToNextServer("not available on Server 2");
        }
      }
    }
  }

  const animeTitle = $derived(
    anime ? displayTitle(anime.title_english, anime.title_romaji) : "",
  );
  const currentEpisode = $derived(
    episodes.find((e) => e.episode_number === episodeId),
  );
  const prevEpisode = $derived(
    episodes.find((e) => e.episode_number === episodeId - 1),
  );
  const nextEpisode = $derived(
    episodes.find((e) => e.episode_number === episodeId + 1),
  );
  const episodeLabel = $derived(
    currentEpisode
      ? `Episode ${currentEpisode.episode_number}${currentEpisode.title ? ` · ${currentEpisode.title}` : ""}`
      : `Episode ${episodeId}`,
  );
  // Server 1 is the SAME player animekai.com.ro embeds (gogoanime.me.uk wraps
  // megaplay with the right referer; keyed by MAL id + episode + sub, autostarts).
  // Verified 2026-10-28 to serve a frameable player (no X-Frame-Options).
  // Others key by AniList id. vidsrc.pm/.icu, autoembed, multiembed removed (dead).
  // Server 4: 9anime.si stream resolver + multi-layer ad-blocker proxy
  let server4Url = $state<string | null>(null);
  let server4Loading = $state(false);

  // Server 1 and Server 4 (when it resolves to the same megaplay stream)
  // share the anichi.to.html bridge, which lets us drive PLAY/SEEK/etc. from
  // the parent page via postMessage — used for arrow-key seeking below.
  let usesAnichiBridge = $derived(
    selectedServer === "embed_animekai" ||
      (selectedServer === "embed_vidsrc_cc" && Boolean(server4Url?.includes("anichi.to.html"))),
  );

  async function loadServer4Stream(aId: number, epNum: number): Promise<void> {
    if (!anime) return;
    server4Url = null;
    server4Loading = true;
    try {
      const titles = [
        anime.title_english,
        anime.title_romaji,
        ...(anime.synonyms ?? []),
      ].filter((t): t is string => Boolean(t && t.trim()));

      const res = await fetch("/api/server4/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          anime_id: aId,
          episode_number: epNum,
          titles,
        }),
      });

      if (res.ok) {
        const body = (await res.json()) as { data?: { embed_url?: string } };
        if (body.data?.embed_url && animeId === aId && episodeId === epNum) {
          server4Url = body.data.embed_url;
        }
      }
    } catch {
      // fallback to default
    } finally {
      if (animeId === aId && episodeId === epNum) {
        server4Loading = false;
        if (!server4Url && selectedServer === "embed_vidsrc_cc") {
          fallbackToNextServer("not available on Server 4");
        }
      }
    }
  }

  const malId = $derived(anime?.mal_id ?? null);
  const serverEmbedUrls = $derived<Record<StreamServer, string>>({
    // Server 1 goes through our own wrapper page whose URL contains
    // "anichi.to" — the upstream player's ad loader whitelists referrers
    // containing that string (decrypted from its own config) and injects
    // NO ad script for them. Ad-free without sandbox, so no detector fires.
    embed_animekai: `/anichi.to.html?mal=${malId ?? 0}&ep=${episodeId}&cat=sub`,
    embed_animix: animixUrl ?? "",
    native_resolver: "",
    embed_vidsrc_cc: server4Url ?? "",
  });

  $effect(() => {
    const aId = animeId;
    const epNum = episodeId;
    if (selectedServer === "embed_animix" && anime) {
      void loadServer2Stream(aId, epNum);
    }
    if (selectedServer === "embed_vidsrc_cc" && anime) {
      void loadServer4Stream(aId, epNum);
    }
  });

  // Server 3: real stream resolver (@consumet/extensions via our own
  // backend) instead of a third-party iframe embed — resolves straight to
  // an actual .m3u8/mp4 source played natively by the Player component.
  let server3Stream = $state<{ url: string; subtitles: { lang: string; url: string }[] } | null>(null);
  let server3Loading = $state(false);
  let server3Error = $state<string | null>(null);

  async function loadServer3Stream(aId: number, epNum: number): Promise<void> {
    const cacheKey = `${aId}:${epNum}`;
    const cached = server3Cache.get(cacheKey);
    if (cached) {
      server3Error = null;
      server3Loading = false;
      server3Stream = cached;
      serverReady = true;
      return;
    }

    server3Loading = true;
    server3Error = null;
    server3Stream = null;
    try {
      const result = await resolveServer3Stream(aId, epNum);
      const resolved = { url: result.streamUrl, subtitles: result.subtitles };
      server3Cache.set(cacheKey, resolved);
      if (animeId === aId && episodeId === epNum) {
        server3Stream = resolved;
        serverReady = true;
      }
    } catch (err) {
      if (animeId === aId && episodeId === epNum) {
        const msg =
          err instanceof Server3Error
            ? err.message
            : "Failed to load this stream. Please try another server.";
        if (!fallbackToNextServer("stream unavailable")) {
          server3Error = msg;
        }
      }
    } finally {
      if (animeId === aId && episodeId === epNum) {
        server3Loading = false;
      }
    }
  }

  $effect(() => {
    const aId = animeId;
    const epNum = episodeId;
    if (selectedServer === "native_resolver") {
      void loadServer3Stream(aId, epNum);
    }
  });

  // Mobile: rotate to landscape while the frame is fullscreen. Must run from
  // the fullscreenchange handler (lock requires fullscreen to be active) so it
  // covers every entry path — button, F key, auto-fullscreen, first gesture.
  // Android only: iOS Safari has no screen.orientation.lock API.
  function syncOrientationToFullscreen(): void {
    const orientation = screen.orientation as ScreenOrientation & {
      lock?: (o: string) => Promise<void>;
      unlock?: () => void;
    };
    if (!/Mobi|Android/i.test(navigator.userAgent)) return;
    if (document.fullscreenElement) {
      if (typeof orientation?.lock === "function") {
        void orientation.lock("landscape").catch(() => undefined);
      }
    } else {
      try {
        orientation?.unlock?.();
      } catch {
        // some browsers throw if nothing was locked
      }
    }
  }

  function isFrameFullscreen(): boolean {
    const fs = document.fullscreenElement;
    return Boolean(frameBox && fs && (fs === frameBox || frameBox.contains(fs)));
  }

  // Fullscreen event listener to sync state across episodes
  $effect(() => {
    const handleFsChange = () => {
      isFullscreen = isFrameFullscreen();
      syncOrientationToFullscreen();
    };
    const handleKeydown = (e: KeyboardEvent) => {
      const activeTag = document.activeElement?.tagName;
      if (activeTag === "INPUT" || activeTag === "TEXTAREA") return;
      if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        fullscreenFrame();
      } else if (e.key === "ArrowRight" || e.key === "ArrowLeft" || e.key === "l" || e.key === "L" || e.key === "j" || e.key === "J") {
        // Seeking only works for servers speaking the anichi.to.html bridge —
        // other iframes run a third-party player we have no protocol to
        // control, so their own in-frame controls must handle arrow keys
        // (which requires the iframe to keep keyboard focus; see below).
        if (usesAnichiBridge) {
          e.preventDefault();
          const isFwd = e.key === "ArrowRight" || e.key === "l" || e.key === "L";
          seekWatchBy(isFwd ? 10 : -10);
        }
      } else if (e.key === "k" || e.key === "K" || e.key === " ") {
        // Space only reaches this listener when focus is on our own
        // document (not inside the iframe) — if the user has clicked into
        // the embedded player, keydown events there never bubble out here
        // (cross-origin), so there's no double-toggle risk.
        if (usesAnichiBridge) {
          e.preventDefault();
          sendToPlayer({ cmd: "PLAY_TOGGLE" });
        }
      }
    };
    // If auto_fullscreen is on, trigger once on the first tap/click inside the
    // player stage itself (not anywhere on the page — a global listener here
    // would re-enter fullscreen on every unrelated click, trapping the user).
    const handleFirstGesture = () => {
      if (settings.current.auto_fullscreen && !isFrameFullscreen()) {
        void frameBox?.requestFullscreen().catch(() => undefined);
      }
    };
    document.addEventListener("fullscreenchange", handleFsChange);
    window.addEventListener("keydown", handleKeydown);
    frameBox?.addEventListener("pointerdown", handleFirstGesture, { once: true, passive: true });
    return () => {
      document.removeEventListener("fullscreenchange", handleFsChange);
      window.removeEventListener("keydown", handleKeydown);
      frameBox?.removeEventListener("pointerdown", handleFirstGesture);
    };
  });

  // Automatically keep focus on the video stage box so 'F' and shortcuts work instantly
  $effect(() => {
    void episodeId;
    void selectedServer;
    const t = setTimeout(() => {
      frameBox?.focus();
    }, 150);
    return () => clearTimeout(t);
  });

  // Re-claim focus whenever iframe takes it, so 'F' key and keyboard shortcuts always fire
  $effect(() => {
    const handleBlur = () => {
      if (usesAnichiBridge && document.activeElement === playerFrame) {
        setTimeout(() => {
          frameBox?.focus();
        }, 80);
      }
    };
    window.addEventListener("blur", handleBlur);
    return () => window.removeEventListener("blur", handleBlur);
  });

  // User-gesture fullscreen for the frame itself
  function fullscreenFrame(): void {
    if (isFrameFullscreen()) {
      void document.exitFullscreen().catch(() => undefined);
    } else {
      void frameBox?.requestFullscreen().catch(() => undefined);
    }
  }

  // Quick-access toggles mirrored from Settings — persisted immediately
  // (no separate save step) since this bar has no form/submit of its own.
  function toggleAutoSkip(): void {
    const next = !(
      settings.current.auto_skip_intro && settings.current.auto_skip_outro
    );
    void settings.save({ auto_skip_intro: next, auto_skip_outro: next });
    sendSkipData();
  }

  function toggleAutoplay(): void {
    void settings.save({ autoplay: !settings.current.autoplay });
  }

  function toggleAutoFullscreen(): void {
    const next = !settings.current.auto_fullscreen;
    void settings.save({ auto_fullscreen: next });
    if (next && !isFrameFullscreen()) {
      void frameBox?.requestFullscreen().catch(() => undefined);
    }
  }

  function toggleBingeMode(): void {
    const next = !bingeMode;
    void settings.save({
      auto_skip_intro: next,
      auto_skip_outro: next,
      auto_next: next,
      auto_fullscreen: next,
    });
    sendSkipData();
    if (next && !isFrameFullscreen()) {
      void frameBox?.requestFullscreen().catch(() => undefined);
    }
  }

  function formatResumeTime(seconds: number): string {
    const total = Math.max(0, Math.floor(seconds));
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const pad = (n: number) => String(n).padStart(2, "0");
    return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
  }

  function showResumeToast(seconds: number): void {
    clearTimeout(resumeToastTimer);
    resumeToast = `Resumed at ${formatResumeTime(seconds)}`;
    resumeToastTimer = setTimeout(() => {
      resumeToast = null;
    }, 3400);
  }

  function updateEndOfEpisodeCards(time: number, dur: number): void {
    if (dur <= 90 || upNextDismissed) return;
    const remaining = Math.max(0, Math.ceil(dur - time));
    if (nextEpisode && settings.current.auto_next && remaining <= 15 && remaining > 0) {
      upNextRemaining = remaining;
      seasonEndVisible = false;
    } else if (!nextEpisode && remaining <= 18) {
      upNextRemaining = null;
      seasonEndVisible = true;
    }
  }

  // Best-effort: entering fullscreen without a click is blocked by most
  // browsers unless this still runs inside the "ended" event's transient
  // activation window — harmless no-op (caught) when it's blocked.
  function maybeAutoFullscreen(): void {
    if (settings.current.auto_fullscreen && !document.fullscreenElement) {
      void frameBox?.requestFullscreen().catch(() => undefined);
    }
  }

  // ---- Server 1 player bridge (megaplay handle-bridge postMessage API) ----
  // The wrapper (anichi.to.html) relays messages both ways. We use:
  //   SKP_DATA  → sets intro/outro windows + auto-skip inside THEIR player
  //   GET_TIME  → polls real position/duration (progress + ended detection)
  //   SEEK      → resume where the user left off
  // Auto-next swaps the iframe src in place, so OUR fullscreen container
  // stays fullscreen across episodes.
  let playerFrame = $state<HTMLIFrameElement | null>(null);
  let skipIntroState = $state<[number, number] | null>(null);
  let skipOutroState = $state<[number, number] | null>(null);
  let resumePos = 0;
  let endedFired = false;
  let pollCount = 0;
  let realPos = 0;
  let realDur = 0;

  // Our OWN per-anime skip data (IndexedDB) — takes priority over AniSkip,
  // for shows AniSkip hasn't covered yet. Marked once, applies to all episodes.
  type SkipPair = [number, number];
  let customIntro = $state<SkipPair | null>(null);
  let customOutro = $state<SkipPair | null>(null);
  let markingIntro = $state<number | null>(null);
  let markingOutro = $state<number | null>(null);
  let skipSetupOpen = $state(false);

  const effectiveIntro = $derived(customIntro ?? skipIntroState);
  const effectiveOutro = $derived(customOutro ?? skipOutroState);

  // Skip windows in the shape Player.svelte's native auto-skip effect expects.
  const nativeSkipSegments = $derived.by(() => {
    const segs: { skip_type: "intro" | "outro"; start_seconds: number; end_seconds: number; source: "aniskip" | "manual" }[] = [];
    if (effectiveIntro) {
      segs.push({
        skip_type: "intro",
        start_seconds: effectiveIntro[0],
        end_seconds: effectiveIntro[1],
        source: customIntro ? "manual" : "aniskip",
      });
    }
    if (effectiveOutro) {
      segs.push({
        skip_type: "outro",
        start_seconds: effectiveOutro[0],
        end_seconds: effectiveOutro[1],
        source: customOutro ? "manual" : "aniskip",
      });
    }
    return segs;
  });

  function sendToPlayer(obj: Record<string, unknown>): void {
    playerFrame?.contentWindow?.postMessage(JSON.stringify(obj), "*");
  }

  function sendSkipData(): void {
    sendToPlayer({
      cmd: "SKP_DATA",
      value: {
        intro: effectiveIntro ?? undefined,
        outro: effectiveOutro ?? undefined,
      },
      auto:
        settings.current.auto_skip_intro || settings.current.auto_skip_outro,
    });
  }

  async function saveCustomSkip(): Promise<void> {
    await putCached(`customskip:${animeId}`, {
      intro: customIntro,
      outro: customOutro,
    }).catch(() => undefined);
    sendSkipData();
  }

  function markIntro(): void {
    if (markingIntro === null) {
      markingIntro = Math.floor(realPos);
    } else {
      const end = Math.floor(realPos);
      if (end > markingIntro) {
        customIntro = [markingIntro, end];
        void saveCustomSkip();
      }
      markingIntro = null;
    }
  }

  function markOutro(): void {
    if (markingOutro === null) {
      markingOutro = Math.floor(realPos);
    } else {
      const end = Math.floor(realPos);
      if (end > markingOutro) {
        customOutro = [markingOutro, end];
        void saveCustomSkip();
      }
      markingOutro = null;
    }
  }

  function clearCustomSkip(): void {
    customIntro = null;
    customOutro = null;
    markingIntro = null;
    markingOutro = null;
    void saveCustomSkip();
  }

  // Cross-device sync: push progress to the account at most every 15s while
  // playing, plus immediately on completion (last-write-wins server-side).
  let lastRemoteProgressPush = 0;

  async function saveRealProgress(
    pos: number,
    dur: number,
    completed: boolean,
  ): Promise<void> {
    presence.updatePosition(pos);
    const lastWatchedAt = new Date().toISOString();
    await saveLocalProgress({
      episode_id: progressKey(animeId, episodeId),
      anime_id: animeId,
      position_seconds: Math.floor(pos),
      duration_seconds: Math.floor(dur),
      completed,
      last_watched_at: lastWatchedAt,
      title_english: anime?.title_english ?? null,
      title_romaji: anime?.title_romaji ?? null,
      episode_number: episodeId,
      episode_title: currentEpisode?.title ?? `Episode ${episodeId}`,
      cover_image: anime?.cover_image ?? null,
    }).catch(() => undefined);

    if (hasToken() && (completed || Date.now() - lastRemoteProgressPush > 15_000)) {
      lastRemoteProgressPush = Date.now();
      void apiPutProgress({
        anime_id: animeId,
        episode_number: episodeId,
        position_seconds: Math.floor(pos),
        duration_seconds: Math.floor(dur),
        completed,
        episode_title: currentEpisode?.title ?? `Episode ${episodeId}`,
        last_watched_at: lastWatchedAt,
        title_english: anime?.title_english ?? null,
        title_romaji: anime?.title_romaji ?? null,
        cover_image: anime?.cover_image ?? null,
      }).catch(() => undefined);
    }
  }

  async function onEpisodeEnded(pos: number, dur: number): Promise<void> {
    await saveRealProgress(pos, dur, true);
    watchedEpisodeNumbers = new Set(watchedEpisodeNumbers).add(episodeId);
    if (settings.current.auto_next && nextEpisode) {
      // Same container, new src → fullscreen (ours) survives the switch.
      goToEpisode(nextEpisode.episode_number);
      maybeAutoFullscreen();
    } else if (!nextEpisode) {
      seasonEndVisible = true;
    }
  }

  $effect(() => {
    void episodeId;
    void selectedServer;
    void server4Url;
    // Server 4 routes through the SAME anichi.to.html bridge as Server 1
    // whenever 9anime.si resolves to a megaplay.buzz stream — it relays the
    // identical PLAYER_READY/GET_TIME/SEEK/SKP_DATA postMessage protocol, so
    // autoplay/auto-skip/auto-next/resume all work there too. The other
    // server4 path (/api/server4/player, raw third-party player HTML with no
    // bridge) gets none of this — there's no protocol to speak to it.
    endedFired = false;
    pollCount = 0;
    realPos = 0;
    realDur = 0;
    if (!usesAnichiBridge) {
      return;
    }
    const onMsg = (ev: MessageEvent) => {
      let d: unknown = ev.data;
      if (typeof d === "string") {
        try {
          d = JSON.parse(d);
        } catch {
          return;
        }
      }
      if (!d || typeof d !== "object") {
        return;
      }
      const msg = d as {
        event?: string;
        time?: number;
        duration?: number;
        megaCommand?: string;
        megaFullscreenState?: boolean;
      };

      if (msg.event === "PLAYER_READY") {
        sendSkipData();
        if (resumePos > 30) {
          const seekTarget = resumePos;
          sendToPlayer({ cmd: "SEEK", value: seekTarget });
          showResumeToast(seekTarget);
          resumePos = 0;
        }
        if (settings.current.autoplay) {
          sendToPlayer({ cmd: "PLAY" });
        }
      } else if (msg.event === "CURRENT_TIME") {
        const time = Number(msg.time) || 0;
        const dur = Number(msg.duration) || (realDur > 0 ? realDur : 0);

        if (dur > 0) {
          updateEndOfEpisodeCards(time, dur);
          // 1. Detect player looping or resetting to 0:00 after reaching the end
          const isVideoLoopedOrReset =
            !endedFired &&
            realPos > 60 &&
            dur > 60 &&
            realPos >= dur * 0.75 &&
            time < 10;

          if (isVideoLoopedOrReset) {
            endedFired = true;
            void onEpisodeEnded(dur, dur);
            return;
          }

          if (time > 0) {
            realPos = time;
            realDur = dur;
            pollCount += 1;
            if (pollCount % 5 === 0) {
              void saveRealProgress(time, dur, false);
              sendSkipData();
            }

            // 2. Outro skip detection
            const outroStart = effectiveOutro ? effectiveOutro[0] : null;
            const outroEnd = effectiveOutro ? effectiveOutro[1] : null;

            if (settings.current.auto_skip_outro && outroStart !== null && outroEnd !== null) {
              // Does this outro segment run until (or within 12s of) the end of the video?
              const outroGoesToEnd = outroEnd >= (dur - 12) || (dur - outroEnd) <= 12;

              if (outroGoesToEnd) {
                // If the outro leads directly to the end of the episode (no post-credits clip),
                // as soon as playback enters the outro, auto-skip means the episode is finished!
                if (!endedFired && time >= (outroStart - 1)) {
                  endedFired = true;
                  sendToPlayer({ cmd: "PLAY_TOGGLE" }); // pause frame to prevent loop restart
                  void onEpisodeEnded(dur, dur);
                  return;
                }
              }
            }

            // 3. Normal stream end detection (end of video or end of post-credits scene)
            const isAtStreamEnd = dur > 60 && time >= (dur - 3);

            if (!endedFired && isAtStreamEnd) {
              endedFired = true;
              void onEpisodeEnded(time, dur);
            }
          }
        }
      }
    };
    window.addEventListener("message", onMsg);
    const poll = setInterval(() => {
      sendToPlayer({ cmd: "GET_TIME" });
      if (pollCount === 0) {
        sendSkipData();
      }
    }, 1000);
    return () => {
      window.removeEventListener("message", onMsg);
      clearInterval(poll);
      if (realDur > 0 && realPos > 0 && !endedFired) {
        void saveRealProgress(realPos, realDur, false);
      }
    };
  });



  $effect(() => {
    const aId = animeId;
    let epNum = episodeId;
    // Old links/history rows sometimes carry the IndexedDB storage key
    // (animeId*10000+ep) instead of the episode number — auto-correct them.
    if (epNum > 10000 && Math.floor(epNum / 10000) === aId) {
      router.go(`/watch/${aId}/${epNum % 10000}`);
    } else if (
      Number.isFinite(aId) &&
      aId > 0 &&
      Number.isFinite(epNum) &&
      epNum > 0
    ) {
      loadEpisode(aId, epNum);
    }
  });

  async function refreshWatched(aId: number): Promise<void> {
    const rows = await getLocalProgressForAnime(aId).catch(() => []);
    watchedEpisodeNumbers = new Set(
      rows
        .filter((r) => r.completed && r.episode_number)
        .map((r) => r.episode_number as number),
    );
  }

  async function loadEpisode(aId: number, epNum: number): Promise<void> {
    const isSameAnime = anime !== null && anime.id === aId;
    upNextDismissed = false;
    upNextRemaining = null;
    seasonEndVisible = false;

    if (!isSameAnime) {
      loading = true;
      error = null;
      franchise = [];
    } else {
      streamLoading = true;
    }

    try {
      await settings.load();

      if (!isSameAnime) {
        anime = await getAnimeDetails(aId);
        void getFranchise(aId).then((f) => {
          franchise = f;
        }).catch(() => {
          franchise = [];
        });
        episodes = buildEpisodes(anime);
        if (episodes.length > 0 && epNum > episodes.length) {
          router.go(`/watch/${aId}/${episodes.length}`);
          return;
        }
        void getEpisodeMedia(
          aId,
          anime.mal_id,
          anime.title_english || anime.title_romaji,
          anime.start_date,
          anime.season_year,
          anime.episode_count,
        ).then((media) => {
          episodes = episodes.map((ep) => {
            const info = media.get(ep.episode_number);
            return {
              ...ep,
              thumbnail: info?.thumbnail ?? ep.thumbnail,
              title: info?.title ?? ep.title ?? `Episode ${ep.episode_number}`,
              air_date: info?.air_date ?? ep.air_date,
            };
          });
        });
      } else {
        if (episodes.length > 0 && epNum > episodes.length) {
          router.go(`/watch/${aId}/${episodes.length}`);
          return;
        }
      }

      void loadServer2Stream(aId, epNum);
      void loadServer4Stream(aId, epNum);
      if (selectedServer === "native_resolver") {
        void loadServer3Stream(aId, epNum);
      }

      const preferred = getStoredServer();
      if (preferred === "embed_animekai") {
        selectedServer = anime?.mal_id !== null ? "embed_animekai" : "embed_animix";
      } else {
        selectedServer = preferred;
      }

      // Intro/outro windows from AniSkip for the player bridge.
      skipIntroState = null;
      skipOutroState = null;
      if (anime?.mal_id !== null && anime?.mal_id !== undefined) {
        const segs = await getSkipSegments(
          anime.mal_id,
          epNum,
          anime.episode_duration ? anime.episode_duration * 60 : 0,
        ).catch(() => []);
        for (const seg of segs) {
          if (seg.skip_type === "intro")
            skipIntroState = [seg.start_seconds, seg.end_seconds];
          if (seg.skip_type === "outro")
            skipOutroState = [seg.start_seconds, seg.end_seconds];
        }
      }
      const custom = await getCached<{
        intro: SkipPair | null;
        outro: SkipPair | null;
      }>(`customskip:${aId}`).catch(() => undefined);
      customIntro = custom?.intro ?? null;
      customOutro = custom?.outro ?? null;
      const existing = await getLocalProgressFor(aId, epNum).catch(
        () => undefined,
      );
      resumePos =
        existing && !existing.completed ? existing.position_seconds : 0;
      await registerInHistory(aId, epNum);
      await refreshWatched(aId);
    } catch (err) {
      if (!isSameAnime) {
        error = err instanceof ApiError ? err.message : "Failed to load episode.";
      }
    } finally {
      loading = false;
      streamLoading = false;
    }
  }

  // Record the watch in IndexedDB so History / Continue Watching work
  async function registerInHistory(aId: number, epNum: number): Promise<void> {
    const existing = await getLocalProgressFor(aId, epNum).catch(
      () => undefined,
    );
    const durationSeconds = anime?.episode_duration
      ? anime.episode_duration * 60
      : 1440;
    await saveLocalProgress({
      episode_id: progressKey(aId, epNum),
      anime_id: aId,
      position_seconds: existing?.position_seconds ?? 0,
      duration_seconds: existing?.duration_seconds ?? durationSeconds,
      completed: existing?.completed ?? false,
      last_watched_at: new Date().toISOString(),
      title_english: anime?.title_english ?? null,
      title_romaji: anime?.title_romaji ?? null,
      episode_number: epNum,
      episode_title: currentEpisode?.title ?? `Episode ${epNum}`,
      cover_image: anime?.cover_image ?? null,
    }).catch(() => undefined);
  }

  async function saveWatchedComplete(): Promise<void> {
    const durationSeconds = anime?.episode_duration
      ? anime.episode_duration * 60
      : 1440;
    await saveLocalProgress({
      episode_id: progressKey(animeId, episodeId),
      anime_id: animeId,
      position_seconds: durationSeconds,
      duration_seconds: durationSeconds,
      completed: true,
      last_watched_at: new Date().toISOString(),
      title_english: anime?.title_english ?? null,
      title_romaji: anime?.title_romaji ?? null,
      episode_number: episodeId,
      episode_title: currentEpisode?.title ?? `Episode ${episodeId}`,
      cover_image: anime?.cover_image ?? null,
    }).catch(() => undefined);
    watchedEpisodeNumbers = new Set(watchedEpisodeNumbers).add(episodeId);
  }

  // Manual "Mark Watched" button — always advances regardless of auto-next.
  async function markWatched(): Promise<void> {
    await saveWatchedComplete();
    if (nextEpisode) {
      goToEpisode(nextEpisode.episode_number);
    }
  }

  // Native <Player> (Server 3) "ended" event — only advances when the user
  // has Auto Next enabled, mirroring the Server 1 bridge's onEpisodeEnded.
  async function onNativePlayerEnded(): Promise<void> {
    await saveWatchedComplete();
    if (settings.current.auto_next && nextEpisode) {
      goToEpisode(nextEpisode.episode_number);
      maybeAutoFullscreen();
    } else if (!nextEpisode) {
      seasonEndVisible = true;
    }
  }

  function goToEpisode(epNum: number): void {
    router.go(`/watch/${animeId}/${epNum}`);
    if (settings.current.auto_fullscreen && !isFrameFullscreen()) {
      void frameBox?.requestFullscreen().catch(() => undefined);
    }
  }

  // Smooth scroll current episode into view in the sidebar list
  $effect(() => {
    const epNum = episodeId;
    if (!epNum) return;
    const timer = setTimeout(() => {
      const el = document.getElementById(`watch-ep-btn-${epNum}`);
      if (el) {
        el.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    }, 150);
    return () => clearTimeout(timer);
  });

  function handleKeydown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }
    if (e.key === "Escape") {
      if (shortcutsOpen) {
        shortcutsOpen = false;
        return;
      }
      if (isCinemaMode) {
        isCinemaMode = false;
        return;
      }
    }
    if (e.key === "?" || (e.key === "/" && e.shiftKey)) {
      e.preventDefault();
      shortcutsOpen = !shortcutsOpen;
    } else if ((e.key === "t" || e.key === "T") && !e.ctrlKey && !e.metaKey && !e.altKey) {
      isTheaterMode = !isTheaterMode;
    } else if ((e.key === "c" || e.key === "C") && !e.ctrlKey && !e.metaKey && !e.altKey) {
      isCinemaMode = !isCinemaMode;
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

{#if shortcutsOpen}
  <div
    class="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
    role="dialog"
    aria-modal="true"
    aria-label="Keyboard shortcuts"
  >
    <div class="w-full max-w-sm rounded-2xl border border-border bg-card p-5 shadow-2xl">
      <div class="flex items-center justify-between pb-3 border-b border-border/60">
        <h3 class="text-sm font-bold text-foreground">Desktop Watch Shortcuts</h3>
        <button
          type="button"
          class="rounded-lg px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          onclick={() => (shortcutsOpen = false)}
        >
          Esc
        </button>
      </div>
      <dl class="mt-3 space-y-2 text-xs">
        <div class="flex justify-between"><dt class="text-muted-foreground">Play / Pause</dt><dd class="font-mono font-semibold text-foreground">Space / K</dd></div>
        <div class="flex justify-between"><dt class="text-muted-foreground">Seek ±5s / ±10s</dt><dd class="font-mono font-semibold text-foreground">← → / J L</dd></div>
        <div class="flex justify-between"><dt class="text-muted-foreground">Fullscreen</dt><dd class="font-mono font-semibold text-foreground">F</dd></div>
        <div class="flex justify-between"><dt class="text-muted-foreground">Theater / Expand</dt><dd class="font-mono font-semibold text-foreground">T</dd></div>
        <div class="flex justify-between"><dt class="text-muted-foreground">Lights Off (Cinema)</dt><dd class="font-mono font-semibold text-foreground">C</dd></div>
        <div class="flex justify-between"><dt class="text-muted-foreground">Toggle Shortcuts</dt><dd class="font-mono font-semibold text-foreground">?</dd></div>
      </dl>
    </div>
  </div>
{/if}

{#if isCinemaMode}
  <!-- Cinema Mode / Lights Off Overlay -->
  <button
    type="button"
    class="fixed inset-0 z-40 bg-black/92 backdrop-blur-sm transition-opacity duration-300 cursor-pointer w-full h-full border-0 p-0 text-left"
    onclick={() => (isCinemaMode = false)}
    aria-label="Turn lights back on (Escape)"
  >
    <div
      class="absolute top-4 right-6 flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3.5 py-1.5 text-xs font-semibold text-white/90 backdrop-blur transition-all hover:bg-white/20"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 20 20"
        fill="currentColor"
        class="h-4 w-4 text-amber-300"
      >
        <path
          d="M10 2a.75.75 0 0 1 .75.75v1.5a.75.75 0 0 1-1.5 0v-1.5A.75.75 0 0 1 10 2ZM10 15a.75.75 0 0 1 .75.75v1.5a.75.75 0 0 1-1.5 0v-1.5A.75.75 0 0 1 10 15ZM10 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM15.657 5.404a.75.75 0 1 0-1.06-1.06l-1.061 1.06a.75.75 0 0 0 1.06 1.06l1.06-1.06ZM6.464 14.596a.75.75 0 1 0-1.06-1.06l-1.06 1.06a.75.75 0 0 0 1.06 1.06l1.06-1.06ZM18 10a.75.75 0 0 1-.75.75h-1.5a.75.75 0 0 1 0-1.5h1.5A.75.75 0 0 1 18 10ZM5 10a.75.75 0 0 1-.75.75h-1.5a.75.75 0 0 1 0-1.5h1.5A.75.75 0 0 1 5 10ZM14.596 14.596a.75.75 0 0 0 1.06-1.06l-1.06-1.06a.75.75 0 0 0-1.06 1.06l1.06 1.06ZM5.404 5.404a.75.75 0 0 0 1.06-1.06l-1.06-1.06a.75.75 0 0 0-1.06 1.06l1.06 1.06Z"
        />
      </svg>
      <span>Turn on lights (Esc)</span>
    </div>
  </button>
{/if}

{#if loading && !anime}
  <div class="flex flex-col items-center justify-center py-28">
    <div
      class="h-10 w-10 animate-spin rounded-full border-3 border-primary border-t-transparent shadow-lg"
    ></div>
    <p class="mt-4 text-sm font-medium text-muted-foreground animate-pulse">
      Loading anime stream & episodes…
    </p>
  </div>
{:else if error && !anime}
  <div class="mx-auto max-w-md py-20 text-center">
    <div
      class="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-destructive/15 text-destructive mb-3"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 20 20"
        fill="currentColor"
        class="h-6 w-6"
      >
        <path
          fill-rule="evenodd"
          d="M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-8-5a.75.75 0 0 1 .75.75v4.5a.75.75 0 0 1-1.5 0v-4.5A.75.75 0 0 1 10 5Zm0 10a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z"
          clip-rule="evenodd"
        />
      </svg>
    </div>
    <p class="text-base font-bold text-foreground">{error}</p>
    <button
      type="button"
      class="mt-5 rounded-xl bg-primary px-5 py-2.5 text-xs font-bold text-primary-foreground shadow-lg transition-transform active:scale-95"
      onclick={() => router.go(`/anime/${animeId}`)}
    >
      Return to Anime Page
    </button>
  </div>
{:else if anime}
  <div
    class="mx-auto w-full max-w-[1720px] px-0 sm:px-6 lg:px-8 pt-0 pb-4 sm:py-5 flex flex-col gap-3 sm:gap-6"
  >
    <!-- Top Metadata Header Banner (Desktop/Tablet; on mobile, player comes first) -->
    <header
      class="hidden md:block relative overflow-hidden rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5 shadow-lg backdrop-blur-xl"
    >
      <!-- Ambient subtle background glow -->
      <div
        class="pointer-events-none absolute -right-20 -top-20 h-56 w-56 rounded-full bg-primary/15 blur-3xl"
      ></div>

      <div
        class="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-3"
      >
        <!-- Title & Badges -->
        <div class="min-w-0 flex-1">
          <h1
            class="text-base sm:text-xl lg:text-2xl font-black tracking-tight text-white flex items-center gap-2"
          >
            <span class="truncate">{animeTitle}</span>
            <span class="shrink-0 text-primary">·</span>
            <span
              class="shrink-0 rounded-lg border border-primary/30 bg-primary/20 px-2.5 py-0.5 text-xs sm:text-sm font-extrabold text-primary shadow-xs"
            >
              Episode {episodeId}
            </span>
          </h1>

          {#if currentEpisode?.title && currentEpisode.title !== `Episode ${episodeId}`}
            <p
              class="mt-1 truncate text-xs sm:text-sm font-medium text-slate-300"
            >
              {currentEpisode.title}
            </p>
          {/if}

          <!-- Metadata Badges Row -->
          <div class="mt-2.5 flex flex-wrap items-center gap-2 text-xs">
            <!-- Back to Anime Details -->
            <a
              href="#/anime/{animeId}"
              class="inline-flex items-center gap-1.5 rounded-lg bg-secondary/80 px-2.5 py-1 font-semibold text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              title="Return to Anime overview"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 20 20"
                fill="currentColor"
                class="h-3.5 w-3.5 text-primary"
              >
                <path
                  d="M4 3a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2H4Zm3 2h6v1H7V5Zm8 8H5a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1Z"
                />
              </svg>
              <span class="max-w-[180px] sm:max-w-[260px] truncate"
                >{animeTitle}</span
              >
            </a>

            <!-- Episode Pill -->
            <span
              class="inline-flex items-center gap-1 rounded-lg border border-primary/30 bg-primary/15 px-2.5 py-0.5 text-[11px] font-bold text-primary"
            >
              EP {episodeId}
            </span>

            <!-- Category / Audio Pill -->
            <span
              class="inline-flex items-center rounded-lg border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-black uppercase tracking-wider text-emerald-400"
            >
              SUB
            </span>

            {#if anime.format}
              <span
                class="inline-flex items-center rounded-lg bg-muted/80 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider text-muted-foreground"
              >
                {anime.format}
              </span>
            {/if}

            {#if currentEpisode?.air_date}
              <span
                class="inline-flex items-center gap-1 text-[11px] text-muted-foreground"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  class="h-3 w-3 opacity-70"
                >
                  <path
                    fill-rule="evenodd"
                    d="M5.75 2a.75.75 0 0 1 .75.75V4h7V2.75a.75.75 0 0 1 1.5 0V4h.25A2.75 2.75 0 0 1 18 6.75v8.5A2.75 2.75 0 0 1 15.25 18H4.75A2.75 2.75 0 0 1 2 15.25v-8.5A2.75 2.75 0 0 1 4.75 4H5V2.75A.75.75 0 0 1 5.75 2Zm-1 5.5c-.69 0-1.25.56-1.25 1.25v6.5c0 .69.56 1.25 1.25 1.25h10.5c.69 0 1.25-.56 1.25-1.25v-6.5c0-.69-.56-1.25-1.25-1.25H4.75Z"
                    clip-rule="evenodd"
                  />
                </svg>
                {formatAirDate(currentEpisode.air_date)}
              </span>
            {/if}

            {#if anime.episode_duration}
              <span
                class="inline-flex items-center gap-1 text-[11px] text-muted-foreground"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  class="h-3 w-3 opacity-70"
                >
                  <path
                    fill-rule="evenodd"
                    d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm.75-13a.75.75 0 0 0-1.5 0v5c0 .2.08.39.22.53l3 3a.75.75 0 0 0 1.06-1.06l-2.78-2.78V5Z"
                    clip-rule="evenodd"
                  />
                </svg>
                ~{anime.episode_duration} min
              </span>
            {/if}
          </div>
        </div>

        <!-- Quick Prev / Next Jump Buttons in Banner -->
        <div class="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={!prevEpisode}
            class="inline-flex items-center gap-1.5 rounded-xl border border-border/80 bg-card/80 px-3 py-1.5 text-xs font-semibold text-foreground transition-all hover:bg-accent disabled:opacity-40 disabled:pointer-events-none"
            onclick={() =>
              prevEpisode && goToEpisode(prevEpisode.episode_number)}
            title="Previous Episode"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              stroke-width="2.5"
              stroke="currentColor"
              class="h-3.5 w-3.5"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                d="M15.75 19.5 8.25 12l7.5-7.5"
              />
            </svg>
            <span>Prev</span>
          </button>

          <button
            type="button"
            disabled={!nextEpisode}
            class="inline-flex items-center gap-1.5 rounded-xl border border-primary/40 bg-primary/15 px-3 py-1.5 text-xs font-bold text-primary transition-all hover:bg-primary/25 disabled:opacity-40 disabled:pointer-events-none"
            onclick={() =>
              nextEpisode && goToEpisode(nextEpisode.episode_number)}
            title="Next Episode"
          >
            <span>Next</span>
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              stroke-width="2.5"
              stroke="currentColor"
              class="h-3.5 w-3.5"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                d="m8.25 4.5 7.5 7.5-7.5 7.5"
              />
            </svg>
          </button>
        </div>
      </div>
    </header>

    <!-- Main Grid: Video Player (Left) + Episode Sidebar (Right) -->
    <div
      class="grid grid-cols-1 {isTheaterMode
        ? 'lg:grid-cols-1'
        : 'lg:grid-cols-12'} gap-5 xl:gap-6 items-start"
    >
      <!-- LEFT: Video Player Stage + Under-Player Action Dock -->
      <div
        class="{isTheaterMode
          ? 'w-full'
          : 'lg:col-span-8 xl:col-span-8 2xl:col-span-9'} flex flex-col gap-3 min-w-0 {isCinemaMode
          ? 'relative z-50'
          : ''}"
      >
        <!-- Video Player Box (Properly contained, not blown up full screen before fullscreen!) -->
        <div class="relative">
          {#if anime?.cover_image}
            <!-- Subtle Ambilight glow behind the player stage -->
            <div
              class="pointer-events-none absolute -inset-3 sm:-inset-5 -z-10 rounded-3xl bg-cover bg-center blur-3xl transition-opacity duration-700 {isCinemaMode ? 'opacity-50' : 'opacity-28'}"
              style="background-image: url('{anime.cover_image}')"
              aria-hidden="true"
            ></div>
          {/if}
          <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_noninteractive_tabindex a11y_no_noninteractive_element_interactions -->
          <div
            bind:this={frameBox}
            bind:clientWidth={cropW}
            tabindex="0"
            role="region"
            aria-label="Video Player Stage"
            onmouseenter={() => frameBox?.focus()}
            onpointermove={() => {
              if (document.activeElement !== frameBox) frameBox?.focus();
            }}
            onclick={() => {
              frameBox?.focus();
            }}
            class="player-stage-box relative z-20 aspect-video w-full overflow-hidden rounded-none sm:rounded-2xl border-y sm:border border-border/80 bg-black shadow-2xl sm:ring-1 sm:ring-white/10 group focus:outline-none"
          >
            <!-- Auto-Fullscreen prompt banner if browser blocked silent auto-fullscreen -->
            {#if settings.current.auto_fullscreen && !isFullscreen}
              <button
                type="button"
                class="absolute top-3 left-3 z-30 inline-flex items-center gap-1.5 rounded-xl bg-primary/90 px-3 py-1.5 text-xs font-bold text-primary-foreground backdrop-blur-md shadow-lg transition-transform hover:scale-105 cursor-pointer animate-pulse"
                onclick={(e) => {
                  e.stopPropagation();
                  fullscreenFrame();
                }}
              >
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" class="h-3.5 w-3.5">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15" />
                </svg>
                <span>Click for Fullscreen</span>
              </button>
            {/if}

            <!-- Quick Video-Stage Fullscreen Button (Top Right, hidden on small touch screens where native player handles fullscreen) -->
            <button
              type="button"
              class="hidden sm:flex absolute top-3 right-3 z-30 h-9 w-9 items-center justify-center rounded-xl bg-black/80 text-white backdrop-blur-md border border-white/20 opacity-80 hover:opacity-100 transition-all duration-200 hover:bg-black hover:scale-105 shadow-xl cursor-pointer"
              onclick={(e) => {
                e.stopPropagation();
                frameBox?.focus();
                fullscreenFrame();
              }}
              title={isFullscreen ? "Exit Fullscreen (F)" : "Video Fullscreen (F)"}
            >
              {#if isFullscreen}
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" class="h-4 w-4">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M9 9V4.5M9 9H4.5M9 9 3.75 3.75M9 15v4.5M9 15H4.5M9 15l-5.25 5.25M15 9h4.5M15 9V4.5M15 9l5.25-5.25M15 15h4.5M15 15v4.5m0-4.5 5.25 5.25" />
                </svg>
              {:else}
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" class="h-4 w-4">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15" />
                </svg>
              {/if}
            </button>
            <!-- In-place viewing stream loader -->
            {#if streamLoading}
              <div class="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center bg-black/85 backdrop-blur-xs transition-opacity animate-in fade-in duration-200">
                <div class="h-10 w-10 animate-spin rounded-full border-3 border-primary border-t-transparent shadow-lg"></div>
                <p class="mt-3 text-sm font-semibold text-slate-200 animate-pulse">
                  Loading Episode {episodeId}…
                </p>
              </div>
            {/if}

            <!-- Fast forward / rewind keyboard/gesture seek flash (Server 1 / 4) -->
            {#if watchSeekFlash}
              <div
                class="pointer-events-none absolute inset-y-0 z-30 flex w-1/2 items-center justify-center {watchSeekFlash.side === 'left' ? 'left-0' : 'right-0'}"
              >
                <div class="flex flex-col items-center gap-1.5 rounded-full bg-black/80 px-6 py-4 text-white shadow-xl backdrop-blur-md animate-in fade-in zoom-in-90 duration-150">
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" class="h-8 w-8 text-primary animate-pulse {watchSeekFlash.side === 'left' ? 'scale-x-[-1]' : ''}" aria-hidden="true">
                    <path d="M5.055 7.06C3.805 6.347 2.25 7.25 2.25 8.69v8.122c0 1.44 1.555 2.343 2.805 1.628l7.108-4.061c1.26-.72 1.26-2.536 0-3.256L5.055 7.06zM12.805 7.06C11.555 6.347 10 7.25 10 8.69v8.122c0 1.44 1.555 2.343 2.805 1.628l7.108-4.061c1.26-.72 1.26-2.536 0-3.256L12.805 7.06z" />
                  </svg>
                  <span class="text-sm font-extrabold tracking-wide tabular-nums text-white">
                    {watchSeekFlash.side === 'right' ? `+${watchSeekFlash.amount}s` : `-${watchSeekFlash.amount}s`}
                  </span>
                </div>
              </div>
            {/if}

            <!-- No click/tap-capturing overlay here on purpose: Server 1/4 are
                 cross-origin iframes (double-nested via anichi.to.html → the
                 upstream player), so any div covering them to detect gesture
                 taps would also swallow every click/tap meant for the
                 iframe's OWN controls (play/pause, settings, quality,
                 fullscreen) — there's no way to both observe a tap AND let
                 it reach cross-origin iframe content. That used to break
                 exactly those controls on both mobile and desktop. Seeking
                 is still available via the -10s/+10s buttons below and the
                 J/L / arrow-key shortcuts (seekWatchBy), which don't need to
                 intercept clicks over the player. -->

            {#if selectedServer === "embed_animekai"}
              <!-- Server 1: Persistent iframe that NEVER unmounts during episode transitions (preserves fullscreen!) -->
              <iframe
                bind:this={playerFrame}
                src={serverEmbedUrls.embed_animekai}
                title="{animeTitle} - {episodeLabel}"
                class="h-full w-full border-0 overflow-hidden"
                scrolling="no"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                allowfullscreen
                onload={() => {
                  serverReady = true;
                  slowCountdown = null;
                }}
              ></iframe>
            {:else}
              {#key `${selectedServer}-${episodeId}`}
                {#if selectedServer === "embed_animix"}
                  {#if server2Loading}
                    <div class="flex h-full w-full flex-col items-center justify-center gap-3 bg-black">
                      <div class="h-10 w-10 animate-spin rounded-full border-3 border-primary border-t-transparent"></div>
                      <p class="text-sm font-medium text-slate-300 animate-pulse">Connecting to AniWaves (Server 2)…</p>
                      <p class="text-xs text-slate-500">Multi-layer ad blocker active</p>
                    </div>
                  {:else if !animixUrl}
                    <div class="flex h-full w-full flex-col items-center justify-center gap-2 bg-black px-6 text-center">
                      <p class="text-sm font-bold text-destructive">Could not load episode on AniWaves</p>
                      <button
                        type="button"
                        class="mt-2 rounded-lg bg-primary px-4 py-1.5 text-xs font-bold text-primary-foreground"
                        onclick={() => loadServer2Stream(animeId, episodeId)}
                      >
                        Retry
                      </button>
                    </div>
                  {:else}
                    <iframe
                      bind:this={playerFrame}
                      src={animixUrl}
                      title="{animeTitle} - {episodeLabel}"
                      class="h-full w-full border-0 overflow-hidden"
                      scrolling="no"
                      referrerpolicy="no-referrer"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                      allowfullscreen
                      onload={() => {
                        serverReady = true;
                        slowCountdown = null;
                      }}
                    ></iframe>
                  {/if}
                {:else if selectedServer === "native_resolver"}
                  {#if server3Loading}
                    <div class="flex h-full w-full flex-col items-center justify-center gap-3 bg-black">
                      <div class="h-10 w-10 animate-spin rounded-full border-3 border-primary border-t-transparent"></div>
                      <p class="text-sm font-medium text-slate-300 animate-pulse">Resolving stream on Server 3…</p>
                    </div>
                  {:else if server3Error}
                    <div class="flex h-full w-full flex-col items-center justify-center gap-2 bg-black px-6 text-center">
                      <p class="text-sm font-bold text-destructive">{server3Error}</p>
                      <button
                        type="button"
                        class="mt-2 rounded-lg bg-primary px-4 py-1.5 text-xs font-bold text-primary-foreground"
                        onclick={() => loadServer3Stream(animeId, episodeId)}
                      >
                        Retry
                      </button>
                    </div>
                  {:else if server3Stream}
                    <Player
                      streamUrl={server3Stream.url}
                      subtitles={server3Stream.subtitles.map((s) => ({ lang: s.lang, label: s.lang, url: s.url }))}
                      title={animeTitle}
                      episodeLabel={episodeLabel}
                      canPrev={Boolean(prevEpisode)}
                      canNext={Boolean(nextEpisode)}
                      skipSegments={nativeSkipSegments}
                      autoSkipIntro={settings.current.auto_skip_intro}
                      autoSkipOutro={settings.current.auto_skip_outro}
                      autoFullscreen={settings.current.auto_fullscreen}
                      autoPlay={settings.current.autoplay}
                      autoNext={settings.current.auto_next}
                      initialSpeed={settings.current.playback_speed}
                      initialVolume={settings.current.volume}
                      onspeedchange={(s) => void settings.save({ playback_speed: s })}
                      onprev={() => prevEpisode && goToEpisode(prevEpisode.episode_number)}
                      onnext={() => nextEpisode && goToEpisode(nextEpisode.episode_number)}
                      ontimeupdate={(cur, dur) => {
                        updateEndOfEpisodeCards(cur, dur);
                        if (dur > 0 && cur / dur >= 0.7) {
                          prefetchNextEpisodeStream();
                        }
                      }}
                      onerror={() => {
                        if (!fallbackToNextServer("stream playback error")) {
                          server3Error = "Stream failed to play. Please try another server.";
                        }
                      }}
                      onended={() => onNativePlayerEnded()}
                      onfullscreen={fullscreenFrame}
                    />
                  {/if}
                {:else if selectedServer === "embed_vidsrc_cc"}
                  {#if server4Loading}
                    <div class="flex h-full w-full flex-col items-center justify-center gap-3 bg-black">
                      <div class="h-10 w-10 animate-spin rounded-full border-3 border-primary border-t-transparent"></div>
                      <p class="text-sm font-medium text-slate-300 animate-pulse">Connecting to 9Anime (Server 4)…</p>
                      <p class="text-xs text-slate-500">Multi-layer ad blocker active</p>
                    </div>
                  {:else if !server4Url}
                    <div class="flex h-full w-full flex-col items-center justify-center gap-2 bg-black px-6 text-center">
                      <p class="text-sm font-bold text-destructive">Could not load episode on 9Anime</p>
                      <button
                        type="button"
                        class="mt-2 rounded-lg bg-primary px-4 py-1.5 text-xs font-bold text-primary-foreground"
                        onclick={() => loadServer4Stream(animeId, episodeId)}
                      >
                        Retry
                      </button>
                    </div>
                  {:else}
                    <iframe
                      bind:this={playerFrame}
                      src={server4Url}
                      title="{animeTitle} - {episodeLabel}"
                      class="h-full w-full border-0 overflow-hidden"
                      scrolling="no"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                      allowfullscreen
                      onload={() => {
                        serverReady = true;
                        slowCountdown = null;
                      }}
                    ></iframe>
                  {/if}
                {/if}
              {/key}
            {/if}

            {#if resumeToast}
              <div
                class="pointer-events-none absolute bottom-14 left-3 z-30 inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-black/85 px-3 py-1.5 text-xs font-semibold text-white shadow-xl backdrop-blur-md"
                role="status"
              >
                <span class="h-1.5 w-1.5 rounded-full bg-primary"></span>
                <span>{resumeToast}</span>
              </div>
            {/if}

            {#if upNextRemaining !== null && nextEpisode && !upNextDismissed}
              <div
                class="absolute bottom-14 right-3 z-30 flex flex-col gap-2 rounded-2xl border border-white/15 bg-black/90 p-3.5 text-white shadow-2xl backdrop-blur-md max-w-[260px]"
                role="dialog"
                aria-label="Up Next"
              >
                <div class="flex items-start justify-between gap-2">
                  <div class="min-w-0">
                    <p class="text-[10px] font-bold uppercase tracking-wider text-primary">
                      Up Next in {upNextRemaining}s
                    </p>
                    <p class="truncate text-xs font-bold text-white">
                      Ep {nextEpisode.episode_number}{nextEpisode.title ? ` — ${nextEpisode.title}` : ""}
                    </p>
                  </div>
                  <button
                    type="button"
                    class="rounded-md p-1 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
                    onclick={() => {
                      upNextDismissed = true;
                      upNextRemaining = null;
                    }}
                    aria-label="Dismiss Up Next"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="h-3.5 w-3.5">
                      <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
                    </svg>
                  </button>
                </div>
                <button
                  type="button"
                  class="w-full rounded-xl bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground shadow hover:bg-primary/90 active:scale-95 transition-all cursor-pointer"
                  onclick={() => goToEpisode(nextEpisode.episode_number)}
                >
                  Watch Now
                </button>
              </div>
            {:else if seasonEndVisible && !nextEpisode && !upNextDismissed}
              <div
                class="absolute bottom-14 right-3 z-30 flex flex-col gap-2 rounded-2xl border border-white/15 bg-black/90 p-3.5 text-white shadow-2xl backdrop-blur-md max-w-[280px]"
                role="dialog"
                aria-label="Season Complete"
              >
                <div class="flex items-start justify-between gap-2">
                  <div class="min-w-0">
                    <p class="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                      Season Complete
                    </p>
                    <p class="truncate text-xs font-bold text-white">
                      {nextFranchiseEntry ? `Next: ${nextFranchiseEntry.title}` : "What would you like to watch next?"}
                    </p>
                  </div>
                  <button
                    type="button"
                    class="rounded-md p-1 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
                    onclick={() => {
                      upNextDismissed = true;
                      seasonEndVisible = false;
                    }}
                    aria-label="Dismiss"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="h-3.5 w-3.5">
                      <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
                    </svg>
                  </button>
                </div>
                <div class="flex gap-1.5">
                  {#if nextFranchiseEntry}
                    <button
                      type="button"
                      class="flex-1 rounded-xl bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground shadow hover:bg-primary/90 active:scale-95 transition-all cursor-pointer"
                      onclick={() => router.go(`/watch/${nextFranchiseEntry.anime_id}/1`)}
                    >
                      Continue Sequel
                    </button>
                  {:else}
                    <button
                      type="button"
                      class="flex-1 rounded-xl bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground shadow hover:bg-primary/90 active:scale-95 transition-all cursor-pointer"
                      onclick={() => router.go("/mylist")}
                    >
                      My List
                    </button>
                  {/if}
                  <button
                    type="button"
                    class="rounded-xl border border-white/20 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:bg-white/10 transition-all cursor-pointer"
                    onclick={() => router.go(`/anime/${animeId}`)}
                  >
                    Details
                  </button>
                </div>
              </div>
            {/if}

            {#if slowCountdown !== null && !serverReady}
              <div class="absolute bottom-3 left-3 z-30 flex items-center gap-2.5 rounded-xl border border-white/15 bg-black/85 px-3 py-2 text-xs text-white shadow-xl">
                <div class="h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary border-t-transparent"></div>
                <span>{SERVER_NAMES[selectedServer]} is taking a while… switching in {slowCountdown}s</span>
                <button
                  type="button"
                  class="rounded-md bg-primary px-2 py-0.5 text-[11px] font-bold text-primary-foreground hover:bg-primary/90"
                  onclick={() => fallbackToNextServer("switched manually")}
                >
                  Switch now
                </button>
              </div>
            {/if}
          </div>
        </div>

        <!-- Mobile Now Playing + Episode Nav Bar (standard mobile streaming layout: right under player) -->
        <div class="md:hidden px-3 flex flex-col gap-2.5">
          <!-- Thumb-friendly Episode Nav + Primary Actions -->
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!prevEpisode}
                class="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-border/80 bg-card/80 px-3 py-1.5 text-xs font-semibold text-foreground transition-all active:scale-95 disabled:opacity-40 disabled:pointer-events-none"
                onclick={() => prevEpisode && goToEpisode(prevEpisode.episode_number)}
                title="Previous Episode"
              >
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor" class="h-3.5 w-3.5">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M15.75 19.5 8.25 12l7.5-7.5" />
                </svg>
                <span>Prev</span>
              </button>
              <button
                type="button"
                disabled={!nextEpisode}
                class="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-primary/40 bg-primary/15 px-3 py-1.5 text-xs font-bold text-primary transition-all active:scale-95 disabled:opacity-40 disabled:pointer-events-none"
                onclick={() => nextEpisode && goToEpisode(nextEpisode.episode_number)}
                title="Next Episode"
              >
                <span>Next</span>
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor" class="h-3.5 w-3.5">
                  <path stroke-linecap="round" stroke-linejoin="round" d="m8.25 4.5 7.5 7.5-7.5 7.5" />
                </svg>
              </button>
            </div>

            <div class="flex items-center gap-1.5">
              <button
                type="button"
                class="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-emerald-500/30 bg-emerald-500/15 px-3 py-1.5 text-xs font-bold text-emerald-400 transition-all active:scale-95"
                onclick={() => void markWatched()}
                title="Mark this episode watched and proceed to next"
              >
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="h-3.5 w-3.5">
                  <path fill-rule="evenodd" d="M16.704 4.153a.75.75 0 0 1 .143 1.052l-8 10.5a.75.75 0 0 1-1.127.075l-4.5-4.5a.75.75 0 0 1 1.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 0 1 1.05-.143Z" clip-rule="evenodd" />
                </svg>
                <span>Watched</span>
              </button>
              <a
                href={serverEmbedUrls[selectedServer]}
                target="_blank"
                rel="noopener noreferrer"
                class="inline-flex min-h-[38px] items-center justify-center rounded-xl border border-sky-500/30 bg-sky-500/15 px-2.5 py-1.5 text-xs font-bold text-sky-400 transition-all active:scale-95"
                title="Open player full-page in a new tab"
                aria-label="Download or open stream in new tab"
              >
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" class="h-4 w-4">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" />
                </svg>
              </a>
            </div>
          </div>

          <!-- Compact Title & Metadata (no redundant title/episode duplication) -->
          <div class="rounded-xl border border-border/60 bg-card/60 px-3 py-2.5">
            <div class="flex items-start justify-between gap-2">
              <a
                href="#/anime/{animeId}"
                class="min-w-0 flex-1 text-sm font-black leading-snug text-white hover:text-primary transition-colors line-clamp-2"
              >
                {animeTitle}
              </a>
              <span class="shrink-0 rounded-md border border-primary/30 bg-primary/20 px-2 py-0.5 text-[11px] font-extrabold text-primary">
                EP {episodeId}
              </span>
            </div>

            {#if currentEpisode?.title && currentEpisode.title !== `Episode ${episodeId}`}
              <p class="mt-0.5 truncate text-xs font-medium text-slate-300">
                {currentEpisode.title}
              </p>
            {/if}

            <div class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
              <span class="rounded border border-emerald-500/30 bg-emerald-500/15 px-1.5 py-0.2 text-[10px] font-black uppercase tracking-wider text-emerald-400">
                SUB
              </span>
              {#if anime.format}
                <span class="font-semibold uppercase">{anime.format}</span>
              {/if}
              {#if currentEpisode?.air_date}
                <span>· {formatAirDate(currentEpisode.air_date)}</span>
              {/if}
              {#if anime.episode_duration}
                <span>· ~{anime.episode_duration}m</span>
              {/if}
            </div>
          </div>
        </div>

        <!-- Under-Player Controls & Server Switcher Dock -->
        <div
          class="mx-3 sm:mx-0 flex flex-col gap-2.5 rounded-xl sm:rounded-2xl border border-border/70 bg-card/70 p-3 sm:p-3.5 backdrop-blur-xl shadow-md"
        >
          {#if fallbackNotice}
            <div class="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-300">
              <span>{fallbackNotice}</span>
              <button
                type="button"
                class="text-[11px] font-semibold text-amber-200 hover:underline"
                onclick={() => (fallbackNotice = null)}
              >
                Dismiss
              </button>
            </div>
          {/if}
          <!-- Top Dock Row: Video Servers and Viewing Utilities -->
          <div class="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2.5 sm:gap-3">
            <!-- Video Servers Selector -->
            <div class="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2">
              <div class="flex items-center justify-between gap-2">
                <span
                  class="inline-flex items-center gap-1.5 text-xs font-bold text-foreground"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 20 20"
                    fill="currentColor"
                    class="h-3.5 w-3.5 text-primary"
                  >
                    <path
                      d="M4.464 3.162A2 2 0 0 1 6.28 2h7.44a2 2 0 0 1 1.816 1.162l1.968 4.29A2 2 0 0 1 17.5 8.442V15a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2V8.442a2 2 0 0 1-.004-.99l1.968-4.29ZM14.75 9a.75.75 0 0 0-.75.75v.008a.75.75 0 0 0 .75.75h.008a.75.75 0 0 0 .75-.75V9.75a.75.75 0 0 0-.75-.75h-.008ZM12 9.75A.75.75 0 0 1 12.75 9h.008a.75.75 0 0 1 .75.75v.008a.75.75 0 0 1-.75.75H12.75A.75.75 0 0 1 12 9.75v-.008Z"
                    />
                  </svg>
                  <span class="sm:hidden">Servers</span>
                  <span class="hidden sm:inline">Video Servers:</span>
                </span>

                <!-- Mobile-only Player Options toggle -->
                <button
                  type="button"
                  class="sm:hidden inline-flex items-center gap-1 rounded-lg border border-border/80 bg-background/50 px-2.5 py-1 text-[11px] font-semibold text-muted-foreground hover:text-foreground"
                  onclick={() => (mobileOptionsOpen = !mobileOptionsOpen)}
                  aria-expanded={mobileOptionsOpen}
                >
                  <span>{mobileOptionsOpen ? "Hide Options ▴" : "Player Options ▾"}</span>
                </button>
              </div>

              <div class="grid grid-cols-4 sm:flex sm:flex-wrap items-center gap-1.5 sm:gap-2">
                {#if malId !== null}
                  <button
                    type="button"
                    class="min-h-[34px] sm:min-h-0 rounded-lg px-2 sm:px-2.5 py-1 text-xs font-bold transition-all {selectedServer ===
                    'embed_animekai'
                      ? 'bg-primary text-primary-foreground shadow-sm ring-1 ring-primary/40'
                      : 'border border-border/80 text-muted-foreground hover:bg-accent hover:text-foreground'}"
                    onclick={() => setServer("embed_animekai")}
                  >
                    Server 1
                  </button>
                {/if}

                <button
                  type="button"
                  class="min-h-[34px] sm:min-h-0 rounded-lg px-2 sm:px-2.5 py-1 text-xs font-bold transition-all {selectedServer ===
                  'embed_animix'
                    ? 'bg-primary text-primary-foreground shadow-sm ring-1 ring-primary/40'
                    : 'border border-border/80 text-muted-foreground hover:bg-accent hover:text-foreground'}"
                  onclick={() => setServer("embed_animix")}
                  title="AniWaves (aniwaves.tv) - Multi-Layer Ad Blocked"
                >
                  Server 2
                </button>

                <button
                  type="button"
                  class="min-h-[34px] sm:min-h-0 rounded-lg px-2 sm:px-2.5 py-1 text-xs font-bold transition-all {selectedServer ===
                  'native_resolver'
                    ? 'bg-primary text-primary-foreground shadow-sm ring-1 ring-primary/40'
                    : 'border border-border/80 text-muted-foreground hover:bg-accent hover:text-foreground'}"
                  onclick={() => setServer("native_resolver")}
                >
                  Server 3
                </button>

                <button
                  type="button"
                  class="min-h-[34px] sm:min-h-0 rounded-lg px-2 sm:px-2.5 py-1 text-xs font-bold transition-all {selectedServer ===
                  'embed_vidsrc_cc'
                    ? 'bg-primary text-primary-foreground shadow-sm ring-1 ring-primary/40'
                    : 'border border-border/80 text-muted-foreground hover:bg-accent hover:text-foreground'}"
                  onclick={() => setServer("embed_vidsrc_cc")}
                  title="9Anime (9anime.si) - Multi-Layer Ad Blocked"
                >
                  Server 4
                </button>
              </div>

              <!-- Quick-access automation toggles (always shown on sm+, collapsible on mobile) -->
              <span class="hidden sm:inline mx-1 h-5 w-px bg-border/70"></span>
              <div class="{mobileOptionsOpen ? 'grid grid-cols-2' : 'hidden'} sm:flex sm:flex-wrap items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition-all {bingeMode
                  ? 'border border-primary/50 bg-primary/20 text-primary shadow-sm'
                  : 'border border-border/80 text-muted-foreground hover:bg-accent hover:text-foreground'}"
                onclick={toggleBingeMode}
                title="1-Click Binge Mode: toggles Auto-Skip, Auto-Next, and Auto-Fullscreen together"
              >
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="h-3.5 w-3.5">
                  <path d="M11.983 1.907a.75.75 0 0 0-1.292-.657l-8.5 9.5A.75.75 0 0 0 2.75 12h6.572l-1.305 6.093a.75.75 0 0 0 1.292.657l8.5-9.5A.75.75 0 0 0 17.25 8h-6.572l1.305-6.093Z" />
                </svg>
                <span>Binge Mode</span>
              </button>

              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition-all {settings
                  .current.auto_skip_intro && settings.current.auto_skip_outro
                  ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-400'
                  : 'border border-border/80 text-muted-foreground hover:bg-accent hover:text-foreground'}"
                onclick={toggleAutoSkip}
                title="Automatically skip intro and outro"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke-width="2"
                  stroke="currentColor"
                  class="h-3.5 w-3.5"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M3 8.689c0-.864.933-1.406 1.683-.977l7.108 4.061a1.125 1.125 0 0 1 0 1.954l-7.108 4.061A1.125 1.125 0 0 1 3 16.811V8.69ZM12.75 8.689c0-.864.933-1.406 1.683-.977l7.108 4.061a1.125 1.125 0 0 1 0 1.954l-7.108 4.061a1.125 1.125 0 0 1-1.683-.977V8.69Z"
                  />
                </svg>
                <span>Auto-Skip</span>
              </button>

              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition-all {settings
                  .current.autoplay
                  ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-400'
                  : 'border border-border/80 text-muted-foreground hover:bg-accent hover:text-foreground'}"
                onclick={toggleAutoplay}
                title="Start the episode as soon as it loads"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  class="h-3.5 w-3.5"
                >
                  <path
                    fill-rule="evenodd"
                    d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM9.555 7.168A1 1 0 0 0 8 8v4a1 1 0 0 0 1.555.832l3-2a1 1 0 0 0 0-1.664l-3-2Z"
                    clip-rule="evenodd"
                  />
                </svg>
                <span>Autoplay</span>
              </button>

              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition-all {settings
                  .current.auto_fullscreen
                  ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-400'
                  : 'border border-border/80 text-muted-foreground hover:bg-accent hover:text-foreground'}"
                onclick={toggleAutoFullscreen}
                title="Automatically go fullscreen when the next episode starts"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke-width="2"
                  stroke="currentColor"
                  class="h-3.5 w-3.5"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15"
                  />
                </svg>
                <span>Auto-Fullscreen</span>
              </button>
              </div>
            </div>

            <!-- View Modes & Player Actions -->
            <div class="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-1.5">
              {#if usesAnichiBridge}
                <div class="grid grid-cols-3 sm:flex items-center gap-1.5">
                <!-- Quick Rewind 10s button -->
                <button
                  type="button"
                  class="inline-flex items-center gap-1 rounded-lg border border-border/80 px-2.5 py-1 text-xs font-semibold text-muted-foreground hover:bg-accent hover:text-foreground active:scale-95 transition-all cursor-pointer"
                  onclick={() => seekWatchBy(-10)}
                  title="Rewind 10 seconds (J / Left arrow)"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" class="h-3.5 w-3.5 scale-x-[-1]" aria-hidden="true">
                    <path d="M5.055 7.06C3.805 6.347 2.25 7.25 2.25 8.69v8.122c0 1.44 1.555 2.343 2.805 1.628l7.108-4.061c1.26-.72 1.26-2.536 0-3.256L5.055 7.06zM12.805 7.06C11.555 6.347 10 7.25 10 8.69v8.122c0 1.44 1.555 2.343 2.805 1.628l7.108-4.061c1.26-.72 1.26-2.536 0-3.256L12.805 7.06z" />
                  </svg>
                  <span>-10s</span>
                </button>

                <!-- Play/Pause — the embedded player's own button is often
                     buried behind a tap-to-reveal overlay, especially on
                     mobile; this is always reachable. -->
                <button
                  type="button"
                  class="inline-flex items-center gap-1 rounded-lg border border-border/80 px-2.5 py-1 text-xs font-semibold text-muted-foreground hover:bg-accent hover:text-foreground active:scale-95 transition-all cursor-pointer"
                  onclick={() => sendToPlayer({ cmd: "PLAY_TOGGLE" })}
                  title="Play / Pause (Space, K)"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" class="h-3.5 w-3.5" aria-hidden="true">
                    <path d="M5.055 7.06C3.805 6.347 2.25 7.25 2.25 8.69v8.122c0 1.44 1.555 2.343 2.805 1.628l7.108-4.061c1.26-.72 1.26-2.536 0-3.256L5.055 7.06z" />
                    <path d="M13 6a1 1 0 0 0-1 1v10a1 1 0 1 0 2 0V7a1 1 0 0 0-1-1Zm5 0a1 1 0 0 0-1 1v10a1 1 0 1 0 2 0V7a1 1 0 0 0-1-1Z" />
                  </svg>
                  <span>Play/Pause</span>
                </button>

                <!-- Quick Fast Forward 10s button -->
                <button
                  type="button"
                  class="inline-flex items-center gap-1 rounded-lg border border-border/80 px-2.5 py-1 text-xs font-semibold text-muted-foreground hover:bg-accent hover:text-foreground active:scale-95 transition-all cursor-pointer"
                  onclick={() => seekWatchBy(10)}
                  title="Fast forward 10 seconds (L / Right arrow)"
                >
                  <span>+10s</span>
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" class="h-3.5 w-3.5" aria-hidden="true">
                    <path d="M5.055 7.06C3.805 6.347 2.25 7.25 2.25 8.69v8.122c0 1.44 1.555 2.343 2.805 1.628l7.108-4.061c1.26-.72 1.26-2.536 0-3.256L5.055 7.06zM12.805 7.06C11.555 6.347 10 7.25 10 8.69v8.122c0 1.44 1.555 2.343 2.805 1.628l7.108-4.061c1.26-.72 1.26-2.536 0-3.256L12.805 7.06z" />
                  </svg>
                </button>
                </div>
              {/if}

              <div class="{mobileOptionsOpen ? 'grid grid-cols-2' : 'hidden'} sm:flex sm:flex-wrap items-center gap-1.5">
              <!-- Expand / Theater Mode (Desktop only: no sidebar on mobile) -->
              <button
                type="button"
                class="hidden lg:inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition-all {isTheaterMode
                  ? 'border border-primary/40 bg-primary/20 text-primary'
                  : 'border border-border/80 text-muted-foreground hover:bg-accent hover:text-foreground'}"
                onclick={() => (isTheaterMode = !isTheaterMode)}
                title={isTheaterMode
                  ? "Return to normal view"
                  : "Expand player (Theater mode)"}
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke-width="2"
                  stroke="currentColor"
                  class="h-3.5 w-3.5"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15"
                  />
                </svg>
                <span>{isTheaterMode ? "Standard" : "Expand"}</span>
              </button>

              <!-- Turn Off Light (Cinema Mode) -->
              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition-all {isCinemaMode
                  ? 'border border-amber-400/40 bg-amber-400/20 text-amber-300'
                  : 'border border-border/80 text-muted-foreground hover:bg-accent hover:text-foreground'}"
                onclick={() => (isCinemaMode = !isCinemaMode)}
                title="Dim ambient lights for cinema experience"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  class="h-3.5 w-3.5 text-amber-400"
                >
                  <path
                    d="M10 2a.75.75 0 0 1 .75.75v1.5a.75.75 0 0 1-1.5 0v-1.5A.75.75 0 0 1 10 2ZM10 15a.75.75 0 0 1 .75.75v1.5a.75.75 0 0 1-1.5 0v-1.5A.75.75 0 0 1 10 15ZM10 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM15.657 5.404a.75.75 0 1 0-1.06-1.06l-1.061 1.06a.75.75 0 0 0 1.06 1.06l1.06-1.06ZM6.464 14.596a.75.75 0 1 0-1.06-1.06l-1.06 1.06a.75.75 0 0 0 1.06 1.06l1.06-1.06ZM18 10a.75.75 0 0 1-.75.75h-1.5a.75.75 0 0 1 0-1.5h1.5A.75.75 0 0 1 18 10ZM5 10a.75.75 0 0 1-.75.75h-1.5a.75.75 0 0 1 0-1.5h1.5A.75.75 0 0 1 5 10ZM14.596 14.596a.75.75 0 0 0 1.06-1.06l-1.06-1.06a.75.75 0 0 0-1.06 1.06l1.06 1.06ZM5.404 5.404a.75.75 0 0 0 1.06-1.06l-1.06-1.06a.75.75 0 0 0-1.06 1.06l1.06 1.06Z"
                  />
                </svg>
                <span>Light</span>
              </button>

              <!-- Fullscreen Button -->
              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-lg border border-border/80 px-2.5 py-1 text-xs font-semibold text-muted-foreground transition-all hover:bg-accent hover:text-foreground"
                onclick={fullscreenFrame}
                title="Fullscreen the player frame (F)"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke-width="2"
                  stroke="currentColor"
                  class="h-3.5 w-3.5"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15"
                  />
                </svg>
                <span>Fullscreen</span>
              </button>

              <!-- Desktop Keyboard Shortcuts Button -->
              <button
                type="button"
                class="hidden sm:inline-flex items-center gap-1 rounded-lg border border-border/80 px-2.5 py-1 text-xs font-semibold text-muted-foreground transition-all hover:bg-accent hover:text-foreground"
                onclick={() => (shortcutsOpen = !shortcutsOpen)}
                title="Keyboard shortcuts (?)"
              >
                <span>?</span>
              </button>

              {#if selectedServer === "embed_animekai"}
                <button
                  type="button"
                  class="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition-all {skipSetupOpen
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'border border-border/80 text-muted-foreground hover:bg-accent hover:text-foreground'}"
                  onclick={() => (skipSetupOpen = !skipSetupOpen)}
                  title="Configure skip intro/outro markers for this anime"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke-width="2"
                    stroke="currentColor"
                    class="h-3.5 w-3.5"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      d="M3 8.689c0-.864.933-1.406 1.683-.977l7.108 4.061a1.125 1.125 0 0 1 0 1.954l-7.108 4.061A1.125 1.125 0 0 1 3 16.811V8.69ZM12.75 8.689c0-.864.933-1.406 1.683-.977l7.108 4.061a1.125 1.125 0 0 1 0 1.954l-7.108 4.061a1.125 1.125 0 0 1-1.683-.977V8.69Z"
                    />
                  </svg>
                  <span>Skip Setup</span>
                </button>
              {/if}
              </div>
            </div>
          </div>

          <!-- Bottom Dock Row: Mark Watched, Download & Help (actions promoted above on mobile) -->
          <div
            class="flex flex-wrap items-center justify-between gap-2.5 border-t border-border/50 pt-2 text-xs"
          >
            <div class="hidden md:flex items-center gap-2">
              <button
                type="button"
                class="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/15 px-3 py-1 font-bold text-emerald-400 transition-all hover:bg-emerald-500/25 active:scale-95"
                onclick={() => void markWatched()}
                title="Mark this episode watched and proceed to next"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  class="h-3.5 w-3.5"
                >
                  <path
                    fill-rule="evenodd"
                    d="M16.704 4.153a.75.75 0 0 1 .143 1.052l-8 10.5a.75.75 0 0 1-1.127.075l-4.5-4.5a.75.75 0 0 1 1.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 0 1 1.05-.143Z"
                    clip-rule="evenodd"
                  />
                </svg>
                <span>Mark Watched{nextEpisode ? " → Next" : ""}</span>
              </button>

              <a
                href={serverEmbedUrls[selectedServer]}
                target="_blank"
                rel="noopener noreferrer"
                class="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/30 bg-sky-500/15 px-3 py-1 font-bold text-sky-400 transition-all hover:bg-sky-500/25"
                title="Open player full-page in a new tab"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke-width="2"
                  stroke="currentColor"
                  class="h-3.5 w-3.5"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3"
                  />
                </svg>
                <span>Download</span>
              </a>
            </div>

            <p class="text-[11px] text-muted-foreground">
              Not loading? Switch servers above or whitelist this site in your
              ad blocker.
            </p>
          </div>
        </div>

        <!-- Skip Setup Panel -->
        {#if skipSetupOpen && selectedServer === "embed_animekai"}
          <div
            class="mx-3 sm:mx-0 flex flex-wrap items-center gap-2 rounded-xl sm:rounded-2xl border border-border/70 bg-card/60 p-3.5 text-xs shadow-sm backdrop-blur"
          >
            <span class="font-bold text-foreground"
              >Your skip data (applies to whole series):</span
            >
            <button
              type="button"
              class="rounded-lg px-2.5 py-1 font-semibold transition-colors {markingIntro !==
              null
                ? 'animate-pulse bg-amber-400 text-amber-950 font-bold'
                : 'border border-border/70 hover:bg-accent'}"
              onclick={markIntro}
              title="Click at the start of the opening theme, then again at its end"
            >
              {markingIntro !== null
                ? `Intro start ${markingIntro}s — click at END`
                : customIntro
                  ? `Intro ${customIntro[0]}s–${customIntro[1]}s ↻`
                  : "Mark Intro"}
            </button>
            <button
              type="button"
              class="rounded-lg px-2.5 py-1 font-semibold transition-colors {markingOutro !==
              null
                ? 'animate-pulse bg-amber-400 text-amber-950 font-bold'
                : 'border border-border/70 hover:bg-accent'}"
              onclick={markOutro}
              title="Click at the start of the ending theme, then again at its end"
            >
              {markingOutro !== null
                ? `Outro start ${markingOutro}s — click at END`
                : customOutro
                  ? `Outro ${customOutro[0]}s–${customOutro[1]}s ↻`
                  : "Mark Outro"}
            </button>
            {#if customIntro || customOutro}
              <button
                type="button"
                class="rounded-lg border border-red-500/40 px-2.5 py-1 font-medium text-red-400 hover:bg-red-500/10"
                onclick={clearCustomSkip}
              >
                Clear
              </button>
            {/if}
            <span class="ml-auto text-[11px] text-muted-foreground">
              Play video, click at start of OP/ED, click again at end —
              auto-skip will handle the rest!
            </span>
          </div>
        {/if}
      </div>

      <!-- RIGHT: Episodes List Sidebar (Directly beside player on desktop) -->
      <aside
        class="{isTheaterMode
          ? 'w-full'
          : 'lg:col-span-4 xl:col-span-4 2xl:col-span-3'} px-3 sm:px-0 flex flex-col"
        aria-label="Episodes list"
      >
        <div
          class="flex flex-col overflow-hidden rounded-xl sm:rounded-2xl border border-border/80 bg-card/75 shadow-xl backdrop-blur-xl h-[380px] sm:h-[480px] lg:h-[620px] transition-all"
        >
          <!-- Sidebar Header -->
          <div
            class="flex items-center justify-between border-b border-border/70 bg-muted/20 px-4 py-3"
          >
            <div class="flex items-center gap-2">
              <span class="text-sm font-black tracking-wide text-foreground"
                >Episodes list</span
              >
              <span
                class="rounded-full bg-primary/20 px-2 py-0.5 text-[11px] font-bold text-primary"
              >
                {episodes.length}
              </span>
            </div>

            <!-- List vs Grid View Toggle Buttons -->
            <div
              class="inline-flex rounded-lg border border-border/80 bg-background/80 p-0.5 text-xs shadow-xs"
            >
              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-bold transition-all {drawerViewMode ===
                'list'
                  ? 'bg-primary text-primary-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'}"
                onclick={() => (drawerViewMode = "list")}
                title="Detailed list with thumbnails"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  class="h-3.5 w-3.5"
                >
                  <path
                    fill-rule="evenodd"
                    d="M2 4.75A.75.75 0 0 1 2.75 4h14.5a.75.75 0 0 1 0 1.5H2.75A.75.75 0 0 1 2 4.75Zm0 5A.75.75 0 0 1 2.75 9h14.5a.75.75 0 0 1 0 1.5H2.75A.75.75 0 0 1 2 9.75Zm0 5a.75.75 0 0 1 .75-.75h14.5a.75.75 0 0 1 0 1.5H2.75a.75.75 0 0 1-.75-.75Z"
                    clip-rule="evenodd"
                  />
                </svg>
                <span>List</span>
              </button>

              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-bold transition-all {drawerViewMode ===
                'grid'
                  ? 'bg-primary text-primary-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'}"
                onclick={() => (drawerViewMode = "grid")}
                title="Compact numbered grid"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  class="h-3.5 w-3.5"
                >
                  <path
                    fill-rule="evenodd"
                    d="M4.25 2A2.25 2.25 0 0 0 2 4.25v2.5A2.25 2.25 0 0 0 4.25 9h2.5A2.25 2.25 0 0 0 9 6.75v-2.5A2.25 2.25 0 0 0 6.75 2h-2.5Zm0 9A2.25 2.25 0 0 0 2 13.25v2.5A2.25 2.25 0 0 0 4.25 18h2.5A2.25 2.25 0 0 0 9 15.75v-2.5A2.25 2.25 0 0 0 6.75 11h-2.5Zm9-9A2.25 2.25 0 0 0 11 4.25v2.5A2.25 2.25 0 0 0 13.25 9h2.5A2.25 2.25 0 0 0 18 6.75v-2.5A2.25 2.25 0 0 0 15.75 2h-2.5Zm0 9A2.25 2.25 0 0 0 11 13.25v2.5A2.25 2.25 0 0 0 13.25 18h2.5A2.25 2.25 0 0 0 18 15.75v-2.5A2.25 2.25 0 0 0 15.75 11h-2.5Z"
                    clip-rule="evenodd"
                  />
                </svg>
                <span>Grid</span>
              </button>
            </div>
          </div>

          <!-- Quick Jump & Episode Range Sub-bar -->
          <div
            class="flex flex-col gap-2 border-b border-border/60 bg-background/40 p-2.5"
          >
            <!-- Search Input -->
            <div class="relative flex items-center">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 20 20"
                fill="currentColor"
                class="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground"
              >
                <path
                  fill-rule="evenodd"
                  d="M9 3.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM2 9a7 7 0 1 1 12.452 4.391l3.328 3.329a.75.75 0 1 1-1.06 1.06l-3.329-3.328A7 7 0 0 1 2 9Z"
                  clip-rule="evenodd"
                />
              </svg>
              <input
                type="text"
                bind:value={drawerQuery}
                placeholder="Find episode (e.g. 5 or title)..."
                class="h-8 w-full rounded-xl border border-border/80 bg-muted/40 pl-8 pr-7 text-xs text-foreground placeholder:text-muted-foreground/60 transition-colors focus:border-primary focus:bg-background focus:outline-none focus:ring-1 focus:ring-primary"
              />
              {#if drawerQuery}
                <button
                  type="button"
                  onclick={() => (drawerQuery = "")}
                  class="absolute right-2 text-xs text-muted-foreground hover:text-foreground"
                  aria-label="Clear filter"
                >
                  ✕
                </button>
              {/if}
            </div>

            <!-- Range Chunks Pills (for 30+ episodes) -->
            {#if drawerChunks.length > 0}
              <div
                class="flex items-center gap-1 overflow-x-auto pb-0.5 scrollbar-thin"
              >
                {#each drawerChunks as chunk, idx (chunk.label)}
                  <button
                    type="button"
                    class="rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-all whitespace-nowrap {drawerChunkIndex ===
                      idx && !drawerQuery
                      ? 'bg-primary text-primary-foreground font-black shadow-xs'
                      : 'border border-border/70 text-muted-foreground hover:bg-accent hover:text-foreground'}"
                    onclick={() => {
                      drawerChunkIndex = idx;
                      drawerQuery = "";
                    }}
                  >
                    {chunk.label}
                  </button>
                {/each}
              </div>
            {/if}
          </div>

          <!-- Scrollable Episodes Shelf -->
          <div class="flex-1 overflow-y-auto p-2 scrollbar-thin">
            {#if drawerViewMode === "list"}
              <!-- List View (like AnimeKai, rich cards with thumbnails) -->
              <ul class="flex flex-col gap-1.5">
                {#each displayedDrawerEpisodes as ep (ep.episode_number)}
                  <li>
                    <button
                      id={`watch-ep-btn-${ep.episode_number}`}
                      type="button"
                      class="group relative flex w-full items-center gap-3 rounded-xl p-2 text-left transition-all {ep.episode_number ===
                      episodeId
                        ? 'border border-primary/50 bg-primary/20 text-primary shadow-sm'
                        : 'border border-transparent hover:border-border/60 hover:bg-accent/70 text-foreground'}"
                      onclick={() => goToEpisode(ep.episode_number)}
                    >
                      <!-- Thumbnail Container -->
                      <div
                        class="relative h-12 w-20 shrink-0 overflow-hidden rounded-lg bg-muted shadow-xs"
                      >
                        {#if ep.thumbnail || anime.banner_image || anime.cover_image}
                          <img
                            src={ep.thumbnail ||
                              anime.banner_image ||
                              anime.cover_image}
                            alt=""
                            class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                            loading="lazy"
                          />
                        {/if}

                        {#if ep.episode_number === episodeId}
                          <!-- Glowing Playing indicator -->
                          <div
                            class="absolute inset-0 flex items-center justify-center bg-primary/40 backdrop-blur-2xs"
                          >
                            <svg
                              xmlns="http://www.w3.org/2000/svg"
                              viewBox="0 0 20 20"
                              fill="currentColor"
                              class="h-5 w-5 text-white animate-pulse"
                            >
                              <path
                                d="M6.3 2.841A1.5 1.5 0 0 0 4 4.11V15.89a1.5 1.5 0 0 0 2.3 1.269l9.344-5.89a1.5 1.5 0 0 0 0-2.538L6.3 2.84Z"
                              />
                            </svg>
                          </div>
                        {:else}
                          <div
                            class="absolute inset-0 bg-black/25 group-hover:bg-black/10 transition-colors"
                          ></div>
                          <span
                            class="absolute top-1 left-1 rounded bg-black/80 px-1 py-0.2 text-[9px] font-bold text-white"
                          >
                            EP {ep.episode_number}
                          </span>
                        {/if}
                      </div>

                      <!-- Episode Text & Status -->
                      <div class="min-w-0 flex-1">
                        <div class="flex items-center justify-between gap-1">
                          <p
                            class="truncate text-xs font-bold {ep.episode_number ===
                            episodeId
                              ? 'text-primary'
                              : 'text-foreground'}"
                          >
                            Episode {ep.episode_number}
                          </p>
                          {#if watchedEpisodeNumbers.has(ep.episode_number)}
                            <span
                              class="text-emerald-400 shrink-0"
                              title="Completed"
                            >
                              <svg
                                xmlns="http://www.w3.org/2000/svg"
                                viewBox="0 0 20 20"
                                fill="currentColor"
                                class="h-3.5 w-3.5"
                              >
                                <path
                                  fill-rule="evenodd"
                                  d="M16.704 4.153a.75.75 0 0 1 .143 1.052l-8 10.5a.75.75 0 0 1-1.127.075l-4.5-4.5a.75.75 0 0 1 1.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 0 1 1.05-.143Z"
                                  clip-rule="evenodd"
                                />
                              </svg>
                            </span>
                          {/if}
                        </div>

                        <p
                          class="truncate text-[11px] text-muted-foreground mt-0.5"
                        >
                          {ep.title &&
                          ep.title !== `Episode ${ep.episode_number}`
                            ? ep.title
                            : animeTitle}
                        </p>

                        <div
                          class="flex items-center gap-2 text-[10px] text-muted-foreground/80 mt-1"
                        >
                          {#if ep.air_date}
                            <span>{formatAirDate(ep.air_date)}</span>
                          {/if}
                          {#if ep.episode_number === episodeId}
                            <span
                              class="rounded bg-primary/20 px-1.5 py-0.2 text-[9px] font-black text-primary uppercase tracking-wider"
                            >
                              Playing
                            </span>
                          {/if}
                        </div>
                      </div>
                    </button>
                  </li>
                {/each}
              </ul>
            {:else}
              <!-- Grid View: Rapid compact tiles -->
              <div class="grid grid-cols-4 sm:grid-cols-5 gap-1.5 p-1">
                {#each displayedDrawerEpisodes as ep (ep.episode_number)}
                  <button
                    id={`watch-ep-btn-${ep.episode_number}`}
                    type="button"
                    class="group relative flex flex-col items-center justify-center rounded-xl p-2 text-center transition-all {ep.episode_number ===
                    episodeId
                      ? 'border border-primary bg-primary text-primary-foreground font-black shadow-md ring-2 ring-primary/40'
                      : 'border border-border/70 bg-card/80 hover:border-primary hover:bg-primary/10 hover:text-primary'}"
                    onclick={() => goToEpisode(ep.episode_number)}
                    title={ep.title
                      ? `Episode ${ep.episode_number}: ${ep.title}`
                      : `Episode ${ep.episode_number}`}
                  >
                    <span class="text-xs font-bold leading-none"
                      >{ep.episode_number}</span
                    >
                    <span
                      class="text-[8px] uppercase tracking-wider opacity-70 mt-0.5"
                      >EP</span
                    >
                    {#if watchedEpisodeNumbers.has(ep.episode_number) && ep.episode_number !== episodeId}
                      <span
                        class="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-emerald-400"
                      ></span>
                    {/if}
                  </button>
                {/each}
              </div>
            {/if}
          </div>
        </div>
      </aside>
    </div>

    <!-- Quick Anime Overview Card Below Player & Sidebar -->
    <section
      class="mx-3 sm:mx-0 relative overflow-hidden rounded-xl sm:rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-6 backdrop-blur-xl shadow-lg"
    >
      <div class="flex flex-col sm:flex-row gap-5 items-start">
        {#if anime.cover_image}
          <div
            class="relative w-28 sm:w-36 md:w-44 shrink-0 aspect-[2/3] overflow-hidden rounded-xl shadow-xl ring-1 ring-white/10 group self-center sm:self-start"
          >
            <img
              src={anime.cover_image}
              alt={animeTitle}
              class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
            />
            {#if anime.format}
              <span
                class="absolute top-2 left-2 rounded-md bg-black/80 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-white backdrop-blur"
              >
                {anime.format}
              </span>
            {/if}
          </div>
        {/if}

        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 class="text-lg sm:text-xl font-black text-foreground">
                <a
                  href="#/anime/{animeId}"
                  class="hover:text-primary transition-colors"
                >
                  {animeTitle}
                </a>
              </h2>
              {#if anime.title_romaji && anime.title_romaji !== animeTitle}
                <p class="text-xs text-muted-foreground mt-0.5">
                  {anime.title_romaji}
                </p>
              {/if}
            </div>

            <a
              href="#/anime/{animeId}"
              class="inline-flex items-center gap-1.5 rounded-xl border border-primary/40 bg-primary/10 px-3.5 py-1.5 text-xs font-bold text-primary transition-all hover:bg-primary/20 hover:border-primary active:scale-95"
            >
              <span>View Full Anime Details</span>
              <svg
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                stroke-width="2.5"
                stroke="currentColor"
                class="h-3.5 w-3.5"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3"
                />
              </svg>
            </a>
          </div>

          <!-- Genres Badges -->
          {#if anime.genres && anime.genres.length > 0}
            <div class="mt-2.5 flex flex-wrap items-center gap-1.5">
              {#each anime.genres as genre}
                <span
                  class="inline-flex items-center rounded-lg border border-primary/25 bg-primary/10 px-2.5 py-0.5 text-[11px] font-bold text-primary"
                >
                  {genre}
                </span>
              {/each}
            </div>
          {/if}

          <!-- Synopsis with Expand Toggle -->
          {#if anime.description}
            <div class="mt-3">
              <p
                class="text-xs sm:text-sm leading-relaxed text-foreground/80 transition-all {isSynopsisExpanded
                  ? ''
                  : 'line-clamp-2 sm:line-clamp-3'}"
              >
                {stripHtml(anime.description)}
              </p>
              {#if stripHtml(anime.description).length > 160}
                <button
                  type="button"
                  onclick={() => (isSynopsisExpanded = !isSynopsisExpanded)}
                  class="mt-1 text-xs font-bold text-primary hover:text-primary/80 transition-colors"
                >
                  {isSynopsisExpanded ? "Show less ▴" : "Read more ▾"}
                </button>
              {/if}
            </div>
          {/if}
        </div>
      </div>
    </section>
  </div>
{/if}

<style>
  :global(:fullscreen),
  :global(:-webkit-full-screen) {
    background: #000 !important;
  }

  .player-stage-box:fullscreen,
  .player-stage-box:-webkit-full-screen {
    width: 100vw !important;
    height: 100vh !important;
    max-width: 100vw !important;
    max-height: 100vh !important;
    aspect-ratio: auto !important;
    border-radius: 0 !important;
    border: none !important;
    margin: 0 !important;
    padding: 0 !important;
    box-shadow: none !important;
    background: #000 !important;
    z-index: 999999 !important;
    display: flex !important;
    align-items: center !important;
    justify-content: center !important;
  }

  .player-stage-box:fullscreen iframe,
  .player-stage-box:-webkit-full-screen iframe,
  .player-stage-box:fullscreen :global(.player-container),
  .player-stage-box:-webkit-full-screen :global(.player-container) {
    width: 100vw !important;
    height: 100vh !important;
    max-width: 100vw !important;
    max-height: 100vh !important;
    border: none !important;
    border-radius: 0 !important;
    object-fit: contain !important;
  }
</style>
