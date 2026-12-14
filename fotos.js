// Fotos das ocorrências.
//
// - Cada foto é reduzida (lado maior até 1600 px, JPEG) e guardada no aparelho (IndexedDB).
// - Os registros guardam só a referência: fotos: [{ id, larg, alt }].
// - Uma fila de pendências diz o que precisa ser enviado ao Drive ou apagado dele;
//   o drive-sync.js processa essa fila a cada sincronização.

(function () {
  'use strict';

  const NOME_BANCO = 'ocorrencias_fotos';
  const LADO_MAX = 1600;
  const QUALIDADE = 0.8;
  let bancoPromessa = null;

  function abrir() {
    if (bancoPromessa) return bancoPromessa;
    bancoPromessa = new Promise(function (ok, erro) {
      const req = indexedDB.open(NOME_BANCO, 1);
      req.onupgradeneeded = function () {
        const b = req.result;
        if (!b.objectStoreNames.contains('fotos')) b.createObjectStore('fotos', { keyPath: 'id' });
        if (!b.objectStoreNames.contains('pendentes')) b.createObjectStore('pendentes', { keyPath: 'id' });
      };
      req.onsuccess = function () { ok(req.result); };
      req.onerror = function () { bancoPromessa = null; erro(req.error); };
    });
    return bancoPromessa;
  }

  function operar(loja, modo, fn) {
    return abrir().then(function (b) {
      return new Promise(function (ok, erro) {
        const tx = b.transaction(loja, modo);
        const st = tx.objectStore(loja);
        let resultado;
        const req = fn(st);
        if (req) req.onsuccess = function () { resultado = req.result; };
        tx.oncomplete = function () { ok(resultado); };
        tx.onerror = function () { erro(tx.error); };
        tx.onabort = function () { erro(tx.error); };
      });
    });
  }

  function novoId() {
    return 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  // Reduz a imagem e devolve { blob, larg, alt }
  function comprimir(arquivo) {
    return new Promise(function (ok, erro) {
      const url = URL.createObjectURL(arquivo);
      const img = new Image();
      img.onload = function () {
        let w = img.naturalWidth, h = img.naturalHeight;
        const escala = Math.min(1, LADO_MAX / Math.max(w, h));
        w = Math.max(1, Math.round(w * escala));
        h = Math.max(1, Math.round(h * escala));
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        c.toBlob(function (blob) {
          if (!blob) { erro(new Error('Não foi possível processar a imagem.')); return; }
          ok({ blob: blob, larg: w, alt: h });
        }, 'image/jpeg', QUALIDADE);
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        erro(new Error('Formato de imagem não suportado: ' + (arquivo.name || '')));
      };
      img.src = url;
    });
  }

  // Comprime e guarda no aparelho, sem marcar para envio (isso só acontece ao salvar o registro).
  async function adicionarArquivo(arquivo) {
    const r = await comprimir(arquivo);
    const id = novoId();
    await operar('fotos', 'readwrite', function (st) {
      return st.put({ id: id, blob: r.blob, larg: r.larg, alt: r.alt, criadoEm: Date.now() });
    });
    return { id: id, larg: r.larg, alt: r.alt };
  }

  function obter(id) {
    return operar('fotos', 'readonly', function (st) { return st.get(id); });
  }

  function guardarBaixada(id, blob, larg, alt) {
    return operar('fotos', 'readwrite', function (st) {
      return st.put({ id: id, blob: blob, larg: larg, alt: alt, criadoEm: Date.now() });
    });
  }

  function apagarLocal(id) {
    return operar('fotos', 'readwrite', function (st) { return st.delete(id); });
  }

  function listarIdsLocais() {
    return operar('fotos', 'readonly', function (st) { return st.getAllKeys(); });
  }

  // Fila de pendências: { id, op: 'enviar' | 'apagar' }
  function marcarEnvio(ids) {
    if (!ids || !ids.length) return Promise.resolve();
    return operar('pendentes', 'readwrite', function (st) {
      ids.forEach(function (id) { st.put({ id: id, op: 'enviar' }); });
    }).then(avisar);
  }

  // Remove do aparelho e agenda a remoção no Drive
  async function apagar(ids) {
    if (!ids || !ids.length) return;
    await operar('pendentes', 'readwrite', function (st) {
      ids.forEach(function (id) { st.put({ id: id, op: 'apagar' }); });
    });
    await operar('fotos', 'readwrite', function (st) {
      ids.forEach(function (id) { st.delete(id); });
    });
    ids.forEach(esquecerUrl);
    avisar();
  }

  // Descarta fotos escolhidas num formulário que foi cancelado (nunca foram enviadas)
  function descartar(ids) {
    if (!ids || !ids.length) return Promise.resolve();
    ids.forEach(esquecerUrl);
    return operar('fotos', 'readwrite', function (st) {
      ids.forEach(function (id) { st.delete(id); });
    });
  }

  function listarPendentes() {
    return operar('pendentes', 'readonly', function (st) { return st.getAll(); });
  }

  function concluirPendente(id) {
    return operar('pendentes', 'readwrite', function (st) { return st.delete(id); });
  }

  const ouvintes = new Set();
  function aoMudar(fn) { ouvintes.add(fn); return function () { ouvintes.delete(fn); }; }
  function avisar() { ouvintes.forEach(function (fn) { try { fn(); } catch (e) { console.error(e); } }); }

  // Endereços temporários para mostrar as miniaturas
  const urls = new Map();
  async function url(id) {
    if (urls.has(id)) return urls.get(id);
    const f = await obter(id);
    if (!f || !f.blob) return null;
    const u = URL.createObjectURL(f.blob);
    urls.set(id, u);
    return u;
  }
  function esquecerUrl(id) {
    if (urls.has(id)) { URL.revokeObjectURL(urls.get(id)); urls.delete(id); }
  }

  window.Fotos = {
    adicionarArquivo: adicionarArquivo,
    obter: obter,
    guardarBaixada: guardarBaixada,
    apagarLocal: apagarLocal,
    listarIdsLocais: listarIdsLocais,
    marcarEnvio: marcarEnvio,
    apagar: apagar,
    descartar: descartar,
    listarPendentes: listarPendentes,
    concluirPendente: concluirPendente,
    aoMudar: aoMudar,
    avisar: avisar,
    url: url,
    esquecerUrl: esquecerUrl
  };
})();
