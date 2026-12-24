function setOffline(state: "preparing" | "ready" | "update" | "unavailable") {
  if (document.documentElement.dataset.offline === state) return;
  document.documentElement.dataset.offline = state;
  window.dispatchEvent(new Event("varc-offline"));
}

async function enableOffline() {
  if (!("serviceWorker" in navigator) || !location.protocol.startsWith("http")) {
    return setOffline("unavailable");
  }

  setOffline("preparing");
  const script = new URL(import.meta.env.BASE_URL + "sw.js", location.origin);
  const workers = navigator.serviceWorker;
  const registration = await workers.register(script, { updateViaCache: "none" });
  const refresh = () => {
    if (workers.controller?.scriptURL === script.href) {
      setOffline(registration.waiting ? "update" : "ready");
    } else if (!registration.active && !registration.installing && !registration.waiting) {
      setOffline("unavailable");
    }
  };
  const watch = () => registration.installing?.addEventListener("statechange", refresh);
  workers.addEventListener("controllerchange", refresh);
  registration.addEventListener("updatefound", watch);
  watch();
  refresh();
}

if (import.meta.env.PROD) void enableOffline().catch(() => setOffline("unavailable"));
