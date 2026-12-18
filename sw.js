// 釣り修行 PWA service worker
// 画面・データ: ネットワーク優先（古い版が残る問題の対策）、オフライン時はキャッシュ
// 外部API（天気・潮汐）: ネットワーク優先、失敗時は前回取得分
const SHELL_CACHE = "tsuri-shugyo-shell-v1";
const API_CACHE = "tsuri-shugyo-api-v1";
const SHELL = [
  "./", "./index.html", "./style.css", "./app.js", "./learn.js",
  "./manifest.json", "./icons/icon.svg", "./data/tide-stations.json"
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => ![SHELL_CACHE, API_CACHE].includes(k)).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  // GitHub API（バックアップ）はキャッシュしない
  if (url.hostname === "api.github.com") return;
  const isApi = url.hostname.endsWith("open-meteo.com") ||
    url.hostname === "api.met.no" || url.hostname.endsWith("tide736.net") ||
    url.hostname.endsWith("data.jma.go.jp");
  const cacheName = isApi ? API_CACHE : SHELL_CACHE;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(cacheName).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then((hit) => hit || Response.error()))
  );
});
