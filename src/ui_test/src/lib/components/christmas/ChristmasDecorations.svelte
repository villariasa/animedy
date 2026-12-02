<script lang="ts">
  import { seasonal } from "$lib/stores/seasonal.svelte";
  import { router } from "$lib/router.svelte";
  import StringLights from "./StringLights.svelte";
  import CornerPineBranches from "./CornerPineBranches.svelte";
  import BottomSnowDrift from "./BottomSnowDrift.svelte";

  // When on the watch route, suppress decorations
  // to keep the video playback area 100% pristine and unaffected.
  const isWatchPage = $derived(router.current.name === "watch");
</script>

{#if seasonal.isActive && !isWatchPage}
  <!-- Bottom snow drift, top edge string lights, and corner pine branches -->
  <BottomSnowDrift />
  <StringLights />
  <CornerPineBranches />
{/if}
