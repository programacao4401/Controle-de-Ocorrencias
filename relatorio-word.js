// Relatório em Word (.docx) do Controle de Ocorrências, montado direto no aparelho.
//
// Estrutura:
// - Relatório geral: página de resumo com todas as ocorrências macro e, depois, cada
//   ocorrência macro em uma página nova, seguida de cada intervenção (micro) em uma
//   página própria, com as fotos.
// - Relatório por ocorrência: o mesmo, mas só para a ocorrência macro escolhida.
//
// Usa JSZip para empacotar o arquivo. Funciona no navegador e no Node (para testes).

(function (raiz) {
  'use strict';

  const TWIP_CM = 567;                    // 1 cm em twips
  const EMU_CM = 360000;                  // 1 cm em EMU (imagens)
  const LARG_UTIL = 11906 - 2 * 1134;     // A4 menos margens de 2 cm = 9638 twips
  const FOTO_LARG_MAX = 7.8 * EMU_CM;
  const FOTO_ALT_MAX = 6.4 * EMU_CM;
  const COR_ROTULO = 'EEF2F7';
  const COR_BORDA = 'BFC5CE';
  const COR_TITULO = '1F3B70';

  function x(texto) {
    if (texto === undefined || texto === null) return '';
    return String(texto)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Texto com quebras de linha preservadas
  function runs(texto, props) {
    const rPr = props ? '<w:rPr>' + props + '</w:rPr>' : '';
    const linhas = String(texto === undefined || texto === null ? '' : texto).split(/\r?\n/);
    return linhas.map(function (l, i) {
      return '<w:r>' + rPr + (i > 0 ? '<w:br/>' : '') + '<w:t xml:space="preserve">' + x(l) + '</w:t></w:r>';
    }).join('');
  }

  function par(conteudo, opcoes) {
    opcoes = opcoes || {};
    let pPr = '';
    if (opcoes.estilo) pPr += '<w:pStyle w:val="' + opcoes.estilo + '"/>';
    if (opcoes.quebraPagina) pPr += '<w:pageBreakBefore/>';
    if (opcoes.manterProximo) pPr += '<w:keepNext/>';
    if (opcoes.espaco) pPr += '<w:spacing ' + opcoes.espaco + '/>';
    if (opcoes.alinhar) pPr += '<w:jc w:val="' + opcoes.alinhar + '"/>';
    return '<w:p>' + (pPr ? '<w:pPr>' + pPr + '</w:pPr>' : '') + conteudo + '</w:p>';
  }

  function bordas(cor, valor) {
    valor = valor || 'single';
    return ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(function (l) {
      return '<w:' + l + ' w:val="' + valor + '" w:sz="4" w:space="0" w:color="' + cor + '"/>';
    }).join('');
  }

  function celula(conteudoXml, largura, opcoes) {
    opcoes = opcoes || {};
    let tcPr = '<w:tcW w:w="' + largura + '" w:type="dxa"/>';
    if (opcoes.fundo) tcPr += '<w:shd w:val="clear" w:color="auto" w:fill="' + opcoes.fundo + '"/>';
    if (opcoes.vAlinhar) tcPr += '<w:vAlign w:val="' + opcoes.vAlinhar + '"/>';
    return '<w:tc><w:tcPr>' + tcPr + '</w:tcPr>' + (conteudoXml || par('')) + '</w:tc>';
  }

  function tabela(larguras, linhasXml, opcoes) {
    opcoes = opcoes || {};
    const semBorda = opcoes.semBorda;
    return '<w:tbl><w:tblPr>' +
      '<w:tblW w:w="' + larguras.reduce(function (a, b) { return a + b; }, 0) + '" w:type="dxa"/>' +
      '<w:tblBorders>' + (semBorda ? bordas('auto', 'nil') : bordas(COR_BORDA)) + '</w:tblBorders>' +
      '<w:tblLayout w:type="fixed"/>' +
      '<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar>' +
      '</w:tblPr><w:tblGrid>' + larguras.map(function (w) { return '<w:gridCol w:w="' + w + '"/>'; }).join('') + '</w:tblGrid>' +
      linhasXml.join('') + '</w:tbl>';
  }

  function linha(celulasXml, cabecalho) {
    return '<w:tr>' + (cabecalho ? '<w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>' : '<w:trPr><w:cantSplit/></w:trPr>') + celulasXml.join('') + '</w:tr>';
  }

  // Tabela "rótulo | valor" com os campos de um registro
  function tabelaCampos(pares) {
    const w1 = 2600, w2 = LARG_UTIL - w1;
    return tabela([w1, w2], pares.map(function (p) {
      return linha([
        celula(par(runs(p[0], '<w:b/>'), { espaco: 'w:before="0" w:after="0"' }), w1, { fundo: COR_ROTULO }),
        celula(par(runs(p[1] || '-'), { espaco: 'w:before="0" w:after="0"' }), w2)
      ]);
    }));
  }

  function statusTexto(r) { return r.dataTermino ? 'Encerrada' : 'Aberta'; }

  // Etapa da intervenção registrada mais recentemente
  function etapaAtual(o) {
    const ints = (o.intervencoes || []).filter(function (i) { return i.etapa; });
    if (!ints.length) return o.etapaAtual || '';
    return ints.slice().sort(function (a, b) { return (a.criadoEm || 0) - (b.criadoEm || 0); })[ints.length - 1].etapa;
  }

  // ---------------------------------------------------------------
  // Montagem
  // ---------------------------------------------------------------

  function criarContexto(obterFoto) {
    return { imagens: [], proximoDocPr: 1, obterFoto: obterFoto };
  }

  async function blocoFotos(ctx, fotos, titulo) {
    if (!fotos || !fotos.length) return '';
    let xml = par(runs(titulo, '<w:b/><w:color w:val="' + COR_TITULO + '"/>'), { estilo: 'Rotulo', manterProximo: true });
    const metade = Math.floor(LARG_UTIL / 2);
    const celulas = [];
    for (let i = 0; i < fotos.length; i++) {
      const ref = fotos[i];
      let foto = null;
      try { foto = await ctx.obterFoto(ref.id); } catch (e) { foto = null; }
      let conteudo;
      if (foto && foto.dados) {
        const larg = foto.larg || ref.larg || 4, alt = foto.alt || ref.alt || 3;
        const escala = Math.min(FOTO_LARG_MAX / larg, FOTO_ALT_MAX / alt);
        const cx = Math.round(larg * escala), cy = Math.round(alt * escala);
        const n = ctx.imagens.length + 1;
        const rId = 'rIdImg' + n;
        ctx.imagens.push({ rId: rId, arquivo: 'media/foto' + n + '.jpeg', dados: foto.dados });
        const docPr = ctx.proximoDocPr++;
        const desenho =
          '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
          '<wp:extent cx="' + cx + '" cy="' + cy + '"/><wp:effectExtent l="0" t="0" r="0" b="0"/>' +
          '<wp:docPr id="' + docPr + '" name="Foto ' + docPr + '"/>' +
          '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
          '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>' +
          '<pic:nvPicPr><pic:cNvPr id="' + docPr + '" name="foto' + n + '.jpeg"/><pic:cNvPicPr/></pic:nvPicPr>' +
          '<pic:blipFill><a:blip r:embed="' + rId + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
          '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
          '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
        conteudo = par(desenho, { alinhar: 'center', espaco: 'w:before="0" w:after="40"' }) +
          par(runs('Foto ' + (i + 1), '<w:sz w:val="16"/><w:color w:val="6B7280"/>'), { alinhar: 'center', espaco: 'w:before="0" w:after="0"' });
      } else {
        conteudo = par(runs('Foto ' + (i + 1) + ': ainda não está neste aparelho. Sincronize e gere o relatório de novo.', '<w:i/><w:sz w:val="18"/><w:color w:val="9CA3AF"/>'), { alinhar: 'center' });
      }
      celulas.push(celula(conteudo, metade, { vAlinhar: 'center' }));
    }
    const linhas = [];
    for (let i = 0; i < celulas.length; i += 2) {
      linhas.push(linha([celulas[i], celulas[i + 1] || celula(par(''), metade)]));
    }
    return xml + tabela([metade, metade], linhas, { semBorda: true });
  }

  function tabelaResumoMacros(ocorrencias) {
    const larg = [1250, 1450, 1300, 1500, 1300, 1300, 1000, 538];
    const titulos = ['Código', 'Máquina', 'Responsável', 'Etapa atual', 'Início', 'Término', 'Status', 'Int.'];
    const esp = 'w:before="0" w:after="0"';
    const cab = linha(titulos.map(function (t, i) {
      return celula(par(runs(t, '<w:b/><w:color w:val="FFFFFF"/><w:sz w:val="18"/>'), { espaco: esp }), larg[i], { fundo: COR_TITULO });
    }), true);
    const corpo = ocorrencias.map(function (o) {
      const vals = [o.codigo, o.maquina, o.responsavel, etapaAtual(o), o.dataInicio, o.dataTermino, statusTexto(o), String((o.intervencoes || []).length)];
      return linha(vals.map(function (v, i) {
        return celula(par(runs(v || '-', '<w:sz w:val="18"/>'), { espaco: esp }), larg[i]);
      }));
    });
    return tabela(larg, [cab].concat(corpo));
  }

  function tabelaResumoIntervencoes(lista) {
    const larg = [450, 1600, 2788, 1600, 1600, 1600];
    const esp = 'w:before="0" w:after="0"';
    const cab = linha(['Nº', 'Etapa', 'Departamento / Descrição', 'Responsável', 'Início', 'Término'].map(function (t, i) {
      return celula(par(runs(t, '<w:b/><w:color w:val="FFFFFF"/><w:sz w:val="18"/>'), { espaco: esp }), larg[i], { fundo: COR_TITULO });
    }), true);
    const corpo = lista.map(function (it, n) {
      const desc = (it.departamento || '-') + (it.descricao ? '\n' + resumir(it.descricao, 90) : '');
      const vals = [String(n + 1), it.etapa, desc, it.responsavel, it.dataInicio, it.dataTermino || 'Aberta'];
      return linha(vals.map(function (v, i) {
        return celula(par(runs(v || '-', '<w:sz w:val="18"/>'), { espaco: esp }), larg[i]);
      }));
    });
    return tabela(larg, [cab].concat(corpo));
  }

  function resumir(t, n) { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; }

  async function secaoMacro(ctx, o, quebra) {
    let xml = par(runs('Ocorrência ' + (o.codigo || '')), { estilo: 'Titulo1', quebraPagina: quebra });
    xml += tabelaCampos([
      ['Código', o.codigo], ['Máquina', o.maquina], ['Responsável', o.responsavel],
      ['Etapa atual', etapaAtual(o)],
      ['Data de início', o.dataInicio], ['Data de término', o.dataTermino], ['Status', statusTexto(o)],
      ['Intervenções', String((o.intervencoes || []).length)]
    ]);
    xml += await blocoFotos(ctx, o.fotos, 'Fotos da ocorrência');
    const ints = o.intervencoes || [];
    xml += par(runs('Intervenções registradas', '<w:b/><w:color w:val="' + COR_TITULO + '"/>'), { estilo: 'Rotulo', manterProximo: true });
    if (ints.length) {
      xml += tabelaResumoIntervencoes(ints);
      xml += par(runs('Cada intervenção está detalhada nas páginas seguintes.', '<w:i/><w:sz w:val="18"/><w:color w:val="6B7280"/>'));
    } else {
      xml += par(runs('Nenhuma intervenção registrada.', '<w:i/>'));
    }
    for (let i = 0; i < ints.length; i++) {
      xml += await secaoIntervencao(ctx, o, ints[i], i + 1, ints.length);
    }
    return xml;
  }

  async function secaoIntervencao(ctx, o, it, n, total) {
    let xml = par(runs('Intervenção ' + n + ' de ' + total + (it.etapa ? ' · ' + it.etapa : '')), { estilo: 'Titulo2', quebraPagina: true });
    xml += par(runs('Ocorrência ' + (o.codigo || '') + ' · Máquina ' + (o.maquina || '-'), '<w:color w:val="6B7280"/>'), { espaco: 'w:before="0" w:after="160"' });
    xml += tabelaCampos([
      ['Etapa', it.etapa], ['Departamento', it.departamento], ['Responsável', it.responsavel],
      ['Data de início', it.dataInicio], ['Data de término', it.dataTermino], ['Status', statusTexto(it)]
    ]);
    xml += par(runs('Descrição', '<w:b/><w:color w:val="' + COR_TITULO + '"/>'), { estilo: 'Rotulo', manterProximo: true });
    xml += par(runs(it.descricao || '-'));
    xml += par(runs('Observações (solução)', '<w:b/><w:color w:val="' + COR_TITULO + '"/>'), { estilo: 'Rotulo', manterProximo: true });
    xml += par(runs(it.observacoes || '-'));
    xml += await blocoFotos(ctx, it.fotos, 'Fotos desta intervenção');
    return xml;
  }

  // ---------------------------------------------------------------
  // Partes fixas do pacote .docx
  // ---------------------------------------------------------------

  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
    'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
    'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
  const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

  function estilos() {
    return XML + '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="pt-BR"/></w:rPr></w:rPrDefault>' +
      '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Titulo"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="80"/></w:pPr><w:rPr><w:b/><w:color w:val="' + COR_TITULO + '"/><w:sz w:val="40"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Titulo1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="0" w:after="200"/><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="4" w:color="' + COR_TITULO + '"/></w:pBdr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="' + COR_TITULO + '"/><w:sz w:val="32"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Titulo2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="0" w:after="40"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:color w:val="' + COR_TITULO + '"/><w:sz w:val="28"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Rotulo"><w:name w:val="Rotulo"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/></w:pPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Rodape"><w:name w:val="footer"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/></w:pPr><w:rPr><w:sz w:val="16"/><w:color w:val="6B7280"/></w:rPr></w:style>' +
      '</w:styles>';
  }

  function rodape(geradoEm) {
    const campo = function (nome) {
      return '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ' + nome + ' </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
    };
    return XML + '<w:ftr ' + NS + '>' +
      '<w:p><w:pPr><w:pStyle w:val="Rodape"/><w:tabs><w:tab w:val="right" w:pos="' + LARG_UTIL + '"/></w:tabs></w:pPr>' +
      runs('Controle de Ocorrências · gerado em ' + geradoEm) + '<w:r><w:tab/></w:r>' +
      runs('Página ') + campo('PAGE') + runs(' de ') + campo('NUMPAGES') +
      '</w:p></w:ftr>';
  }

  function tiposConteudo() {
    return XML + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Default Extension="jpeg" ContentType="image/jpeg"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' +
      '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
      '</Types>';
  }

  function relsRaiz() {
    return XML + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
      '</Relationships>';
  }

  function relsDocumento(imagens) {
    return XML + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rIdEstilos" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '<Relationship Id="rIdConfig" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>' +
      '<Relationship Id="rIdRodape" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>' +
      imagens.map(function (im) {
        return '<Relationship Id="' + im.rId + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="' + im.arquivo + '"/>';
      }).join('') +
      '</Relationships>';
  }

  function configuracoes() {
    return XML + '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:updateFields w:val="true"/><w:defaultTabStop w:val="708"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>' +
      '</w:settings>';
  }

  function propriedades(titulo) {
    const agora = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    return {
      core: XML + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
        '<dc:title>' + x(titulo) + '</dc:title><dc:creator>Controle de Ocorrências</dc:creator>' +
        '<dcterms:created xsi:type="dcterms:W3CDTF">' + agora + '</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">' + agora + '</dcterms:modified>' +
        '</cp:coreProperties>',
      app: XML + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Controle de Ocorrências</Application></Properties>'
    };
  }

  // ---------------------------------------------------------------
  // API
  // ---------------------------------------------------------------

  // opcoes: { tipo: 'geral' | 'ocorrencia', ocorrencias: [...com intervencoes e fotos],
  //           obterFoto: async id => { dados, larg, alt } | null, geradoEm: 'dd/mm/aaaa hh:mm',
  //           JSZip (opcional), saida: 'blob' | 'nodebuffer' }
  async function gerar(opcoes) {
    const Zip = opcoes.JSZip || raiz.JSZip;
    if (!Zip) throw new Error('A biblioteca de compactação (JSZip) não carregou.');
    const ctx = criarContexto(opcoes.obterFoto || function () { return Promise.resolve(null); });
    const ocorrencias = opcoes.ocorrencias || [];
    const geradoEm = opcoes.geradoEm || '';
    let corpo = '';
    let titulo;

    if (opcoes.tipo === 'geral') {
      titulo = 'Relatório Geral de Ocorrências';
      const abertas = ocorrencias.filter(function (o) { return !o.dataTermino; }).length;
      const totalInt = ocorrencias.reduce(function (s, o) { return s + (o.intervencoes || []).length; }, 0);
      corpo += par(runs(titulo), { estilo: 'Titulo' });
      corpo += par(runs('Gerado em ' + geradoEm, '<w:color w:val="6B7280"/>'), { espaco: 'w:before="0" w:after="240"' });
      corpo += tabelaCampos([
        ['Ocorrências macro', String(ocorrencias.length)],
        ['Abertas / encerradas', abertas + ' / ' + (ocorrencias.length - abertas)],
        ['Intervenções registradas', String(totalInt)]
      ]);
      corpo += par(runs('Resumo das ocorrências', '<w:b/><w:color w:val="' + COR_TITULO + '"/>'), { estilo: 'Rotulo', manterProximo: true });
      corpo += ocorrencias.length ? tabelaResumoMacros(ocorrencias) : par(runs('Nenhuma ocorrência cadastrada.', '<w:i/>'));
      for (let i = 0; i < ocorrencias.length; i++) corpo += await secaoMacro(ctx, ocorrencias[i], true);
    } else {
      const o = ocorrencias[0];
      if (!o) throw new Error('Ocorrência não encontrada.');
      titulo = 'Relatório da Ocorrência ' + (o.codigo || '');
      corpo += par(runs('Relatório de Ocorrência'), { estilo: 'Titulo' });
      corpo += par(runs('Gerado em ' + geradoEm, '<w:color w:val="6B7280"/>'), { espaco: 'w:before="0" w:after="240"' });
      corpo += await secaoMacro(ctx, o, false);
    }

    const sect = '<w:sectPr><w:footerReference w:type="default" r:id="rIdRodape"/>' +
      '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr>';
    const documento = XML + '<w:document ' + NS + '><w:body>' + corpo + sect + '</w:body></w:document>';

    const zip = new Zip();
    const props = propriedades(titulo);
    zip.file('[Content_Types].xml', tiposConteudo());
    zip.file('_rels/.rels', relsRaiz());
    zip.file('docProps/core.xml', props.core);
    zip.file('docProps/app.xml', props.app);
    zip.file('word/document.xml', documento);
    zip.file('word/styles.xml', estilos());
    zip.file('word/settings.xml', configuracoes());
    zip.file('word/footer1.xml', rodape(geradoEm));
    zip.file('word/_rels/document.xml.rels', relsDocumento(ctx.imagens));
    ctx.imagens.forEach(function (im) { zip.file('word/' + im.arquivo, im.dados); });

    return zip.generateAsync({
      type: opcoes.saida || 'blob',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      compression: 'DEFLATE'
    });
  }

  const api = { gerar: gerar };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  raiz.RelatorioWord = api;
})(typeof window !== 'undefined' ? window : globalThis);
