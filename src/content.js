/**
 * Toast renderer.
 *
 * All the network work lives in the service worker; this script only exists to
 * give the user feedback on the page they are already looking at.
 *
 * It may be injected twice (declaratively at page load, then again by the
 * service worker as a fallback), so it must be idempotent.
 */
(() => {
  const HOST_ID = "lichess-export-toast-host";
  const VISIBLE_MS = 4000;
  const FADE_MS = 300;

  if (window.__lichessExportToastReady) return;
  window.__lichessExportToastReady = true;

  let hideTimer = null;
  let removeTimer = null;

  /** Creates (once) a shadow root so Chess.com's CSS cannot reach the toast. */
  function getShadow() {
    let host = document.getElementById(HOST_ID);
    if (!host) {
      host = document.createElement("div");
      host.id = HOST_ID;
      host.style.all = "initial";
      document.documentElement.appendChild(host);

      const shadow = host.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = `
        .toast {
          position: fixed;
          top: 20px;
          right: 20px;
          max-width: 320px;
          padding: 12px 20px;
          border-radius: 8px;
          background: #363636;
          color: #fff;
          font: 14px/1.4 system-ui, -apple-system, "Segoe UI", Arial, sans-serif;
          box-shadow: 0 4px 12px rgb(0 0 0 / 0.3);
          opacity: 0;
          transition: opacity ${FADE_MS}ms ease;
          pointer-events: none;
          z-index: 2147483647;
        }
        .toast[data-visible="true"] { opacity: 1; }
        .toast[data-type="error"] { background: #c62828; }
        @media (prefers-reduced-motion: reduce) {
          .toast { transition: none; }
        }
      `;

      const toast = document.createElement("div");
      toast.className = "toast";
      // Announced by screen readers without stealing focus.
      toast.setAttribute("role", "status");
      toast.setAttribute("aria-live", "polite");

      shadow.append(style, toast);
    }
    return host.shadowRoot;
  }

  function showToast(message, type) {
    const shadow = getShadow();
    const toast = shadow.querySelector(".toast");

    clearTimeout(hideTimer);
    clearTimeout(removeTimer);

    toast.textContent = message;
    toast.dataset.type = type === "error" ? "error" : "info";
    // Flush layout so the transition has an opacity:0 to start from. A
    // requestAnimationFrame would read better but never fires in a background
    // tab, which is exactly where the later toasts land once the Lichess tab
    // takes focus — the failure messages would then never be seen at all.
    void toast.offsetWidth;
    toast.dataset.visible = "true";

    hideTimer = setTimeout(() => {
      toast.dataset.visible = "false";
      removeTimer = setTimeout(() => {
        document.getElementById(HOST_ID)?.remove();
      }, FADE_MS);
    }, VISIBLE_MS);
  }

  chrome.runtime.onMessage.addListener((request) => {
    if (request?.action === "toast") {
      showToast(String(request.message ?? ""), request.type);
    }
    // No async response is sent, so the channel is closed immediately.
    return false;
  });
})();
