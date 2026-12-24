const scope = self.registration.scope;
const prefix = "varc:" + scope + ":";
const current = prefix + version;
const index = new URL("index.html", scope).href;
const key = (url) => (url === index ? scope : url);
const assets = new Set(files.map((file) => key(new URL(file, scope).href)));

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(current)
      .then((cache) =>
        cache.addAll([...assets].map((url) => new Request(url, { cache: "reload", redirect: "error" }))),
      ),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith(prefix) && name !== current) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = key(request.url);
  if (!assets.has(url)) return;
  event.respondWith(
    (async () => {
      const response = await caches.match(url, { cacheName: current });
      if (!response) return fetch(request);
      const range = request.headers.get("Range");
      if (!range || !/\.(webm|mp3)$/.test(url)) return response;
      return mediaRange(response, range);
    })(),
  );
});

// Media playback on Safari may start with a small byte range probe.
async function mediaRange(response, range) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) return response;
  const data = await response.blob();
  const start = match[1] ? Number(match[1]) : Math.max(0, data.size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), data.size - 1) : data.size - 1;
  if (start > end) {
    return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + data.size } });
  }
  return new Response(data.slice(start, end + 1), {
    status: 206,
    headers: {
      "Accept-Ranges": "bytes",
      "Content-Type": data.type || "video/webm",
      "Content-Range": `bytes ${start}-${end}/${data.size}`,
      "Content-Length": String(end - start + 1),
    },
  });
}
