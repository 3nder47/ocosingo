// Service worker Kiosko v7
// - Shell (HTML/CSS/JS): red primero con timeout de 3.5 s; sin señal, caché. Nada de esperar a 2G.
// - La versión nueva NO se activa sola bajo una pestaña viva: espera el mensaje SKIP_WAITING
//   (app.js avisa con un toast y recarga al cambiar de controlador). Así HTML y JS nunca se desfasan.
// - Fotos de producto (Drive): caché primero para siempre (cada subida crea URL nueva) · máx. 120.
// - Al cambiar de versión, actualizar CACHE y los ?v= de SHELL junto con index.html.
// UNICO lugar que hay que tocar al subir version, junto con los ?v= de index.html y APP_VERSION de app.js.
const V = '14.10';
const CACHE = 'kn-shell-' + V;   // versión nueva: cachés propias (kn-)
const IMG_CACHE = 'kn-img-v1';
const SHELL = ['./', './index.html', './catalogo.html', './styles.css?v=' + V, './diseno.css?v=' + V, './app.js?v=' + V, './venta-colores.js?v=' + V, './iconos.js?v=' + V, './inicio-simple.js?v=' + V, './calcular.js?v=' + V, './venta-precio.js?v=' + V, './manifest.json', './config-worker.js?v=' + V, './definitiva.js?v=' + V, './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png'];

self.addEventListener('install', e => {
  // App todo o nada (sin la app completa no se instala); íconos opcionales. Con la app vieja, se activa sola.
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(SHELL.filter(u => u.indexOf('/icons/') < 0));
    await Promise.allSettled(SHELL.filter(u => u.indexOf('/icons/') > -1).map(u => c.add(u)));
    if ((await caches.keys()).some(k => k.startsWith('kiosko-shell-'))) self.skipWaiting();
  })());
});

self.addEventListener('message', e => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE && (k.startsWith('kn-shell-') || k.startsWith('kiosko-shell-') || k === 'ocosingo-img-v2')).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function podarImagenes(c) { const keys = await c.keys(); if (keys.length > 120) for (const k of keys.slice(0, keys.length - 120)) await c.delete(k); }

// Red con límite de tiempo: en 2G la app arranca con el caché en vez de quedarse en blanco.
function redConTimeout(req, ms) {
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('timeout')), ms);
    fetch(req).then(r => { clearTimeout(t); res(r); }, err => { clearTimeout(t); rej(err); });
  });
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.hostname.endsWith('script.google.com') || url.hostname.endsWith('googleusercontent.com')) return;

  // Fotos: caché primero (URL inmutable), red solo la primera vez
  if (url.hostname === 'drive.google.com' && url.pathname.startsWith('/thumbnail')) {
    e.respondWith(
      caches.open(IMG_CACHE).then(async c => {
        const hit = await c.match(e.request);
        if (hit) return hit;
        try {
          const r = await fetch(e.request);
          if (r.ok || r.type === 'opaque') { c.put(e.request, r.clone()); podarImagenes(c); }
          return r;
        } catch (err) { return new Response('', { status: 504 }); }
      })
    );
    return;
  }

  // Fuentes: sirve caché y refresca en segundo plano
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(
      caches.open(CACHE).then(async c => {
        const hit = await c.match(e.request);
        const net = fetch(e.request).then(r => { if (r.ok || r.type === 'opaque') c.put(e.request, r.clone()); return r; }).catch(() => hit);
        return hit || net;
      })
    );
    return;
  }

  // Shell: red primero (máx. 3.5 s), luego caché; el HTML de respaldo solo aplica a navegaciones
  if (url.origin === self.location.origin) {
    e.respondWith(
      redConTimeout(e.request, 3500).then(r => {
        if (r.ok) { const copia = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copia)); }
        return r;
      }).catch(() =>
        caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true })).then(r => {
          if (r) return r;
          // El catálogo público tiene su propio HTML de respaldo
          if (e.request.mode === 'navigate') {
            // alta.html necesita red siempre; no la disfrazamos de index.html
            if (url.pathname.indexOf('alta') > -1) return new Response('<!doctype html><meta charset=utf-8><title>Sin conexion</title><body style="font-family:system-ui;display:grid;place-items:center;min-height:100vh;margin:0;background:#F2F4F1;color:#141F19;text-align:center;padding:2rem"><div><h1 style="font-size:1.25rem">Sin conexion</h1><p style="color:#5C6A63">El alta de pedidos necesita internet para escribir en tu hoja. Intenta de nuevo cuando tengas senal.</p></div>', { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
            return caches.open(CACHE).then(c => c.match(url.pathname.indexOf('catalogo') > -1 ? './catalogo.html' : './index.html'));
          }
          return new Response('', { status: 504 });
        })
      )
    );
  }
});
