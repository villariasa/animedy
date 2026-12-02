import type { PagesFunction } from "../_lib/types";

export const onRequestGet: PagesFunction = async ({ request }) => {
  const url = new URL(request.url);
  const targetUrl = url.searchParams.get("u");
  if (!targetUrl || !targetUrl.startsWith("http")) {
    return new Response("Invalid or missing player URL", { status: 400 });
  }

  try {
    const referers = [
      "https://lite.aniwaves.tv/",
      "https://aniwaves.si/",
      "https://aniwaves.tv/",
      new URL(targetUrl).origin + "/",
    ];
    let upstreamRes: Response | null = null;
    let lastStatus = 0;

    for (const ref of referers) {
      const res = await fetch(targetUrl, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          Referer: ref,
        },
      });
      lastStatus = res.status;
      if (res.ok) {
        upstreamRes = res;
        break;
      }
    }

    if (!upstreamRes) {
      return new Response(`Failed to load player from upstream provider (${lastStatus})`, {
        status: 502,
      });
    }

    let html = await upstreamRes.text();
    const parsedTarget = new URL(targetUrl);
    const origin = parsedTarget.origin;
    const targetPath = parsedTarget.pathname + parsedTarget.search;

    // 1. Strip external ad network scripts & tracking loaders
    html = html.replace(
      /<script[^>]*src=["'][^"']*(toryfysnab|seedilyspottle|fatihahfinings|statlytic|vitalickitten|llvpn|chatbro|doubleclick|popads|popcash|histats|onclickads|adserver|exoclick|juicyads|propeller|adsterra|clickadu|adcash|monetag|hilltopads|trafficjunky|pagead2|googlesyndication|gtag|googletagmanager|google-analytics|adnxs|realsrv|tsyndicate|coinhive|yadro|vidoomy|adtrue|adreactor|sharethis)[^"']*["'][^>]*>[\s\S]*?<\/script>/gi,
      "",
    );

    // 2. Strip inline scripts calling ad / tracking networks
    html = html.replace(
      /<script[^>]*>[\s\S]*?(toryfysnab|seedilyspottle|fatihahfinings|statlytic|dataset\.zone|llvpn\.com|vitalickitten|onclickads|popads|adsterra|histats|_Hasync|pagead2|googlesyndication|adsbygoogle)[\s\S]*?<\/script>/gi,
      "",
    );

    // 3. Strip ad elements
    html = html.replace(/<ins[^>]*class=["'][^"']*adsbygoogle[^"']*["'][^>]*>[\s\S]*?<\/ins>/gi, "");
    html = html.replace(/<link[^>]*href=["'][^"']*(toryfysnab|histats|seedilyspottle|fatihahfinings|googletagmanager|pagead2)[^"']*["'][^>]*>/gi, "");
    html = html.replace(/<noscript>[\s\S]*?<\/noscript>/gi, "");

    // 4. Strip click-to-load overlays
    html = html.replace(/<div[\s\S]*?id=["']click-to-load-box["'][\s\S]*?<\/div>/gi, "");
    html = html.replace(/<div[^>]*class=["'][^"']*click-to-load-overlay[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, "");

    // 5. Bypass sandbox restrictions on any nested iframes & ensure player-iframe is visible
    html = html.replace(/<iframe([^>]*)>/gi, (_match, attrs: string) => {
      const cleanAttrs = attrs
        .replace(/\ssandbox(?:=["'][^"']*["'])?/gi, "")
        .replace(/class=["']([^"']*)hidden([^"']*)["']/i, 'class="$1$2"')
        .replace(/style=["']([^"']*)display:\s*none;?([^"']*)["']/i, 'style="$1$2"');
      return `<iframe${cleanAttrs}>`;
    });

    // 6. Multi-layer AdBlock, click-trap, fetch/XHR & sandbox-bypass shield
    const isSpaModule = /type=["']module["']/i.test(html);
    if (isSpaModule) {
      html = html.replace(/(src|href)=["']\/assets\//gi, '$1="/api/server2/asset/');
    }
    const baseTag = isSpaModule ? "" : `<base href="${origin}/">`;
    const adBlockShield = `
    ${baseTag}
    <style>
      html, body {
        margin: 0 !important;
        padding: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        overflow: hidden !important;
        background: #000 !important;
      }
      #player-iframe, .player-active-iframe, .embed-responsive, .theatre-player, .player-container, #mg-player {
        width: 100vw !important;
        height: 100vh !important;
        max-width: 100vw !important;
        max-height: 100vh !important;
        border: none !important;
        background: #000 !important;
      }
    </style>
    <script>
      (function() {
        var TARGET_ORIGIN = ${JSON.stringify(origin)};
        var TARGET_PATH = ${JSON.stringify(targetPath)};
        try {
          history.replaceState(null, '', TARGET_PATH);
        } catch(e) {}
        try {
          Object.defineProperty(document, 'referrer', {
            get: function() { return 'https://aniwaves.tv/'; },
            configurable: true
          });
        } catch(e) {}

        var dummyWin = {
          closed: false,
          close: function() { this.closed = true; },
          focus: function() {},
          blur: function() {},
          postMessage: function() {},
          location: { href: '', replace: function() {}, assign: function() {} },
          document: { write: function() {}, close: function() {}, open: function() {} }
        };
        window.open = function() { return dummyWin; };
        try { Object.freeze(window.open); } catch(e) {}
        window.alert = function() { return null; };
        window.confirm = function() { return true; };
        window.prompt = function() { return null; };

        window.canRunAds = true;
        window.adblock = false;
        window.isAdblock = false;
        window.adblockEnabled = false;
        window.hasAdBlock = false;
        window.adsbygoogle = { push: function() {} };

        var adPattern = /(toryfysnab|seedilyspottle|fatihahfinings|statlytic|vitalickitten|llvpn|chatbro|popads|popcash|onclickads|adsterra|exoclick|juicyads|propeller|clickadu|adcash|monetag|hilltopads|trafficjunky|doubleclick|adnxs|realsrv|tsyndicate|pagead2|adsbygoogle)/i;
        function isAdUrl(u) { return typeof u === 'string' && adPattern.test(u); }

        function interceptClickHijack(e) {
          if (!e) return;
          if (e.isTrusted === false) {
            e.preventDefault();
            e.stopImmediatePropagation();
            return;
          }
          var target = e.target;
          if (!target || !target.closest) return;
          var link = target.closest('a');
          if (link) {
            var href = (link.getAttribute('href') || '').trim();
            if (isAdUrl(href) || link.getAttribute('target') === '_blank') {
              e.preventDefault();
              e.stopImmediatePropagation();
            }
          }
        }
        window.addEventListener('click', interceptClickHijack, true);
        window.addEventListener('mousedown', interceptClickHijack, true);
        window.addEventListener('pointerdown', interceptClickHijack, true);

        function rewriteToProxy(u) {
          if (typeof u !== 'string') return u;
          if (u.indexOf('/api/server2/') !== -1) return u;
          if (u.indexOf('/api/') === 0) {
            return '/api/server2/proxy?u=' + encodeURIComponent(TARGET_ORIGIN + u);
          }
          if (u.indexOf(TARGET_ORIGIN + '/api/') === 0) {
            return '/api/server2/proxy?u=' + encodeURIComponent(u);
          }
          if (u.indexOf(location.origin + '/api/') === 0) {
            var rel = u.slice(location.origin.length);
            return '/api/server2/proxy?u=' + encodeURIComponent(TARGET_ORIGIN + rel);
          }
          return u;
        }

        function scrubDomain(str) {
          if (typeof str !== 'string') return str;
          return str
            .replace(/animedy\\.villarias\\.dev/gi, 'aniwaves.tv')
            .replace(/[a-z0-9-]+\\.animedy\\.pages\\.dev/gi, 'aniwaves.tv');
        }

        if (window.fetch) {
          var origFetch = window.fetch;
          window.fetch = function(input, init) {
            var u = typeof input === 'string' ? input : (input && input.url) || '';
            if (isAdUrl(u)) return Promise.resolve(new Response('', { status: 200 }));
            var proxied = rewriteToProxy(u);
            if (proxied !== u) {
              var nextInit = init ? Object.assign({}, init) : {};
              if (typeof nextInit.body === 'string') nextInit.body = scrubDomain(nextInit.body);
              return origFetch.call(this, proxied, nextInit);
            }
            return origFetch.apply(this, arguments);
          };
        }
        if (window.XMLHttpRequest) {
          var origOpen = XMLHttpRequest.prototype.open;
          XMLHttpRequest.prototype.open = function(method, url) {
            if (isAdUrl(url)) { this._blockedAd = true; return; }
            var proxied = rewriteToProxy(url);
            var args = Array.prototype.slice.call(arguments);
            args[1] = proxied;
            return origOpen.apply(this, args);
          };
          var origSend = XMLHttpRequest.prototype.send;
          XMLHttpRequest.prototype.send = function(body) {
            if (this._blockedAd) return;
            if (typeof body === 'string') {
              return origSend.call(this, scrubDomain(body));
            }
            return origSend.apply(this, arguments);
          };
        }
      })();
    </script>`;

    html = html.includes("<head>") ? html.replace("<head>", `<head>${adBlockShield}`) : adBlockShield + html;

    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
      },
    });
  } catch {
    return new Response("Internal Server Error loading player", { status: 500 });
  }
};
