// Service worker: deixa o app abrir sem internet.
// Arquivos do próprio app: tenta a rede primeiro (para receber atualizações) e usa a cópia
// guardada se estiver offline. A biblioteca de Excel (CDN) é guardada na primeira vez.
// Chamadas ao Google (login e Drive) nunca passam por aqui.

const VERSAO = 'v3';
const CACHE = 'ocorrencias-' + VERSAO;
const ARQUIVOS = ['./', 'index.html', 'config.js', 'drive-sync.js', 'fotos.js', 'relatorio-word.js', 'jszip.min.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
const XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';

self.addEventListener('install', (evento) => {
  evento.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(ARQUIVOS);
    try { await cache.add(new Request(XLSX_URL, { mode: 'no-cors' })); } catch (e) {}
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (evento) => {
  evento.waitUntil((async () => {
    const nomes = await caches.keys();
    await Promise.all(nomes.filter((n) => n !== CACHE).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (evento) => {
  const req = evento.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.href === XLSX_URL) {
    evento.respondWith(caches.match(req).then((guardado) => guardado || fetch(req).then((resp) => {
      const copia = resp.clone();
      caches.open(CACHE).then((c) => c.put(req, copia));
      return resp;
    })));
    return;
  }

  if (url.origin !== self.location.origin) return;

  evento.respondWith((async () => {
    try {
      const resp = await fetch(req);
      if (resp && resp.ok) {
        const copia = resp.clone();
        caches.open(CACHE).then((c) => c.put(req, copia));
      }
      return resp;
    } catch (e) {
      const guardado = await caches.match(req, { ignoreSearch: true });
      if (guardado) return guardado;
      if (req.mode === 'navigate') {
        const inicio = await caches.match('index.html');
        if (inicio) return inicio;
      }
      throw e;
    }
  })());
});
