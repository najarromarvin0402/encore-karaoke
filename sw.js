/* MJN KaraOK: keeps a copy of the app on the device so it opens without the internet. */
const VERSION = 'encore-v29.1';
const CORE = ['./', 'index.html', 'app.js', 'engine.js', 'mic.js', 'spessa.min.js', 'spessasynth_processor.min.js',
  'vendor/webaudio-tinysynth.min.js', 'vendor/peerjs.min.js', 'vendor/qrcode.js', 'remote.html', 'remote.js', 'relay.js', 'sounds/yehey-clap.mp3', 'sounds/say-0.mp3', 'sounds/say-1.mp3', 'sounds/say-2.mp3', 'sounds/say-3.mp3', 'sounds/say-4.mp3', 'sounds/say-5.mp3', 'sounds/say-6.mp3', 'sounds/say-7.mp3', 'sounds/say-8.mp3', 'sounds/say-9.mp3', 'GeneralUserGS.sf3', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];
const KEEP = /\.(sf3|png|woff2?)$|\/vendor\//;                    // files that never change: answer from the copy first

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const fonts = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (url.origin !== self.location.origin && !fonts) return;       // YouTube and the lyrics site go straight to the network
  const store = (res) => { if (res && (res.ok || res.type === 'opaque')) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); } return res; };
  if (fonts || KEEP.test(url.pathname)) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then(store)));
    return;
  }
  // The app's own files: always ask the server whether there is a newer one, so an update reaches every device at
  // the next load instead of up to ten minutes later (and never as a mix of old and new files).
  const fresh = url.origin === self.location.origin ? fetch(req.url, { cache: 'no-cache' }) : fetch(req);
  e.respondWith(fresh.then(store).catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match('index.html'))));
});
