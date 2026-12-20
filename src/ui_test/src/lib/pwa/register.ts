/** Register the hand-rolled service worker (production builds only —
 * caching the Vite dev server breaks HMR). */
export function registerServiceWorker(): void {
  if (import.meta.env.PROD && "serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register("/sw.js")
        .then((reg) => reg.update().catch(() => undefined))
        .catch((err: unknown) => {
          console.error("Service worker registration failed:", err);
        });
    });
  }
}

/** When launched as an installed desktop PWA in standalone mode (browsers that
 * ignore manifest `display: "fullscreen"` on desktop), enter fullscreen on
 * launch or on the first user gesture so the browser title bar is hidden. */
export function enablePwaAutoFullscreen(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const isStandalone =
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (!isStandalone) return;

  let attempted = false;
  const enterFullscreen = () => {
    if (attempted) return;
    attempted = true;
    window.removeEventListener("pointerdown", enterFullscreen);
    window.removeEventListener("keydown", enterFullscreen);
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      void document.documentElement.requestFullscreen().catch(() => undefined);
    }
  };

  // Try immediately on load (succeeds in environments that permit it);
  // otherwise fall back to the first user gesture without trapping Esc exits.
  if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
    document.documentElement
      .requestFullscreen()
      .then(() => {
        attempted = true;
        window.removeEventListener("pointerdown", enterFullscreen);
        window.removeEventListener("keydown", enterFullscreen);
      })
      .catch(() => {
        window.addEventListener("pointerdown", enterFullscreen, { once: true, passive: true });
        window.addEventListener("keydown", enterFullscreen, { once: true, passive: true });
      });
  }
}
