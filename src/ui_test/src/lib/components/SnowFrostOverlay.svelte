<script lang="ts">
  interface Flake {
    x: number;
    y: number;
    r: number;
    vy: number;
    vx: number;
    alpha: number;
    phase: number;
  }

  let canvas = $state<HTMLCanvasElement | null>(null);

  $effect(() => {
    const el = canvas;
    if (!el) return;

    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) return;

    const ctx = el.getContext("2d");
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let flakes: Flake[] = [];
    let rafId = 0;
    let lastTime = performance.now();

    function spawnFlake(randomY: boolean): Flake {
      const depth = Math.random();
      return {
        x: Math.random() * width,
        y: randomY ? Math.random() * height : -8,
        r: 0.9 + depth * 1.6,
        vy: 14 + depth * 26,
        vx: (Math.random() - 0.5) * 10,
        alpha: 0.25 + depth * 0.65,
        phase: Math.random() * Math.PI * 2,
      };
    }

    function resize(): void {
      if (!el) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      el.width = Math.floor(width * dpr);
      el.height = Math.floor(height * dpr);
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Keep particle density light & crisp like subtle falling snow dots.
      const targetCount = Math.min(95, Math.max(36, Math.floor((width * height) / 22000)));
      if (flakes.length < targetCount) {
        while (flakes.length < targetCount) {
          flakes.push(spawnFlake(true));
        }
      } else if (flakes.length > targetCount) {
        flakes = flakes.slice(0, targetCount);
      }
    }

    function tick(now: number): void {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      if (!document.hidden && ctx) {
        ctx.clearRect(0, 0, width, height);
        for (let i = 0; i < flakes.length; i++) {
          const f = flakes[i];
          f.phase += dt * 0.9;
          f.y += f.vy * dt;
          f.x += (f.vx + Math.sin(f.phase) * 7) * dt;

          if (f.y > height + 8) {
            flakes[i] = spawnFlake(false);
            continue;
          }
          if (f.x < -8) f.x = width + 8;
          else if (f.x > width + 8) f.x = -8;

          ctx.beginPath();
          ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(235, 244, 255, ${f.alpha.toFixed(3)})`;
          ctx.fill();
        }
      }

      rafId = requestAnimationFrame(tick);
    }

    resize();
    window.addEventListener("resize", resize);
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
    };
  });
</script>

<canvas
  bind:this={canvas}
  class="pointer-events-none fixed inset-0 z-30 h-full w-full"
  aria-hidden="true"
></canvas>
