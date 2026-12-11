/* =========================================================
   装备台账 · 离线缓存
   策略：联网时先取最新文件，断网时用缓存。
   这样上传新版本后刷新就能看到，不会被旧缓存卡住。
   ========================================================= */
var CACHE = 'gear-ledger-v60';
/* 这里的 URL 必须和 index.html 里的引用逐字一致（含 ?v=），否则离线时缓存命不中。
   改页面引用时，两处一起改，并把 CACHE 升一个版本。 */
var CORE = [
  './index.html',
  './styles.css?v=45',
  './app.js?v=59',
  './icons.js?v=24',
  './icons3d.js?v=24',
  './cloud.js?v=27',
  './config.js?v=24',
  './manifest.json',
  './icon.svg',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      var failed = [];
      return Promise.all(CORE.map(function (u) {
        return c.add(u).catch(function () { failed.push(u); });
      })).then(function () {
        // 单个文件失败不阻断安装（否则一次 404 就没有离线能力），但要能在控制台看到
        if (failed.length) {
          console.warn('[SW] 预缓存失败 ' + failed.length + ' 个：' + failed.join('、'));
        }
        return self.skipWaiting();
      });
    })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;

  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  e.respondWith(
    fetch(req, { cache: 'no-store' }).then(function (res) {
      if (res && res.status === 200 && res.type === 'basic') {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); });
      }
      return res;
    }).catch(function () {
      return caches.match(req).then(function (hit) {
        if (hit) return hit;
        if (req.mode === 'navigate') return caches.match('./index.html');
        return Response.error();
      });
    })
  );
});
