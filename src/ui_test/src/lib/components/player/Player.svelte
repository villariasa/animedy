<script lang="ts">
  import Hls from "hls.js";
  import type { QualityVariant, SkipSegment, SubtitleTrack } from "$lib/api/types";
  import PlayerControls from "./PlayerControls.svelte";

  let {
    streamUrl,
    subtitles = [],
    qualities = [],
    skipSegments = [],
    title = "",
    episodeLabel = "",
    canPrev = false,
    canNext = false,
    onprev,
    onnext,
    onended,
    ontoggledrawer,
    ontimeupdate,
    onpausesave,
    onfullscreen,
    onspeedchange,
    onerror,
    autoPlay = $bindable(false),
    autoNext = $bindable(false),
    autoSkipIntro = false,
    autoSkipOutro = false,
    autoFullscreen = false,
    initialSpeed = 1,
    initialVolume = 1,
    initialSubtitleLang = null,
    video = $bindable(null)
  }: {
    streamUrl: string;
    subtitles?: SubtitleTrack[];
    qualities?: QualityVariant[];
    skipSegments?: SkipSegment[];
    title?: string;
    episodeLabel?: string;
    canPrev?: boolean;
    canNext?: boolean;
    onprev?: () => void;
    onnext?: () => void;
    onended?: () => void;
    ontoggledrawer?: () => void;
    ontimeupdate?: (currentTime: number, duration: number) => void;
    onpausesave?: () => void;
    onfullscreen?: () => void;
    onspeedchange?: (speed: number) => void;
    onerror?: (message: string) => void;
    autoPlay?: boolean;
    autoNext?: boolean;
    autoSkipIntro?: boolean;
    autoSkipOutro?: boolean;
    autoFullscreen?: boolean;
    initialSpeed?: number;
    initialVolume?: number;
    initialSubtitleLang?: string | null;
    video?: HTMLVideoElement | null;
  } = $props();

  const SEEK_STEP_SECONDS = 5;
  const VOLUME_STEP = 0.1;
  const CONTROLS_HIDE_MS = 2500;
  const DOUBLE_TAP_SEEK_SECONDS = 10;
  const DOUBLE_TAP_MS = 450;
  const SEEK_ACCUMULATE_MS = 750;
  const BRIGHTNESS_DRAG_THRESHOLD = 24;
  const BRIGHTNESS_SENSITIVITY = 250;
  const MIN_BRIGHTNESS = 0.4;
  const MAX_BRIGHTNESS = 1.6;

  let container = $state<HTMLDivElement | null>(null);
  let playing = $state(false);
  let autoFullscreenDone = $state(false);
  let currentTime = $state(0);
  let duration = $state(0);
  let volume = $state(1);
  let muted = $state(false);
  let speed = $state(1);
  let fullscreen = $state(false);
  let controlsVisible = $state(true);
  let activeSubtitleLang = $state<string | null>(null);
  let activeQuality = $state<string | null>(null);
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  // Double-tap/double-click seek (left: rewind, right: fast-forward) with
  // YouTube-style multi-tap accumulation (+10s, +20s, +30s...) + mobile brightness
  // swipe (left zone, vertical drag).
  let accumulatedSeekSeconds = $state(0);
  let seekFlashSide = $state<"left" | "right" | null>(null);
  let rippleActive = $state<"left" | "right" | null>(null);
  let accumulateTimer: ReturnType<typeof setTimeout> | undefined;
  let rippleTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingTapTimer: ReturnType<typeof setTimeout> | undefined;
  let lastTapSide: "left" | "right" | null = null;
  let lastTapTime = 0;

  let brightness = $state(1);
  let brightnessFlashVisible = $state(false);
  let brightnessFlashTimer: ReturnType<typeof setTimeout> | undefined;
  let gestureStartX = 0;
  let gestureStartY = 0;
  let gestureStartBrightness = 1;
  let gestureIsDrag = false;
  let wasDragging = false;

  const activeSkipSegment = $derived(
    skipSegments.find((s) => currentTime >= s.start_seconds && currentTime < s.end_seconds) ?? null
  );
  const currentSrc = $derived(
    qualities.find((q) => q.label === activeQuality)?.url ?? streamUrl
  );
  const isYouTube = $derived(
    typeof currentSrc === "string" &&
    (currentSrc.includes("youtube.com") || currentSrc.includes("youtube-nocookie.com") || currentSrc.includes("youtu.be"))
  );

  export function play(): void {
    void video?.play();
  }

  export function seekTo(seconds: number): void {
    const target = Math.min(Math.max(0, seconds), duration || seconds);
    currentTime = target;
    if (video) {
      video.currentTime = target;
    }
  }

  function togglePlay(): void {
    if (video) {
      if (video.paused) {
        const p = video.play();
        if (p !== undefined) {
          p.then(() => {
            playing = true;
          }).catch(() => {
            // Unmuted playback blocked by browser, auto-mute and play
            if (video) {
              video.muted = true;
              muted = true;
              void video.play().then(() => {
                playing = true;
              }).catch(() => undefined);
            }
          });
        }
      } else {
        video.pause();
        playing = false;
      }
    }
  }

  function seekBy(delta: number): void {
    seekTo(currentTime + delta);
  }

  function setVolume(v: number): void {
    if (video) {
      video.volume = Math.min(1, Math.max(0, v));
      video.muted = false;
    }
  }

  function toggleMute(): void {
    if (video) {
      video.muted = !video.muted;
    }
  }

  function setSpeed(s: number): void {
    if (video) {
      video.playbackRate = s;
    }
    speed = s;
    onspeedchange?.(s);
  }

  function isContainerFullscreen(): boolean {
    const fs = document.fullscreenElement;
    return Boolean(container && fs && (fs === container || container.contains(fs)));
  }

  async function toggleFullscreen(): Promise<void> {
    if (isContainerFullscreen()) {
      await document.exitFullscreen().catch(() => undefined);
    } else if (container) {
      await container.requestFullscreen().catch(() => undefined);
      await lockLandscapeOrientation();
    }
  }

  async function lockLandscapeOrientation(): Promise<void> {
    const orientation = screen.orientation as ScreenOrientation & {
      lock?: (o: string) => Promise<void>;
    };
    if (typeof orientation?.lock === "function" && /Mobi|Android/i.test(navigator.userAgent)) {
      await orientation.lock("landscape").catch(() => undefined);
    }
  }

  async function togglePip(): Promise<void> {
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture().catch(() => undefined);
    } else if (video && document.pictureInPictureEnabled) {
      await video.requestPictureInPicture().catch(() => undefined);
    }
  }

  function setSubtitle(lang: string | null): void {
    activeSubtitleLang = lang;
    if (video) {
      for (const track of Array.from(video.textTracks)) {
        track.mode = lang !== null && track.language === lang ? "showing" : "disabled";
      }
    }
  }

  function setQuality(label: string | null): void {
    const wasPlaying = playing;
    const at = currentTime;
    activeQuality = label;
    requestAnimationFrame(() => {
      if (video) {
        video.currentTime = at;
        video.playbackRate = speed;
        if (wasPlaying) {
          void video.play();
        }
      }
    });
  }

  function skipActiveSegment(): void {
    if (activeSkipSegment) {
      seekTo(activeSkipSegment.end_seconds);
    }
  }

  function pokeControls(): void {
    controlsVisible = true;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (playing) {
        controlsVisible = false;
      }
    }, CONTROLS_HIDE_MS);
  }

  function triggerRipple(side: "left" | "right"): void {
    rippleActive = side;
    clearTimeout(rippleTimer);
    rippleTimer = setTimeout(() => {
      rippleActive = null;
    }, 450);
  }

  function showManualSeekFlash(side: "left" | "right", amount: number): void {
    accumulatedSeekSeconds = amount;
    seekFlashSide = side;
    triggerRipple(side);
    clearTimeout(accumulateTimer);
    accumulateTimer = setTimeout(() => {
      accumulatedSeekSeconds = 0;
      seekFlashSide = null;
      lastTapSide = null;
    }, 700);
  }

  // Double-tap/double-click seek (left: rewind, right: fast-forward) with
  // YouTube-style multi-tap accumulation (+10s, +20s, +30s...).
  // Single tap toggles play/pause after waiting for potential consecutive taps.
  function handleZoneTap(side: "left" | "right"): void {
    const now = Date.now();
    const threshold = accumulatedSeekSeconds > 0 ? SEEK_ACCUMULATE_MS : DOUBLE_TAP_MS;
    const isConsecutive = lastTapSide === side && now - lastTapTime < threshold;

    if (isConsecutive) {
      clearTimeout(pendingTapTimer);
      pendingTapTimer = undefined;

      const delta = side === "left" ? -DOUBLE_TAP_SEEK_SECONDS : DOUBLE_TAP_SEEK_SECONDS;
      seekBy(delta);

      accumulatedSeekSeconds += DOUBLE_TAP_SEEK_SECONDS;
      seekFlashSide = side;
      lastTapSide = side;
      lastTapTime = now;
      triggerRipple(side);
      pokeControls();

      clearTimeout(accumulateTimer);
      accumulateTimer = setTimeout(() => {
        accumulatedSeekSeconds = 0;
        seekFlashSide = null;
        lastTapSide = null;
      }, 700);
    } else {
      clearTimeout(accumulateTimer);
      accumulatedSeekSeconds = 0;
      seekFlashSide = null;

      lastTapSide = side;
      lastTapTime = now;

      clearTimeout(pendingTapTimer);
      pendingTapTimer = setTimeout(() => {
        togglePlay();
        pokeControls();
        lastTapSide = null;
        pendingTapTimer = undefined;
      }, DOUBLE_TAP_MS);
    }
  }

  let lastTouchHandledAt = 0;

  function onZoneClick(side: "left" | "right"): void {
    if (wasDragging) {
      wasDragging = false;
      return;
    }
    // Prevent synthetic mouse clicks generated after mobile touch taps
    if (Date.now() - lastTouchHandledAt < 400) {
      return;
    }
    handleZoneTap(side);
  }

  function onZoneDblClick(side: "left" | "right"): void {
    if (Date.now() - lastTapTime < 150 && accumulatedSeekSeconds > 0) {
      return;
    }
    clearTimeout(pendingTapTimer);
    pendingTapTimer = undefined;

    const delta = side === "left" ? -DOUBLE_TAP_SEEK_SECONDS : DOUBLE_TAP_SEEK_SECONDS;
    seekBy(delta);

    accumulatedSeekSeconds += DOUBLE_TAP_SEEK_SECONDS;
    seekFlashSide = side;
    lastTapSide = side;
    lastTapTime = Date.now();
    triggerRipple(side);
    pokeControls();

    clearTimeout(accumulateTimer);
    accumulateTimer = setTimeout(() => {
      accumulatedSeekSeconds = 0;
      seekFlashSide = null;
      lastTapSide = null;
    }, 700);
  }

  // Vertical touch-drag on the left zone = brightness (visual filter only —
  // the web has no device-brightness API). Mouse drags are ignored so it
  // doesn't fight with desktop double-click seeking.
  function onLeftZonePointerDown(event: PointerEvent): void {
    gestureStartX = event.clientX;
    gestureStartY = event.clientY;
    gestureStartBrightness = brightness;
    gestureIsDrag = false;
    wasDragging = false;
  }

  function onZonePointerDown(event: PointerEvent): void {
    gestureStartX = event.clientX;
    gestureStartY = event.clientY;
  }

  function onLeftZonePointerMove(event: PointerEvent): void {
    if (event.pointerType !== "touch") return;
    const dy = gestureStartY - event.clientY;
    const dx = Math.abs(event.clientX - gestureStartX);
    if (!gestureIsDrag && Math.abs(dy) > BRIGHTNESS_DRAG_THRESHOLD && Math.abs(dy) > dx * 1.5) {
      gestureIsDrag = true;
    }
    if (gestureIsDrag) {
      brightness = Math.min(
        MAX_BRIGHTNESS,
        Math.max(MIN_BRIGHTNESS, gestureStartBrightness + dy / BRIGHTNESS_SENSITIVITY)
      );
      brightnessFlashVisible = true;
      clearTimeout(brightnessFlashTimer);
      brightnessFlashTimer = setTimeout(() => (brightnessFlashVisible = false), 700);
    }
  }

  function onZonePointerUp(event: PointerEvent, side: "left" | "right"): void {
    if (event.pointerType === "touch") {
      if (side === "left" && gestureIsDrag) {
        wasDragging = true;
        gestureIsDrag = false;
        return;
      }
      const dx = Math.abs(event.clientX - gestureStartX);
      const dy = Math.abs(event.clientY - gestureStartY);
      if (dx < 20 && dy < 20) {
        lastTouchHandledAt = Date.now();
        handleZoneTap(side);
      }
    }
  }

  function onKeydown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    const inField = target?.tagName === "INPUT" || target?.tagName === "SELECT" || target?.tagName === "TEXTAREA";
    if (!inField) {
      const key = event.key.toLowerCase();
      let handled = true;
      if (key === " " || key === "k") {
        togglePlay();
      } else if (key === "arrowleft" || key === "j") {
        const delta = key === "j" ? -10 : -SEEK_STEP_SECONDS;
        seekBy(delta);
        showManualSeekFlash("left", Math.abs(delta));
      } else if (key === "arrowright" || key === "l") {
        const delta = key === "l" ? 10 : SEEK_STEP_SECONDS;
        seekBy(delta);
        showManualSeekFlash("right", Math.abs(delta));
      } else if (key === "arrowup") {
        setVolume(volume + VOLUME_STEP);
      } else if (key === "arrowdown") {
        setVolume(volume - VOLUME_STEP);
      } else if (key === "f") {
        void toggleFullscreen();
      } else if (key === "m") {
        toggleMute();
      } else if (key === "n") {
        if (canNext) {
          onnext?.();
        }
      } else if (key === "s") {
        skipActiveSegment();
      } else {
        handled = false;
      }
      if (handled) {
        event.preventDefault();
        pokeControls();
      }
    }
  }

  // Auto skip intro/outro: watch currentTime against skip windows ($effect per PRD §7).
  $effect(() => {
    const seg = activeSkipSegment;
    if (seg) {
      const auto =
        (seg.skip_type === "intro" && autoSkipIntro) ||
        (seg.skip_type === "outro" && autoSkipOutro) ||
        (seg.skip_type === "recap" && autoSkipIntro);
      if (auto) {
        if (seg.skip_type === "outro" && autoNext && canNext) {
          onended?.();
        } else {
          seekTo(seg.end_seconds);
        }
      }
    }
  });

  let hlsInstance: Hls | null = null;
  let buffering = $state(false);

  function playForAutoPlay(): void {
    const p = video?.play();
    if (p !== undefined) {
      p.catch(() => {
        // Unmuted autoplay blocked by browser, auto-mute and retry.
        if (video) {
          video.muted = true;
          muted = true;
          void video.play().catch(() => undefined);
        }
      });
    }
  }

  // Stream source loader with HLS playlist support (.m3u8)
  $effect(() => {
    const src = currentSrc;
    if (!video || !src) return;
    buffering = true;

    if (src.includes(".m3u8")) {
      if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = src;
        if (autoPlay) playForAutoPlay();
      } else if (Hls.isSupported()) {
        if (hlsInstance) {
          hlsInstance.destroy();
        }
        const isDesktop = typeof window !== "undefined" && window.innerWidth >= 1024;
        let networkRetries = 0;
        let mediaRecovered = false;

        hlsInstance = new Hls({
          enableWorker: true,
          maxBufferLength: isDesktop ? 120 : 30,
          maxMaxBufferLength: isDesktop ? 300 : 60,
          manifestLoadingTimeOut: 10000,
          manifestLoadingMaxRetry: 3,
          levelLoadingTimeOut: 10000,
          levelLoadingMaxRetry: 3,
          fragLoadingTimeOut: 15000,
          fragLoadingMaxRetry: 4,
        });
        hlsInstance.loadSource(src);
        hlsInstance.attachMedia(video);
        if (autoPlay) {
          hlsInstance.on(Hls.Events.MANIFEST_PARSED, playForAutoPlay);
        }
        hlsInstance.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 2) {
            networkRetries += 1;
            hlsInstance?.startLoad();
            return;
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !mediaRecovered) {
            mediaRecovered = true;
            hlsInstance?.recoverMediaError();
            return;
          }
          buffering = false;
          onerror?.("Stream failed or stalled while loading.");
        });
      }
    } else {
      if (hlsInstance) {
        hlsInstance.destroy();
        hlsInstance = null;
      }
      video.src = src;
      if (autoPlay) playForAutoPlay();
    }

    return () => {
      if (hlsInstance) {
        hlsInstance.destroy();
        hlsInstance = null;
      }
    };
  });

  // Apply remembered player settings once the video element exists.
  $effect(() => {
    if (video) {
      video.playbackRate = initialSpeed;
      video.volume = Math.min(1, Math.max(0, initialVolume));
      speed = initialSpeed;
      if (initialSubtitleLang !== null) {
        setSubtitle(initialSubtitleLang);
      }
    }
  });

  function onPlayEvent(): void {
    playing = true;
    pokeControls();
    if (autoFullscreen && !autoFullscreenDone && !isContainerFullscreen()) {
      autoFullscreenDone = true;
      void toggleFullscreen();
    }
  }

  $effect(() => {
    const handler = () => {
      fullscreen = isContainerFullscreen();
    };
    document.addEventListener("fullscreenchange", handler);
    window.addEventListener("keydown", onKeydown);
    return () => {
      document.removeEventListener("fullscreenchange", handler);
      window.removeEventListener("keydown", onKeydown);
      clearTimeout(hideTimer);
      clearTimeout(accumulateTimer);
      clearTimeout(rippleTimer);
      clearTimeout(pendingTapTimer);
      clearTimeout(brightnessFlashTimer);
    };
  });
