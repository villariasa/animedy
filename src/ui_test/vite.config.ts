import { defineConfig, type Plugin } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

const BACKEND_PORT = process.env.BACKEND_PORT ?? process.env.PORT ?? "3000";

function inlineCssPlugin(): Plugin {
  return {
    name: "inline-css",
    enforce: "post",
    apply: "build",
    generateBundle(_opts, bundle) {
      const htmlAsset = bundle["index.html"];
      if (!htmlAsset || htmlAsset.type !== "asset") return;
      let html = String(htmlAsset.source);
      for (const [fileName, chunk] of Object.entries(bundle)) {
        if (fileName.endsWith(".css") && chunk.type === "asset") {
          const css = String(chunk.source);
          const linkRe = new RegExp(
            `<link[^>]*rel=["']stylesheet["'][^>]*href=["']/?${fileName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'][^>]*>`,
            "gi",
          );
          if (linkRe.test(html)) {
            html = html.replace(linkRe, () => `<style>${css}</style>`);
            delete bundle[fileName];
          }
        }
      }
      htmlAsset.source = html;
    },
  };
}

export default defineConfig({
  plugins: [tailwindcss(), svelte(), inlineCssPlugin()],
  resolve: {
    alias: {
      $lib: fileURLToPath(new URL("./src/lib", import.meta.url))
    }
  },
  build: {
    // No source maps in the shipped build — without them, DevTools can only
    // show the minified/mangled bundle, not original filenames or source.
    sourcemap: false,
    minify: "terser",
    terserOptions: {
      compress: {
        passes: 2,
        drop_console: true,
        drop_debugger: true
      },
      mangle: {
        toplevel: true
      },
      format: {
        comments: false
      }
    }
  },
  server: {
    port: 5173,
    proxy: {
      "/api": `http://localhost:${BACKEND_PORT}`,
      "/docs": `http://localhost:${BACKEND_PORT}`
    }
  }
});
