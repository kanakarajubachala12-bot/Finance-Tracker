
const CACHE_NAME = "smartmoney-v2-v1";

const APP_FILES = [
  "./",
  "./index.html",
  "./manifest.json"
];

// Install and cache the basic app files
self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      return cache.addAll(APP_FILES);
    })
  );

  self.skipWaiting();
});

// Activate and remove old SmartMoney caches
self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys
          .filter(key =>
            key.startsWith("smartmoney-v2-") &&
            key !== CACHE_NAME
          )
          .map(key => caches.delete(key))
      )
    )
  );

  self.clients.claim();
});

// Network-first strategy for app pages
self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);

  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    request.mode === "navigate"
  ) {
    if (request.mode === "navigate") {
      event.respondWith(
        fetch(request).catch(() =>
          caches.match("./index.html")
        )
      );
    }
    return;
  }

  event.respondWith(
    fetch(request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE_NAME).then(cache =>
          cache.put(request, copy)
        );
      }
      return response;
    }).catch(() =>
      caches.match(request)
    )
  );
});
