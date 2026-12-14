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
// - Login: o token do Google vale cerca de 1 hora e fica guardado no aparelho. Enquanto
//   vale, o app sincroniza sozinho. Depois disso, basta tocar em "Sincronizar": o Google
//   renova o acesso sem pedir senha nem conta de novo (a janela abre e fecha sozinha).
// - Fotos: cada foto vira um arquivo na subpasta "fotos". Primeiro sobem as fotos
//   pendentes, depois o JSON, e por fim cada aparelho baixa as fotos que ainda não tem.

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
  const NOME_PASTA_FOTOS = 'fotos';
  const LS = { conectado: 'drive_conectado', pasta: 'drive_pasta_id', arquivo: 'drive_arquivo_id', ultima: 'drive_ultima_sync',
               token: 'drive_token', email: 'drive_email', pastaFotos: 'drive_pasta_fotos_id' };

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

  function carregarTokenGuardado() {
    try {
      const t = JSON.parse(lsGet(LS.token) || 'null');
      if (t && t.valor && t.expira > Date.now()) token = t;
    } catch (e) {}
  }
  function guardarToken(t) {
    token = t;
    if (t) lsSet(LS.token, JSON.stringify(t)); else lsDel(LS.token);
  }
  function tokenAindaVale() { return !!(token && Date.now() < token.expira); }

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
      st.className = ({ ok: 'sync-ok', erro: 'sync-erro', offline: 'sync-offline', expirado: 'sync-offline', trabalhando: 'sync-trabalhando' })[tipo] || '';
    }
    if (bt) {
      bt.hidden = (tipo === 'config' || tipo === 'inicial');
      bt.disabled = (tipo === 'trabalhando');
      bt.textContent = (tipo === 'desconectado') ? 'Entrar com Google' : 'Sincronizar';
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
              guardarToken({ valor: resp.access_token, expira: Date.now() + (Number(resp.expires_in) || 3600) * 1000 - 60000 });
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
        // prompt '' = só pede consentimento na primeira vez; depois a janela fecha sozinha.
        const opcoes = { prompt: interativo ? '' : 'none' };
        const dica = lsGet(LS.email) || CFG.CONTA_SUGERIDA;
        if (dica) opcoes.hint = dica;
        cliente.requestAccessToken(opcoes);
      });
    });
  }

  // Sem toque do usuário o navegador bloqueia a janela do Google, então a renovação
  // automática só acontece quando o usuário toca em "Sincronizar".
  function tokenValido(interativo) {
    if (tokenAindaVale()) return Promise.resolve(token.valor);
    if (interativo) return pedirToken(true);
    if (jaConectou()) return Promise.reject(new Error('EXPIRADO'));
    return Promise.reject(new Error('NAO_CONECTADO'));
  }

  // Guarda o e-mail da conta para o Google escolher a conta sozinho na renovação
  async function lembrarConta() {
    if (lsGet(LS.email)) return;
    try {
      const r = await api(API + '/about?fields=user(emailAddress)');
      if (r.ok) {
        const j = await r.json();
        if (j && j.user && j.user.emailAddress) lsSet(LS.email, j.user.emailAddress);
      }
    } catch (e) {}
  }

  // ---------------------------------------------------------------
  // Chamadas à API do Drive
  // ---------------------------------------------------------------

  async function api(url, opcoes, jaTentou) {
    const t = await tokenValido(false);
    const cabecalhos = Object.assign({ Authorization: 'Bearer ' + t }, (opcoes && opcoes.headers) || {});
    const resp = await fetch(url, Object.assign({}, opcoes, { headers: cabecalhos }));
    if (resp.status === 401 && !jaTentou) {
      guardarToken(null);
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

  function limparCacheDeIds() { lsDel(LS.pasta); lsDel(LS.arquivo); lsDel(LS.pastaFotos); }

  // ---------------------------------------------------------------
  // Fotos no Drive
  // ---------------------------------------------------------------

  function nomeFoto(id) { return 'foto_' + id + '.jpg'; }

  async function garantirPastaFotos() {
    let id = lsGet(LS.pastaFotos);
    if (id) return id;
    const pai = await garantirPasta();
    const q = "name='" + NOME_PASTA_FOTOS + "' and '" + pai + "' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false";
    id = await acharMaisAntigo(q);
    if (!id) {
      const r = await api(API + '/files?fields=id', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({ name: NOME_PASTA_FOTOS, mimeType: 'application/vnd.google-apps.folder', parents: [pai] })
      });
      if (!r.ok) throw await erroHttp(r);
      id = (await r.json()).id;
      const maisAntiga = await acharMaisAntigo(q);
      if (maisAntiga) id = maisAntiga;
    }
    lsSet(LS.pastaFotos, id);
    return id;
  }

  // Mapa nome do arquivo -> id no Drive, de todas as fotos da subpasta
  async function listarFotosRemotas() {
    const pasta = await garantirPastaFotos();
    const mapa = new Map();
    let pagina = '';
    do {
      const q = "'" + pasta + "' in parents and trashed=false";
      const url = API + '/files?q=' + encodeURIComponent(q) + '&pageSize=1000&spaces=drive&fields=nextPageToken,files(id,name)' +
        (pagina ? '&pageToken=' + encodeURIComponent(pagina) : '');
      const r = await api(url);
      if (r.status === 404) { limparCacheDeIds(); throw new Error('REPETIR'); }
      if (!r.ok) throw await erroHttp(r);
      const j = await r.json();
      (j.files || []).forEach(function (f) { if (!mapa.has(f.name)) mapa.set(f.name, f.id); });
      pagina = j.nextPageToken || '';
    } while (pagina);
    return { pasta: pasta, mapa: mapa };
  }

  async function enviarFoto(pasta, id, blob) {
    const limite = 'limite' + Math.random().toString(36).slice(2);
    const meta = { name: nomeFoto(id), parents: [pasta], mimeType: 'image/jpeg' };
    const corpo = new Blob([
      '--' + limite + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) + '\r\n' +
      '--' + limite + '\r\nContent-Type: image/jpeg\r\n\r\n',
      blob,
      '\r\n--' + limite + '--'
    ]);
    const r = await api(UPLOAD + '/files?uploadType=multipart&fields=id', {
      method: 'POST',
      headers: { 'Content-Type': 'multipart/related; boundary=' + limite },
      body: corpo
    });
    if (r.status === 404) { limparCacheDeIds(); throw new Error('REPETIR'); }
    if (!r.ok) throw await erroHttp(r);
    return (await r.json()).id;
  }

  async function apagarFotoRemota(driveId) {
    const r = await api(API + '/files/' + driveId, { method: 'DELETE' });
    if (!r.ok && r.status !== 404) throw await erroHttp(r);
  }

  async function baixarFoto(driveId) {
    const r = await api(API + '/files/' + driveId + '?alt=media');
    if (!r.ok) throw await erroHttp(r);
    return await r.blob();
  }

  function referenciasDeFotos(dados) {
    const refs = new Map();
    Object.keys(dados || {}).forEach(function (k) {
      const v = dados[k];
      if (v && Array.isArray(v.fotos)) v.fotos.forEach(function (f) { if (f && f.id) refs.set(f.id, f); });
    });
    return refs;
  }

  // Envia as fotos novas e remove as apagadas
  async function processarPendentes(remoto) {
    const F = window.Fotos;
    const pend = await F.listarPendentes();
    const enviar = pend.filter(function (p) { return p.op === 'enviar'; });
    const apagar = pend.filter(function (p) { return p.op === 'apagar'; });
    for (let i = 0; i < enviar.length; i++) {
      const id = enviar[i].id;
      const nome = nomeFoto(id);
      if (!remoto.mapa.has(nome)) {
        const f = await F.obter(id);
        if (!f || !f.blob) { await F.concluirPendente(id); continue; }
        mostrar('trabalhando', 'Enviando fotos (' + (i + 1) + '/' + enviar.length + ')...');
        remoto.mapa.set(nome, await enviarFoto(remoto.pasta, id, f.blob));
      }
      await F.concluirPendente(id);
    }
    for (let i = 0; i < apagar.length; i++) {
      const id = apagar[i].id;
      const driveId = remoto.mapa.get(nomeFoto(id));
      if (driveId) { await apagarFotoRemota(driveId); remoto.mapa.delete(nomeFoto(id)); }
      await F.concluirPendente(id);
    }
  }

  // Baixa as fotos usadas nos registros que ainda não estão neste aparelho
  async function baixarFaltantes(dados, remoto) {
    const F = window.Fotos;
    const refs = referenciasDeFotos(dados);
    if (!refs.size) return remoto;
    const locais = new Set(await F.listarIdsLocais());
    const pend = await F.listarPendentes();
    const apagando = new Set(pend.filter(function (p) { return p.op === 'apagar'; }).map(function (p) { return p.id; }));
    const faltam = [];
    refs.forEach(function (ref, id) { if (!locais.has(id) && !apagando.has(id)) faltam.push(ref); });
    if (!faltam.length) return remoto;
    if (!remoto) remoto = await listarFotosRemotas();
    let baixou = 0;
    for (let i = 0; i < faltam.length; i++) {
      const ref = faltam[i];
      const driveId = remoto.mapa.get(nomeFoto(ref.id));
      if (!driveId) continue; // ainda não chegou ao Drive; tenta na próxima sincronização
      mostrar('trabalhando', 'Baixando fotos (' + (i + 1) + '/' + faltam.length + ')...');
      const blob = await baixarFoto(driveId);
      await F.guardarBaixada(ref.id, blob, ref.larg, ref.alt);
      baixou++;
    }
    if (baixou) F.avisar();
    return remoto;
  }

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
    try {
      if (interativo) {
        mostrar('trabalhando', 'Conectando ao Google...');
        await tokenValido(true);
        lembrarConta();
      } else {
        await tokenValido(false);
      }
      mostrar('trabalhando', 'Sincronizando...');

      // 1) Fotos novas sobem antes do JSON, para os outros aparelhos já as encontrarem
      let fotosRemotas = null;
      if (window.Fotos) {
        const pend = await window.Fotos.listarPendentes();
        if (pend.length) {
          fotosRemotas = await listarFotosRemotas();
          await processarPendentes(fotosRemotas);
        }
      }

      // 2) Registros
      mostrar('trabalhando', 'Sincronizando...');
      let remoto = await lerRemoto();
      const atual = db.estadoSync();
      const mesclado = mesclar(atual, remoto.estado);

      if (!metaIgual(mesclado.meta, atual.meta)) db.aplicarMesclagem(mesclado);
      if (!remoto.id || !metaIgual(mesclado.meta, remoto.estado.meta)) await gravarRemoto(remoto.id, mesclado);

      // 3) Fotos que outros aparelhos enviaram
      if (window.Fotos) await baixarFaltantes(mesclado.dados, fotosRemotas);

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
    } else if (m === 'EXPIRADO') {
      mostrar('expirado', textoUltima() + 'Toque em Sincronizar para atualizar.');
      return;
    } else if (m.indexOf('LOGIN:') === 0) {
      if (jaConectou()) mostrar('expirado', 'Não foi possível conectar. Toque em Sincronizar para tentar de novo.');
      else mostrar('desconectado', 'Toque em "Entrar com Google" para conectar.');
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

  function textoUltima() {
    const u = Number(lsGet(LS.ultima));
    if (!u) return '';
    const d = new Date(u), hoje = new Date();
    const mesmoDia = d.toDateString() === hoje.toDateString();
    return 'Última sincronização: ' + (mesmoDia ? hora(u) : String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + ' ' + hora(u)) + '. ';
  }

  function agendar(ms) {
    if (!db || !configurado()) return;
    if (!navigator.onLine) { mostrar('offline', 'Sem conexão. As alterações ficam salvas no aparelho.'); return; }
    clearTimeout(temporizador);
    if (!tokenAindaVale()) {
      // Sem token válido não dá para sincronizar sem um toque; só avisa (os dados ficam no aparelho)
      if (jaConectou()) mostrar('expirado', textoUltima() + 'Toque em Sincronizar para atualizar.');
      return;
    }
    temporizador = setTimeout(function () { sincronizar(false); }, ms);
  }

  function iniciar(banco) {
    db = banco;
    if (!configurado()) {
      mostrar('config', 'Dados salvos neste aparelho');
      return;
    }
    carregarTokenGuardado();
    // Carrega o script de login antes, para o pop-up abrir na hora do toque no botão
    carregarGIS().catch(function () {});
    if (!jaConectou()) mostrar('desconectado', 'Dados só neste aparelho. Entre com o Google para sincronizar.');
    else if (tokenAindaVale()) mostrar('trabalhando', 'Conectando ao Drive...');
    else mostrar('expirado', textoUltima() + 'Toque em Sincronizar para atualizar.');

    db.aoMudarLocal(function () { agendar(3000); });
    if (window.Fotos) window.Fotos.aoMudar(function () { if (!sincronizando) agendar(3000); });
    window.addEventListener('online', function () { agendar(500); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && jaConectou()) agendar(500);
    });
    // Atualiza em segundo plano enquanto o app está aberto e o login ainda vale
    setInterval(function () {
      if (document.visibilityState === 'visible' && tokenAindaVale()) agendar(0);
    }, 60000);

    if (jaConectou() && tokenAindaVale()) agendar(300);
  }

  window.DriveSync = { iniciar: iniciar, sincronizar: sincronizar, mesclar: mesclar };
})(typeof window !== 'undefined' ? window : globalThis);