</script>

<div
  bind:this={container}
  role="region"
  aria-label="Video player"
  class="group relative aspect-video w-full overflow-hidden rounded-lg bg-black"
  onpointermove={pokeControls}
  onpointerdown={pokeControls}
>
  <!-- Native HTML5 Video Player with HLS Playlist and MP4 Support -->
  <!-- svelte-ignore a11y_media_has_caption -->
  <video
    bind:this={video}
    src={currentSrc && !currentSrc.includes(".m3u8") ? currentSrc : undefined}
    class="h-full w-full object-contain"
    style="filter: brightness({brightness})"
    playsinline
    preload="auto"
    onwaiting={() => (buffering = true)}
    oncanplay={() => (buffering = false)}
    onplaying={() => {
      playing = true;
      buffering = false;
    }}
    onerror={() => {
      if (!currentSrc?.includes(".m3u8")) {
        buffering = false;
        onerror?.("Video failed to load.");
      }
    }}
    bind:currentTime
    bind:duration
    bind:volume
    bind:muted
    onplay={onPlayEvent}
    onpause={() => {
      playing = false;
      controlsVisible = true;
      onpausesave?.();
    }}
    ontimeupdate={() => ontimeupdate?.(currentTime, duration)}
    onended={() => onended?.()}
    onclick={togglePlay}
  >
    {#each subtitles as sub, idx (`${sub.lang}-${idx}`)}
      <track kind="subtitles" src={sub.url} srclang={sub.lang} label={sub.label} />
    {/each}
  </video>

  {#if buffering}
    <div class="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black/25">
      <div class="flex flex-col items-center gap-2 rounded-xl bg-black/75 px-4 py-3 text-white shadow-lg">
        <div class="h-7 w-7 animate-spin rounded-full border-2 border-primary border-t-transparent"></div>
        <span class="text-xs font-medium text-white/90">Buffering…</span>
      </div>
    </div>
  {/if}

  <!-- Left zone: double-tap/double-click = rewind 10s, vertical touch-drag = brightness -->
  <div
    class="absolute inset-y-0 left-0 w-1/2 select-none touch-manipulation z-10 cursor-pointer"
    onpointerdown={onLeftZonePointerDown}
    onpointermove={onLeftZonePointerMove}
    onpointerup={(e) => onZonePointerUp(e, "left")}
    onpointercancel={() => { gestureIsDrag = false; }}
    onclick={() => onZoneClick("left")}
    ondblclick={(e) => { e.preventDefault(); onZoneDblClick("left"); }}
    role="presentation"
    aria-label="Double-tap to rewind 10 seconds"
  >
    <!-- Left ripple wave for rewind -->
    {#if rippleActive === 'left'}
      <div class="pointer-events-none absolute inset-0 flex items-center justify-start overflow-hidden">
        <div class="h-full w-full rounded-r-full bg-white/10 animate-ping opacity-75"></div>
      </div>
    {/if}
  </div>

  <!-- Right zone: double-tap/double-click = fast-forward 10s -->
  <div
    class="absolute inset-y-0 right-0 w-1/2 select-none touch-manipulation z-10 cursor-pointer"
    onpointerdown={onZonePointerDown}
    onpointerup={(e) => onZonePointerUp(e, "right")}
    onclick={() => onZoneClick("right")}
    ondblclick={(e) => { e.preventDefault(); onZoneDblClick("right"); }}
    role="presentation"
    aria-label="Double-tap to fast forward 10 seconds"
  >
    <!-- Right ripple wave for fast-forward -->
    {#if rippleActive === 'right'}
      <div class="pointer-events-none absolute inset-0 flex items-center justify-end overflow-hidden">
        <div class="h-full w-full rounded-l-full bg-white/10 animate-ping opacity-75"></div>
      </div>
    {/if}
  </div>

  <!-- Seek flash feedback (Fast Forward / Rewind) -->
  {#if seekFlashSide && accumulatedSeekSeconds > 0}
    <div
      class="pointer-events-none absolute inset-y-0 z-20 flex w-1/2 items-center justify-center {seekFlashSide === 'left' ? 'left-0' : 'right-0'}"
    >
      <div class="flex flex-col items-center gap-1.5 rounded-full bg-black/75 px-6 py-4 text-white shadow-xl backdrop-blur-md animate-in fade-in zoom-in-90 duration-150">
        {#if seekFlashSide === 'right'}
          <!-- Fast Forward double-arrow icon -->
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" class="h-8 w-8 text-primary animate-pulse" aria-hidden="true">
            <path d="M5.055 7.06C3.805 6.347 2.25 7.25 2.25 8.69v8.122c0 1.44 1.555 2.343 2.805 1.628l7.108-4.061c1.26-.72 1.26-2.536 0-3.256L5.055 7.06zM12.805 7.06C11.555 6.347 10 7.25 10 8.69v8.122c0 1.44 1.555 2.343 2.805 1.628l7.108-4.061c1.26-.72 1.26-2.536 0-3.256L12.805 7.06z" />
          </svg>
          <span class="text-sm font-extrabold tracking-wide tabular-nums text-white">+{accumulatedSeekSeconds} seconds</span>
        {:else}
          <!-- Rewind double-arrow icon -->
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" class="h-8 w-8 text-primary animate-pulse scale-x-[-1]" aria-hidden="true">
            <path d="M5.055 7.06C3.805 6.347 2.25 7.25 2.25 8.69v8.122c0 1.44 1.555 2.343 2.805 1.628l7.108-4.061c1.26-.72 1.26-2.536 0-3.256L5.055 7.06zM12.805 7.06C11.555 6.347 10 7.25 10 8.69v8.122c0 1.44 1.555 2.343 2.805 1.628l7.108-4.061c1.26-.72 1.26-2.536 0-3.256L12.805 7.06z" />
          </svg>
          <span class="text-sm font-extrabold tracking-wide tabular-nums text-white">-{accumulatedSeekSeconds} seconds</span>
        {/if}
      </div>
    </div>
  {/if}

  <!-- Brightness flash feedback (mobile, left-zone vertical drag) -->
  {#if brightnessFlashVisible}
    <div class="pointer-events-none absolute inset-y-0 left-0 z-20 flex w-1/2 items-center justify-center">
      <div class="flex flex-col items-center gap-2 rounded-2xl bg-black/60 px-4 py-3 text-white backdrop-blur">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="h-5 w-5" aria-hidden="true">
          <path fill-rule="evenodd" d="M10 2a.75.75 0 0 1 .75.75v1.5a.75.75 0 0 1-1.5 0v-1.5A.75.75 0 0 1 10 2ZM10 15a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0 1.5a.75.75 0 0 1 .75.75v1.5a.75.75 0 0 1-1.5 0v-1.5a.75.75 0 0 1 .75-.75ZM18 10a.75.75 0 0 1-.75.75h-1.5a.75.75 0 0 1 0-1.5h1.5A.75.75 0 0 1 18 10ZM4.25 10a.75.75 0 0 1-.75.75h-1.5a.75.75 0 0 1 0-1.5h1.5a.75.75 0 0 1 .75.75ZM15.657 4.343a.75.75 0 0 1 0 1.061l-1.061 1.06a.75.75 0 1 1-1.06-1.06l1.06-1.06a.75.75 0 0 1 1.06 0ZM6.464 13.536a.75.75 0 0 1 0 1.06l-1.06 1.061a.75.75 0 1 1-1.061-1.06l1.06-1.061a.75.75 0 0 1 1.061 0ZM15.657 15.657a.75.75 0 0 1-1.06 0l-1.061-1.06a.75.75 0 1 1 1.06-1.061l1.061 1.06a.75.75 0 0 1 0 1.061ZM6.464 6.464a.75.75 0 0 1-1.061 0l-1.06-1.06a.75.75 0 1 1 1.06-1.061l1.06 1.06a.75.75 0 0 1 0 1.061Z" clip-rule="evenodd" />
        </svg>
        <div class="flex h-20 w-1.5 flex-col-reverse overflow-hidden rounded-full bg-white/20">
          <div
            class="w-full bg-white transition-[height]"
            style="height: {Math.round(((brightness - MIN_BRIGHTNESS) / (MAX_BRIGHTNESS - MIN_BRIGHTNESS)) * 100)}%"
          ></div>
        </div>
      </div>
    </div>
  {/if}

  <!-- Big Central Play Button Overlay when paused -->
  {#if !playing && !activeSkipSegment}
    <div
      class="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black/25 transition-opacity"
      aria-hidden="true"
    >
      <button
        type="button"
        class="pointer-events-auto flex h-16 w-16 items-center justify-center rounded-full bg-primary/90 text-primary-foreground shadow-2xl backdrop-blur transition-transform hover:scale-110 active:scale-95 cursor-pointer"
        onclick={togglePlay}
        aria-label="Play video"
      >
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" class="ml-1 h-8 w-8" aria-hidden="true">
          <path fill-rule="evenodd" d="M4.5 5.653c0-1.427 1.529-2.33 2.779-1.643l11.54 6.347c1.295.712 1.295 2.573 0 3.286L7.28 19.99c-1.25.687-2.779-.217-2.779-1.643V5.653Z" clip-rule="evenodd" />
        </svg>
      </button>
    </div>
  {/if}

  {#if activeSkipSegment}
    <button
      type="button"
      class="absolute bottom-24 right-4 z-20 rounded-md bg-background/90 px-4 py-2 text-sm font-medium shadow hover:bg-background"
      onclick={skipActiveSegment}
    >
      Skip {activeSkipSegment.skip_type === "outro" ? "Outro" : activeSkipSegment.skip_type === "recap" ? "Recap" : "Intro"}
    </button>
  {/if}

  <div
    class="absolute inset-x-0 bottom-0 z-30 transition-opacity {controlsVisible
      ? 'opacity-100'
      : 'pointer-events-none opacity-0'}"
  >
    <PlayerControls
      {playing}
      {currentTime}
      {duration}
      {volume}
      {muted}
      {speed}
      {fullscreen}
      {subtitles}
      {qualities}
      {activeSubtitleLang}
      {activeQuality}
      {canPrev}
      {canNext}
      {title}
      {episodeLabel}
      bind:autoPlay
      bind:autoNext
      onplaytoggle={togglePlay}
      onseek={seekTo}
      onseekrelative={(seconds) => {
        seekBy(seconds);
        showManualSeekFlash(seconds > 0 ? "right" : "left", Math.abs(seconds));
        pokeControls();
      }}
      onvolume={setVolume}
      onmutetoggle={toggleMute}
      onspeed={setSpeed}
      onsubtitle={setSubtitle}
      onquality={setQuality}
      onfullscreen={() => void toggleFullscreen()}
      onpip={() => void togglePip()}
      {onprev}
      {onnext}
      {ontoggledrawer}
    />
  </div>
</div>
