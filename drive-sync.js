// Sincronização do Controle de Ocorrências com o Google Drive.
//
// Como funciona:
// - O app cria (uma vez) a pasta NOME_PASTA no Drive de quem fez login e guarda nela
//   um único arquivo JSON (NOME_ARQUIVO) com todos os registros.
// - Cada registro tem uma data de alteração (t) e, se foi apagado, uma marca (d).
//   Ao sincronizar, o app baixa o arquivo, mescla registro a registro (vale a alteração
//   mais recente), grava o resultado no aparelho e, se algo mudou, envia de volta.
// - Permissão pedida: drive.file, ou seja, só enxerga arquivos criados por este app.
// - O app continua funcionando sem internet: tudo fica salvo no aparelho e é enviado
//   na próxima sincronização.

(function (raiz) {
  'use strict';

  // ---------------------------------------------------------------
  // Mesclagem (função pura, testável fora do navegador)
  // ---------------------------------------------------------------

  function mesclar(a, b) {
    const ad = (a && a.dados) || {}, am = (a && a.meta) || {};
    const bd = (b && b.dados) || {}, bm = (b && b.meta) || {};
    const dados = {}, meta = {};
    const chaves = new Set([].concat(Object.keys(ad), Object.keys(am), Object.keys(bd), Object.keys(bm)));
    chaves.forEach(function (k) {
      const ta = (am[k] && am[k].t) || 0, tb = (bm[k] && bm[k].t) || 0;
      const da = !!(am[k] && am[k].d), dbb = !!(bm[k] && bm[k].d);
      let t, apagado, valor;
      if (ta > tb) { t = ta; apagado = da; valor = ad[k]; }
      else if (tb > ta) { t = tb; apagado = dbb; valor = bd[k]; }
      else { t = ta; apagado = da || dbb; valor = ad[k] !== undefined ? ad[k] : bd[k]; }
      if (apagado) { meta[k] = { t: t, d: 1 }; }
      else if (valor !== undefined) { dados[k] = valor; meta[k] = { t: t }; }
    });
    return { dados: dados, meta: meta };
  }

  function metaIgual(x, y) {
    const kx = Object.keys(x || {}), ky = Object.keys(y || {});
    if (kx.length !== ky.length) return false;
    for (let i = 0; i < kx.length; i++) {
      const a = x[kx[i]], b = y[kx[i]];
      if (!b || (a.t || 0) !== (b.t || 0) || !!a.d !== !!b.d) return false;
    }
    return true;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { mesclar: mesclar, metaIgual: metaIgual };
  }
  if (typeof window === 'undefined') return;

  // ---------------------------------------------------------------
  // Configuração e estado
  // ---------------------------------------------------------------

  const CFG = window.CONFIG_APP || {};
  const NOME_PASTA = CFG.NOME_PASTA || 'Controle de Ocorrencias';
  const NOME_ARQUIVO = CFG.NOME_ARQUIVO || 'ocorrencias.json';
  const ESCOPO = 'https://www.googleapis.com/auth/drive.file';
  const API = 'https://www.googleapis.com/drive/v3';
  const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
  const LS = { conectado: 'drive_conectado', pasta: 'drive_pasta_id', arquivo: 'drive_arquivo_id', ultima: 'drive_ultima_sync' };

  let db = null;
  let token = null;            // { valor, expira }
  let sincronizando = false;
  let repetir = false;
  let temporizador = null;
  let situacao = 'inicial';    // inicial | config | desconectado | trabalhando | ok | offline | erro

  function configurado() {
    return !!CFG.CLIENT_ID && CFG.CLIENT_ID.indexOf('COLE_AQUI') === -1;
  }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }
  function jaConectou() { return lsGet(LS.conectado) === '1'; }

  // ---------------------------------------------------------------
  // Interface (texto de status e botão no cabeçalho)
  // ---------------------------------------------------------------

  function hora(ts) {
    const d = new Date(ts);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function mostrar(tipo, texto) {
    situacao = tipo;
    const st = document.getElementById('sync-status');
    const bt = document.getElementById('sync-botao');
    if (st) {
      st.textContent = texto;
      st.className = ({ ok: 'sync-ok', erro: 'sync-erro', offline: 'sync-offline', trabalhando: 'sync-trabalhando' })[tipo] || '';
    }
    if (bt) {
      bt.hidden = (tipo === 'config' || tipo === 'inicial');
      bt.disabled = (tipo === 'trabalhando');
      bt.textContent = (tipo === 'desconectado') ? 'Entrar com Google' : (tipo === 'erro' && /entrar|login|reconect/i.test(texto) ? 'Entrar com Google' : 'Sincronizar');
    }
  }

  // ---------------------------------------------------------------
  // Login Google (Google Identity Services, fluxo de token)
  // ---------------------------------------------------------------

  function carregarGIS() {
    return new Promise(function (ok, erro) {
      if (window.google && google.accounts && google.accounts.oauth2) { ok(); return; }
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = function () { ok(); };
      s.onerror = function () { erro(new Error('REDE')); };
      document.head.appendChild(s);
    });
  }

  function pedirToken(interativo) {
    return carregarGIS().then(function () {
      return new Promise(function (ok, erro) {
        const cliente = google.accounts.oauth2.initTokenClient({
          client_id: CFG.CLIENT_ID,
          scope: ESCOPO,
          callback: function (resp) {
            if (resp && resp.access_token) {
              token = { valor: resp.access_token, expira: Date.now() + (Number(resp.expires_in) || 3600) * 1000 - 60000 };
              lsSet(LS.conectado, '1');
              ok(token.valor);
            } else {
              erro(new Error('LOGIN:' + ((resp && (resp.error_description || resp.error)) || 'cancelado')));
            }
          },
          error_callback: function (e) {
            erro(new Error('LOGIN:' + ((e && e.type) || 'cancelado')));
          }
        });
        const opcoes = { prompt: interativo ? '' : 'none' };
        if (CFG.CONTA_SUGERIDA) opcoes.hint = CFG.CONTA_SUGERIDA;
        cliente.requestAccessToken(opcoes);
      });
    });
  }

  function tokenValido(interativo) {
    if (token && Date.now() < token.expira) return Promise.resolve(token.valor);
    if (interativo) return pedirToken(true);
    if (jaConectou()) return pedirToken(false);
    return Promise.reject(new Error('NAO_CONECTADO'));
  }

  // ---------------------------------------------------------------
  // Chamadas à API do Drive
  // ---------------------------------------------------------------

  async function api(url, opcoes, jaTentou) {
    const t = await tokenValido(false);
    const cabecalhos = Object.assign({ Authorization: 'Bearer ' + t }, (opcoes && opcoes.headers) || {});
    const resp = await fetch(url, Object.assign({}, opcoes, { headers: cabecalhos }));
    if (resp.status === 401 && !jaTentou) {
      token = null;
      return api(url, opcoes, true);
    }
    return resp;
  }

  async function erroHttp(resp) {
    let msg = 'Erro ' + resp.status;
    try {
      const j = await resp.json();
      if (j && j.error && j.error.message) msg += ': ' + j.error.message;
    } catch (e) {}
    const e = new Error('HTTP:' + msg);
    e.status = resp.status;
    return e;
  }

  function aspas(texto) { return String(texto).replace(/\\/g, '\\\\').replace(/'/g, "\\'"); }

  async function acharMaisAntigo(q) {
    const url = API + '/files?q=' + encodeURIComponent(q) + '&orderBy=createdTime&pageSize=1&spaces=drive&fields=files(id)';
    const r = await api(url);
    if (!r.ok) throw await erroHttp(r);
    const j = await r.json();
    return (j.files && j.files[0]) ? j.files[0].id : null;
  }

  async function garantirPasta() {
    let id = lsGet(LS.pasta);
    if (id) return id;
    id = await acharMaisAntigo("name='" + aspas(NOME_PASTA) + "' and mimeType='application/vnd.google-apps.folder' and trashed=false");
    if (!id) {
      const r = await api(API + '/files?fields=id', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({ name: NOME_PASTA, mimeType: 'application/vnd.google-apps.folder' })
      });
      if (!r.ok) throw await erroHttp(r);
      id = (await r.json()).id;
      // Se outro aparelho criou a pasta ao mesmo tempo, todos passam a usar a mais antiga.
      const maisAntiga = await acharMaisAntigo("name='" + aspas(NOME_PASTA) + "' and mimeType='application/vnd.google-apps.folder' and trashed=false");
      if (maisAntiga) id = maisAntiga;
    }
    lsSet(LS.pasta, id);
    return id;
  }

  async function procurarArquivo() {
    let id = lsGet(LS.arquivo);
    if (id) return id;
    const pasta = await garantirPasta();
    id = await acharMaisAntigo("name='" + aspas(NOME_ARQUIVO) + "' and '" + pasta + "' in parents and trashed=false");
    if (id) lsSet(LS.arquivo, id);
    return id;
  }

  function limparCacheDeIds() { lsDel(LS.pasta); lsDel(LS.arquivo); }

  async function lerRemoto() {
    for (let tentativa = 0; tentativa < 2; tentativa++) {
      const id = await procurarArquivo();
      if (!id) return { id: null, estado: { dados: {}, meta: {} } };
      const r = await api(API + '/files/' + id + '?alt=media');
      if (r.status === 404) { limparCacheDeIds(); continue; }
      if (!r.ok) throw await erroHttp(r);
      const texto = await r.text();
      if (!texto.trim()) return { id: id, estado: { dados: {}, meta: {} } };
      let obj;
      try { obj = JSON.parse(texto); } catch (e) { throw new Error('INVALIDO'); }
      if (!obj || typeof obj.dados !== 'object' || obj.dados === null) throw new Error('INVALIDO');
      return { id: id, estado: { dados: obj.dados, meta: (obj.meta && typeof obj.meta === 'object') ? obj.meta : {} } };
    }
    return { id: null, estado: { dados: {}, meta: {} } };
  }

  async function gravarRemoto(id, estado) {
    const conteudo = JSON.stringify({ versao: 1, atualizadoEm: new Date().toISOString(), meta: estado.meta, dados: estado.dados });
    if (id) {
      const r = await api(UPLOAD + '/files/' + id + '?uploadType=media&fields=id', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: conteudo
      });
      if (r.status === 404) { limparCacheDeIds(); throw new Error('REPETIR'); }
      if (!r.ok) throw await erroHttp(r);
      return id;
    }
    const pasta = await garantirPasta();
    const limite = 'limite' + Math.random().toString(36).slice(2);
    const meta = { name: NOME_ARQUIVO, parents: [pasta], mimeType: 'application/json' };
    const corpo =
      '--' + limite + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) + '\r\n' +
      '--' + limite + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + conteudo + '\r\n' +
      '--' + limite + '--';
    const r = await api(UPLOAD + '/files?uploadType=multipart&fields=id', {
      method: 'POST',
      headers: { 'Content-Type': 'multipart/related; boundary=' + limite },
      body: corpo
    });
    if (r.status === 404) { limparCacheDeIds(); throw new Error('REPETIR'); }
    if (!r.ok) throw await erroHttp(r);
    const novoId = (await r.json()).id;
    lsSet(LS.arquivo, novoId);
    return novoId;
  }

  // ---------------------------------------------------------------
  // Sincronização
  // ---------------------------------------------------------------

  async function sincronizar(interativo) {
    if (!db) return;
    if (!configurado()) {
      mostrar('config', 'Sincronização desativada: falta o ID do cliente em config.js');
      return;
    }
    if (sincronizando) { repetir = true; return; }
    sincronizando = true;
    mostrar('trabalhando', 'Sincronizando...');
    try {
      if (interativo) await tokenValido(true);

      let remoto = await lerRemoto();
      const atual = db.estadoSync();
      const mesclado = mesclar(atual, remoto.estado);

      if (!metaIgual(mesclado.meta, atual.meta)) db.aplicarMesclagem(mesclado);
      if (!remoto.id || !metaIgual(mesclado.meta, remoto.estado.meta)) await gravarRemoto(remoto.id, mesclado);

      const agora = Date.now();
      lsSet(LS.ultima, String(agora));
      mostrar('ok', 'Sincronizado às ' + hora(agora));
    } catch (e) {
      tratarErro(e);
    } finally {
      sincronizando = false;
      if (repetir) { repetir = false; agendar(500); }
    }
  }

  function tratarErro(e) {
    const m = (e && e.message) || '';
    if (m === 'NAO_CONECTADO') {
      mostrar('desconectado', 'Dados só neste aparelho. Entre com o Google para sincronizar.');
    } else if (m.indexOf('LOGIN:') === 0) {
      mostrar('desconectado', 'Toque em "Entrar com Google" para reconectar.');
    } else if (m === 'REDE' || (e && e.name === 'TypeError')) {
      mostrar('offline', 'Sem conexão. As alterações ficam salvas no aparelho.');
    } else if (m === 'INVALIDO') {
      mostrar('erro', 'O arquivo no Drive está em formato inválido. Nada foi sobrescrito.');
    } else if (m === 'REPETIR') {
      agendar(500);
    } else if (m.indexOf('HTTP:') === 0) {
      mostrar('erro', 'Drive: ' + m.slice(5));
    } else {
      mostrar('erro', 'Falha ao sincronizar: ' + m);
    }
    console.warn('Sincronização:', e);
  }

  function agendar(ms) {
    if (!db || !configurado()) return;
    if (!navigator.onLine) { mostrar('offline', 'Sem conexão. As alterações ficam salvas no aparelho.'); return; }
    clearTimeout(temporizador);
    temporizador = setTimeout(function () { sincronizar(false); }, ms);
  }

  function iniciar(banco) {
    db = banco;
    if (!configurado()) {
      mostrar('config', 'Dados salvos neste aparelho');
      return;
    }
    // Carrega o script de login antes, para o pop-up abrir na hora do toque no botão
    carregarGIS().catch(function () {});
    if (jaConectou()) mostrar('trabalhando', 'Conectando ao Drive...');
    else mostrar('desconectado', 'Dados só neste aparelho. Entre com o Google para sincronizar.');

    db.aoMudarLocal(function () { agendar(3000); });
    window.addEventListener('online', function () { agendar(500); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && jaConectou()) agendar(500);
    });
    // Atualiza em segundo plano enquanto o app está aberto e o login ainda vale
    setInterval(function () {
      if (document.visibilityState === 'visible' && token && Date.now() < token.expira) agendar(0);
    }, 60000);

    if (jaConectou()) agendar(300);
  }

  window.DriveSync = { iniciar: iniciar, sincronizar: sincronizar, mesclar: mesclar };
})(typeof window !== 'undefined' ? window : globalThis);
