import { mount } from "svelte";
import "./app.css";
import App from "./App.svelte";
import { registerServiceWorker, enablePwaAutoFullscreen } from "$lib/pwa/register";
import { installInspectGuard } from "$lib/security/inspectGuard";

registerServiceWorker();
enablePwaAutoFullscreen();

// Production only — never gets in the way of local dev/debugging.
if (import.meta.env.PROD) {
  installInspectGuard();

  // If the CSS stylesheet was blocked (e.g. Cloudflare 403 challenge on /assets/*.css
  // while index.html came from cache), trigger one top-level reload so the browser
  // can refresh its clearance cookie instead of rendering unstyled SVGs.
  window.addEventListener("load", () => {
    const hasStyles = Array.from(document.styleSheets).some((s) => {
      try {
        return s.cssRules.length > 0;
      } catch {
        return true;
      }
    });
    if (!hasStyles && !sessionStorage.getItem("animedy_css_retry")) {
      sessionStorage.setItem("animedy_css_retry", "1");
      window.location.reload();
    } else if (hasStyles) {
      sessionStorage.removeItem("animedy_css_retry");
    }
  });
}

const target = document.getElementById("app");
if (target === null) {
  throw new Error("Missing #app mount element");
}

export default mount(App, { target });
