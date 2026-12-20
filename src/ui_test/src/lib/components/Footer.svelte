<script lang="ts">
  import { router } from "$lib/router.svelte";
  import { feedbackModal } from "$lib/stores/feedbackModal.svelte";

  type InfoTab = "faq" | "terms" | "privacy" | "updates" | "community";

  let activeTab = $state<InfoTab | null>(null);
  let email = $state("");
  let subscribeMessage = $state<string | null>(null);
  let subscribeError = $state<string | null>(null);

  function goTop(path: string): void {
    router.go(path);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function handleSubscribe(e: SubmitEvent): void {
    e.preventDefault();
    subscribeError = null;
    subscribeMessage = null;
    const trimmed = email.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      subscribeError = "Please enter a valid email address.";
      return;
    }
    try {
      localStorage.setItem("animedy_updates_email", trimmed);
    } catch {
      // ignore storage errors
    }
    email = "";
    subscribeMessage = "Subscribed! You're on the list for Animedy updates.";
  }

  const TAB_TITLES: Record<InfoTab, string> = {
    faq: "Frequently Asked Questions",
    terms: "Terms of Service",
    privacy: "Privacy Policy",
    updates: "Latest Animedy Updates",
    community: "Animedy Community",
  };
</script>

<div class="snow-ridge">
<footer class="relative overflow-hidden border-t border-white/10 bg-[#0b0a10] text-slate-300 frost-corners">
  <!-- Subtle purple corner accents -->
  <div
    class="pointer-events-none absolute -top-24 -left-24 h-64 w-64 rounded-full bg-primary/15 blur-3xl"
    aria-hidden="true"
  ></div>
  <div
    class="pointer-events-none absolute -bottom-24 -right-24 h-64 w-64 rounded-full bg-primary/15 blur-3xl"
    aria-hidden="true"
  ></div>

  <div class="relative mx-auto max-w-[1480px] px-4 sm:px-6 lg:px-8 py-10">
    <div class="grid grid-cols-1 gap-8 sm:grid-cols-2 lg:grid-cols-12">
      <!-- Brand -->
      <div class="lg:col-span-3 flex flex-col gap-3">
        <button
          type="button"
          onclick={() => goTop("/")}
          class="w-fit text-left text-2xl font-black tracking-tight transition-opacity hover:opacity-90"
        >
          <span class="text-primary">ani</span><span class="text-white">medy</span>
        </button>
        <p class="text-xs leading-relaxed text-slate-400">
          Watch anime, anytime, anywhere.<br />
          Ad-free. Smooth. Forever.
        </p>
      </div>

      <!-- Explore -->
      <div class="lg:col-span-2 lg:border-l lg:border-white/10 lg:pl-6">
        <h3 class="text-xs font-bold tracking-wide text-white">Explore</h3>
        <ul class="mt-3 space-y-2 text-xs text-slate-400">
          <li>
            <button type="button" onclick={() => goTop("/")} class="transition-colors hover:text-white">
              Home
            </button>
          </li>
          <li>
            <button type="button" onclick={() => goTop("/mylist")} class="transition-colors hover:text-white">
              Anime List
            </button>
          </li>
          <li>
            <button type="button" onclick={() => goTop("/seasonal")} class="transition-colors hover:text-white">
              Seasonal
            </button>
          </li>
          <li>
            <button
              type="button"
              onclick={() => (feedbackModal.open = true)}
              class="transition-colors hover:text-white"
            >
              Request Anime
            </button>
          </li>
        </ul>
      </div>

      <!-- About -->
      <div class="lg:col-span-2 lg:border-l lg:border-white/10 lg:pl-6">
        <h3 class="text-xs font-bold tracking-wide text-white">About</h3>
        <ul class="mt-3 space-y-2 text-xs text-slate-400">
          <li>
            <button type="button" onclick={() => (activeTab = "faq")} class="transition-colors hover:text-white">
              FAQ
            </button>
          </li>
          <li>
            <button type="button" onclick={() => (activeTab = "terms")} class="transition-colors hover:text-white">
              Terms of Service
            </button>
          </li>
          <li>
            <button type="button" onclick={() => (activeTab = "privacy")} class="transition-colors hover:text-white">
              Privacy Policy
            </button>
          </li>
          <li>
            <button
              type="button"
              onclick={() => (feedbackModal.open = true)}
              class="transition-colors hover:text-white"
            >
              Contact Us
            </button>
          </li>
        </ul>
      </div>

      <!-- Follow Us -->
      <div class="lg:col-span-2 lg:border-l lg:border-white/10 lg:pl-6">
        <h3 class="text-xs font-bold tracking-wide text-white">Follow Us</h3>
        <div class="mt-3 flex items-center gap-2.5">
          <button
            type="button"
            onclick={() => (activeTab = "community")}
            title="Discord Community"
            aria-label="Discord Community"
            class="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-slate-300 transition-colors hover:border-primary/50 hover:bg-primary/20 hover:text-white"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" class="h-4 w-4">
              <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028ZM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418Zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418Z" />
            </svg>
          </button>
          <a
            href="https://www.youtube.com/@Animidy"
            target="_blank"
            rel="noopener noreferrer"
            title="Animedy YouTube"
            aria-label="Animedy YouTube"
            class="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-slate-300 transition-colors hover:border-primary/50 hover:bg-primary/20 hover:text-white"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" class="h-4 w-4">
              <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814ZM9.545 15.568V8.432L15.818 12l-6.273 3.568Z" />
            </svg>
          </a>
          <button
            type="button"
            onclick={() => (activeTab = "community")}
            title="Announcements & X"
            aria-label="Announcements and X"
            class="flex h-9 w-9 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-slate-300 transition-colors hover:border-primary/50 hover:bg-primary/20 hover:text-white"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" class="h-4 w-4">
              <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117Z" />
            </svg>
          </button>
        </div>
      </div>

      <!-- Stay Updated -->
      <div class="lg:col-span-3 lg:border-l lg:border-white/10 lg:pl-6">
        <h3 class="text-xs font-bold tracking-wide text-white">Stay Updated</h3>
        <p class="mt-2 text-xs text-slate-400">Get the latest anime updates.</p>
        <form onsubmit={handleSubscribe} class="mt-3 flex items-center gap-2">
          <input
            type="email"
            bind:value={email}
            placeholder="Your email address"
            class="h-9 min-w-0 flex-1 rounded-lg border border-white/10 bg-white/5 px-3 text-xs text-white placeholder:text-slate-500 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
          />
          <button
            type="submit"
            aria-label="Subscribe for updates"
            class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-md transition-colors hover:bg-primary/90"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="h-4 w-4">
              <path d="M3.105 2.288a.75.75 0 0 0-.826.95l1.414 4.926A1.5 1.5 0 0 0 5.135 9.25h6.115a.75.75 0 0 1 0 1.5H5.135a1.5 1.5 0 0 0-1.442 1.086l-1.414 4.926a.75.75 0 0 0 .826.95 28.897 28.897 0 0 0 15.293-7.155.75.75 0 0 0 0-1.114A28.897 28.897 0 0 0 3.105 2.288Z" />
            </svg>
          </button>
        </form>
        {#if subscribeError}
          <p class="mt-1.5 text-[11px] text-rose-400">{subscribeError}</p>
        {:else if subscribeMessage}
          <p class="mt-1.5 text-[11px] text-emerald-400">{subscribeMessage}</p>
        {/if}
      </div>
    </div>

    <!-- Bottom copyright bar -->
    <div class="mt-8 flex flex-col items-center justify-between gap-3 border-t border-white/10 pt-5 text-[11px] text-slate-500 sm:flex-row">
      <p>
        © 2026 <span class="font-semibold text-primary">Animedy</span>. All rights reserved.
      </p>
      <div class="flex items-center gap-2">
        <button type="button" onclick={() => goTop("/seasonal")} class="transition-colors hover:text-slate-300">
          Anime
        </button>
        <span>•</span>
        <button type="button" onclick={() => (activeTab = "updates")} class="transition-colors hover:text-slate-300">
          Updates
        </button>
        <span>•</span>
        <button type="button" onclick={() => (activeTab = "community")} class="transition-colors hover:text-slate-300">
          Community
        </button>
      </div>
    </div>
  </div>
</footer>
</div>

{#if activeTab}
  <div
    class="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 p-4"
    role="dialog"
    aria-modal="true"
    aria-label={TAB_TITLES[activeTab]}
  >
    <div class="w-full max-w-lg rounded-2xl border border-white/15 bg-[#12101a] p-6 text-slate-200 shadow-2xl">
      <div class="flex items-center justify-between border-b border-white/10 pb-3">
        <h2 class="text-base font-bold text-white">{TAB_TITLES[activeTab]}</h2>
        <button
          type="button"
          onclick={() => (activeTab = null)}
          class="rounded-lg px-2.5 py-1 text-xs font-semibold text-slate-400 hover:bg-white/10 hover:text-white"
        >
          Close
        </button>
      </div>

      <div class="mt-4 max-h-[60vh] space-y-3 overflow-y-auto pr-1 text-xs leading-relaxed text-slate-300">
        {#if activeTab === "faq"}
          <div>
            <p class="font-semibold text-white">Is Animedy really ad-free?</p>
            <p class="mt-1 text-slate-400">Yes. Animedy does not run pop-up ads or banner ads. Built-in server wrappers also strip third-party ad scripts.</p>
          </div>
          <div>
            <p class="font-semibold text-white">What if an episode keeps loading?</p>
            <p class="mt-1 text-slate-400">Animedy automatically switches to a backup server if the current server stalls, or you can manually pick Server 1–4 below the player.</p>
          </div>
          <div>
            <p class="font-semibold text-white">How do Watch History &amp; My List work?</p>
            <p class="mt-1 text-slate-400">Your progress and lists are saved locally in your browser and sync to your account when signed in.</p>
          </div>
        {:else if activeTab === "terms"}
          <p>Animedy is a discovery and streaming index interface. This site does not store any video files on its own servers; streams are provided by non-affiliated third-party sources.</p>
          <p>By using Animedy, you agree to use the service for personal, non-commercial viewing and to respect applicable content laws in your region.</p>
        {:else if activeTab === "privacy"}
          <p>We respect your privacy. Animedy stores watch history, preferences, and list data locally in your browser (and in your account if you choose to register).</p>
          <p>We do not sell personal data or run third-party ad trackers. Built-in client-side security protects sign-in and feedback endpoints from abuse.</p>
        {:else if activeTab === "updates"}
          <div class="rounded-xl border border-white/10 bg-white/5 p-3">
            <p class="font-semibold text-primary">Auto-Fallback &amp; Desktop Buffering</p>
            <p class="mt-1 text-slate-400">Added automatic backup server switching when a stream stalls, 2-minute desktop HLS pre-buffering, and next-episode preloading.</p>
          </div>
          <div class="rounded-xl border border-white/10 bg-white/5 p-3">
            <p class="font-semibold text-primary">Smooth Scrolling Performance</p>
            <p class="mt-1 text-slate-400">Optimized card rendering and seasonal decorations for smoother scrolling across desktop and mobile.</p>
          </div>
        {:else if activeTab === "community"}
          <p>Join fellow anime fans in the built-in Global Chat (bottom-right bubble) to discuss episodes, share recommendations, and report broken streams.</p>
          <p class="text-slate-400">Want to suggest a feature or request a missing anime? Use the button below to message the team directly.</p>
          <button
            type="button"
            onclick={() => {
              activeTab = null;
              feedbackModal.open = true;
            }}
            class="mt-2 inline-flex items-center rounded-lg bg-primary px-3.5 py-2 text-xs font-bold text-primary-foreground hover:bg-primary/90"
          >
            Open Feedback &amp; Requests
          </button>
        {/if}
      </div>
    </div>
  </div>
{/if}
