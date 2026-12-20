<script lang="ts">
  import AnimeDetail from "$lib/pages/AnimeDetail.svelte";
  import Home from "$lib/pages/Home.svelte";
  import History from "$lib/pages/History.svelte";
  import Favorites from "$lib/pages/Favorites.svelte";
  import MyList from "$lib/pages/MyList.svelte";
  import Stats from "$lib/pages/Stats.svelte";
  import HeaderSearch from "$lib/components/HeaderSearch.svelte";
  import { likes } from "$lib/stores/likes.svelte";
  import { watchStatusStore } from "$lib/stores/watchStatus.svelte";
  import Placeholder from "$lib/pages/Placeholder.svelte";
  import Settings from "$lib/pages/Settings.svelte";
  import Watch from "$lib/pages/Watch.svelte";
  import UndoSnackbar from "$lib/components/UndoSnackbar.svelte";
  import NewEpisodeNotifier from "$lib/components/NewEpisodeNotifier.svelte";
  import DiscoveryNotifier from "$lib/components/DiscoveryNotifier.svelte";
  import NotificationPrompt from "$lib/components/NotificationPrompt.svelte";
  import AmbientBackground from "$lib/components/AmbientBackground.svelte";
  import SnowFrostOverlay from "$lib/components/SnowFrostOverlay.svelte";
  import MobileNavDrawer from "$lib/components/MobileNavDrawer.svelte";
  import NotificationBell from "$lib/components/NotificationBell.svelte";
  import MoreMenu from "$lib/components/MoreMenu.svelte";
  import { router } from "$lib/router.svelte";
  import { homeReset } from "$lib/stores/homeReset.svelte";
  import SignIn from "$lib/pages/SignIn.svelte";
  import SignUp from "$lib/pages/SignUp.svelte";
  import ForgotPassword from "$lib/pages/ForgotPassword.svelte";
  import Seasonal from "$lib/pages/Seasonal.svelte";
  import type { AnimeSeason } from "$lib/api/types";
  import Admin from "$lib/pages/Admin.svelte";
  import AccountPrompt from "$lib/components/AccountPrompt.svelte";
  import GlobalChat from "$lib/components/GlobalChat.svelte";
  import FeedbackModal from "$lib/components/FeedbackModal.svelte";
  import Footer from "$lib/components/Footer.svelte";
  import { feedbackModal } from "$lib/stores/feedbackModal.svelte";
  import { auth } from "$lib/stores/auth.svelte";
  import { presence } from "$lib/sync/presence.svelte";
  import { syncProgress } from "$lib/sync/migrate.svelte";

  let isSearchActive = $state(false);
  let isMobileMenuOpen = $state(false);
  let isPwaStandalone = $state(false);
  let isDocFullscreen = $state(false);

  $effect(() => {
    if (typeof window === "undefined") return;
    isPwaStandalone =
      window.matchMedia?.("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    isDocFullscreen = Boolean(document.fullscreenElement);
    const onFsChange = () => {
      isDocFullscreen = Boolean(document.fullscreenElement);
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  });

  function enterPwaFullscreen(): void {
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
  }

  // Presence heartbeat (guests included) + token revalidation on startup.
  // Signed-in: also merge episode progress with the cloud so watching on
  // another device shows up here without re-logging in.
  $effect(() => {
    presence.start();
    void auth.refresh().then(() => {
      if (auth.isLoggedIn) {
        void syncProgress().catch(() => undefined);
      }
    });
  });

  function goHome(): void {
    router.go("/");
    homeReset.trigger();
  }
</script>

<div class="dark flex min-h-dvh flex-col bg-background text-foreground">
  <AmbientBackground />
  <SnowFrostOverlay />
  <MobileNavDrawer bind:isOpen={isMobileMenuOpen} />
  <header class="sticky top-0 z-40 flex items-center justify-between gap-2 sm:gap-4 border-b border-border/80 bg-background/95 px-3 sm:px-6 py-2.5 backdrop-blur-md">
    <!-- Logo & Home icon (hidden on mobile when search is actively expanded) -->
    <div class="items-center gap-1.5 sm:gap-2 shrink-0 {isSearchActive ? 'hidden sm:flex' : 'flex'}">
      <!-- Desktop-only Home icon -->
      <a
        href="#/"
        onclick={(e) => { e.preventDefault(); goHome(); }}
        class="hidden sm:flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground transition-all hover:bg-accent hover:text-primary active:scale-95 {router.current.name === 'home' ? 'bg-primary/10 text-primary' : ''}"
        title="Home"
        aria-label="Home"
      >
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="h-5 w-5">
          <path fill-rule="evenodd" d="M9.293 2.293a1 1 0 0 1 1.414 0l7 7A1 1 0 0 1 17 11h-1v6a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1v-3a1 1 0 0 0-1-1H9a1 1 0 0 0-1 1v3a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-6H3a1 1 0 0 1-.707-1.707l7-7Z" clip-rule="evenodd" />
        </svg>
      </a>
      <a
        href="#/"
        onclick={(e) => { e.preventDefault(); goHome(); }}
        class="transition-opacity hover:opacity-90 flex items-center relative"
      >
        <img src="/icons/logo-small.png" alt="Animedy" class="h-7 w-auto sm:h-8" />
      </a>
    </div>

    <!-- Header Search with instant suggest dropdown -->
    <div class="{isSearchActive ? 'flex-1 max-w-none mx-0 w-full' : 'ml-auto sm:ml-0 sm:flex-1 sm:max-w-md sm:mx-6 sm:min-w-0 mr-1 sm:mr-0'}">
      <HeaderSearch bind:isSearchActive />
    </div>

    <!-- Notification bell — mobile only here; on desktop it lives grouped
         with Liked/My List in the nav cluster below. -->
    {#if !isSearchActive}
      <div class="sm:hidden">
        <NotificationBell />
      </div>
    {/if}

    <!-- Mobile-only Sign in shortcut for guests, beside the bell -->
    {#if !isSearchActive && !auth.isLoggedIn}
      <a
        href="#/signin"
        class="sm:hidden inline-flex shrink-0 items-center rounded-lg bg-primary px-2.5 py-1.5 text-xs font-semibold text-primary-foreground shadow-sm transition-all hover:opacity-90 active:scale-95"
      >
        Sign in
      </a>
    {/if}

    <!-- Mobile-only menu button (right side): the signed-in user's avatar,
         or the hamburger for guests. Opens the nav drawer either way. -->
    {#if !isSearchActive}
      <button
        type="button"
        onclick={() => (isMobileMenuOpen = true)}
        class="flex h-8 w-8 sm:hidden items-center justify-center rounded-full {auth.isLoggedIn ? '' : 'rounded-lg bg-card/80 border border-border/70'} text-foreground shadow-sm transition-all hover:bg-accent active:scale-95 shrink-0"
        title={auth.isLoggedIn ? auth.user?.username : "Open navigation menu"}
        aria-label="Open navigation menu"
      >
        {#if auth.isLoggedIn}
          {#if auth.user?.avatar_url}
            <img
              src={auth.user.avatar_url}
              alt={auth.user.username}
              class="h-8 w-8 rounded-full border border-border/70 object-cover"
            />
          {:else}
            <span class="flex h-8 w-8 items-center justify-center rounded-full bg-primary/15 text-xs font-bold uppercase text-primary ring-1 ring-border/70">
              {auth.user?.username.slice(0, 1)}
            </span>
          {/if}
        {:else}
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor" class="h-4 w-4">
            <path stroke-linecap="round" stroke-linejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5" />
          </svg>
        {/if}
      </button>
    {/if}

    <!-- Main Navigation (desktop only; on mobile these are in the mobile menu drawer).
         Liked, My List, and Notifications are grouped as one cluster since
         they're all "things that update" — History/Stats/Settings collapse
         into the More menu to keep the bar from feeling cluttered. -->
    <nav class="hidden sm:flex items-center gap-0.5 sm:gap-1 text-sm shrink-0" aria-label="Main">
      <a
        href="#/seasonal"
        class="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 transition-colors hover:bg-accent {router.current.name === 'seasonal' ? 'bg-primary/10 text-primary font-medium' : ''}"
        title="Browse by season"
        aria-label="Browse by season"
      >
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="h-4 w-4 text-emerald-400 shrink-0">
          <path fill-rule="evenodd" d="M5.75 2a.75.75 0 0 1 .75.75V4h7V2.75a.75.75 0 0 1 1.5 0V4h.25A2.75 2.75 0 0 1 18 6.75v8.5A2.75 2.75 0 0 1 15.25 18H4.75A2.75 2.75 0 0 1 2 15.25v-8.5A2.75 2.75 0 0 1 4.75 4H5V2.75A.75.75 0 0 1 5.75 2Zm-1 5.5c-.69 0-1.25.56-1.25 1.25v6.5c0 .69.56 1.25 1.25 1.25h10.5c.69 0 1.25-.56 1.25-1.25v-6.5c0-.69-.56-1.25-1.25-1.25H4.75Z" clip-rule="evenodd" />
        </svg>
        <span class="hidden sm:inline">Seasonal</span>
      </a>

      <a
        href="#/favorites"
        class="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 transition-colors hover:bg-accent {router.current.name === 'favorites' ? 'bg-primary/10 text-primary font-medium' : ''}"
        title="Liked anime"
        aria-label="Liked anime"
      >
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="h-4 w-4 text-rose-500 shrink-0">
          <path d="m9.653 16.915-.005-.003-.019-.01a20.759 20.759 0 0 1-1.16-1.107 20.373 20.373 0 0 1-3.69-4.836A7.472 7.472 0 0 1 4 7.5C4 4.462 6.462 2 9.5 2a5.498 5.498 0 0 1 4.298 2.043A5.498 5.498 0 0 1 18.5 7.5c0 1.258-.337 2.44-.925 3.46a20.373 20.373 0 0 1-3.69 4.836 20.758 20.758 0 0 1-1.16 1.107l-.02.01-.005.003h-.002a.75.75 0 0 1-.698 0l-.002-.003Z" />
        </svg>
        <span class="hidden sm:inline">Liked</span>
        {#if likes.count > 0}
          <span class="rounded-full bg-rose-500/20 px-1.5 py-0.2 text-[10px] font-bold text-rose-400">
            {likes.count}
          </span>
        {/if}
      </a>

      <a
        href="#/mylist"
        class="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 transition-colors hover:bg-accent {router.current.name === 'mylist' ? 'bg-primary/10 text-primary font-medium' : ''}"
        title="My List"
        aria-label="My List"
      >
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" class="h-4 w-4 text-primary shrink-0">
          <path fill-rule="evenodd" d="M4 4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v14l-6-3-6 3V4Z" clip-rule="evenodd" />
        </svg>
        <span class="hidden sm:inline">My List</span>
        {#if watchStatusStore.count > 0}
          <span class="rounded-full bg-primary/20 px-1.5 py-0.2 text-[10px] font-bold text-primary">
            {watchStatusStore.count}
          </span>
        {/if}
      </a>

      <NotificationBell />

      <!-- Sign in / Sign up — only for signed-out visitors (signed-in users
           get their avatar menu instead) -->
      {#if !auth.isLoggedIn}
        <a
          href="#/signin"
          class="inline-flex items-center rounded-md px-2.5 py-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground {router.current.name === 'signin' ? 'bg-primary/10 text-primary font-medium' : ''}"
        >
          Sign in
        </a>
        <a
          href="#/signup"
          class="inline-flex items-center rounded-lg bg-primary px-3 py-1.5 font-medium text-primary-foreground shadow-sm transition-all hover:opacity-90 active:scale-95"
        >
          Sign up
        </a>
      {/if}

      <span class="mx-1 h-5 w-px shrink-0 bg-border/70"></span>

      {#if isPwaStandalone && !isDocFullscreen}
        <button
          type="button"
          onclick={enterPwaFullscreen}
          class="inline-flex items-center justify-center rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
          title="Enter Fullscreen"
          aria-label="Enter Fullscreen"
        >
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" class="h-4 w-4">
            <path stroke-linecap="round" stroke-linejoin="round" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15" />
          </svg>
        </button>
      {/if}

      <MoreMenu />
    </nav>
  </header>

  <main
    class="mx-auto w-full flex-1 {router.current.name === 'watch'
      ? 'max-w-none px-0 py-0 sm:py-4'
      : 'max-w-[1480px] sm:max-w-none px-4 sm:px-0 py-8'}"
  >
    {#if router.current.name === "home"}
      <Home />
    {:else if router.current.name === "anime"}
      <AnimeDetail animeId={router.current.animeId} />
    {:else if router.current.name === "watch"}
      <Watch animeId={router.current.animeId} episodeId={router.current.episodeId} />
    {:else if router.current.name === "favorites"}
      <Favorites />
    {:else if router.current.name === "mylist"}
      <MyList />
    {:else if router.current.name === "history"}
      <History />
    {:else if router.current.name === "stats"}
      <Stats />
    {:else if router.current.name === "settings"}
      <Settings />
    {:else if router.current.name === "signin"}
      <SignIn />
    {:else if router.current.name === "signup"}
      <SignUp />
    {:else if router.current.name === "forgot"}
      <ForgotPassword />
    {:else if router.current.name === "seasonal"}
      {#key `${router.current.season ?? ""}-${router.current.year ?? ""}`}
        <Seasonal season={router.current.season as AnimeSeason | undefined} year={router.current.year} />
      {/key}
    {:else if router.current.name === "admin"}
      <Admin />
    {:else}
      <Placeholder title="Not found" task="a future task" />
    {/if}
  </main>

  <!-- Footer — hidden on the watch page to keep the player area clean. -->
  {#if router.current.name !== "watch"}
    <Footer />
  {/if}

  <UndoSnackbar />
  <AccountPrompt />
  <GlobalChat />
  <FeedbackModal bind:isOpen={feedbackModal.open} />
  <NotificationPrompt />
  <NewEpisodeNotifier />
  <DiscoveryNotifier />
</div>
