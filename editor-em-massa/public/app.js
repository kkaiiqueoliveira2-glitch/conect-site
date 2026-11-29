/* Editor em Massa: interface. Conversa com o servidor local em /api. */
(function () {
  'use strict';

  const D = window.Desenho;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  const estado = {
    sistema: null,
    perfis: [],
    perfilId: null,
    imagens: { avatar: null, logo: null },
    configSemPerfil: D.mesclar({}),
    videos: [],
    marcados: new Set(),
    frases: lerLocal('editor-frases', {}),
    selecionado: null,
    quadro: null,
    fila: null,
    statusPorCaminho: new Map(),
    acompanhando: false,
  };

  const canvasPreviaBase = document.createElement('canvas');
  const canvasPreviaTopo = document.createElement('canvas');

  // ------------------------------------------------------------ utilidades

  function lerLocal(chave, padrao) {
    try {
      const v = localStorage.getItem(chave);
      return v ? JSON.parse(v) : padrao;
    } catch {
      return padrao;
    }
  }

  function gravarLocal(chave, valor) {
    try {
      localStorage.setItem(chave, JSON.stringify(valor));
    } catch {
      // navegador sem armazenamento: segue sem lembrar
    }
  }

  async function api(metodo, url, corpo, tipo) {
    const opcoes = { method: metodo, headers: {} };
    if (corpo instanceof Blob) {
      opcoes.body = corpo;
      opcoes.headers['Content-Type'] = tipo || corpo.type || 'application/octet-stream';
    } else if (corpo !== undefined) {
      opcoes.body = JSON.stringify(corpo);
      opcoes.headers['Content-Type'] = 'application/json';
    }
    const r = await fetch(url, opcoes);
    const texto = await r.text();
    let dados = null;
    try {
      dados = texto ? JSON.parse(texto) : null;
    } catch {
      dados = texto;
    }
    if (!r.ok) throw new Error((dados && dados.erro) || `Erro ${r.status}`);
    return dados;
  }

  let timerAviso;
  function avisar(mensagem, erro) {
    const el = $('#aviso');
    el.textContent = mensagem;
    el.classList.toggle('erro', Boolean(erro));
    el.hidden = false;
    clearTimeout(timerAviso);
    timerAviso = setTimeout(() => (el.hidden = true), erro ? 7000 : 3500);
  }

  function carregarImagem(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  function paraBlob(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Não consegui gerar a imagem da camada.'))), 'image/png');
    });
  }

  function formatarDuracao(s) {
    s = Math.round(s || 0);
    const m = Math.floor(s / 60);
    return `${m}:${String(s % 60).padStart(2, '0')}`;
  }

  function formatarTempo(ms) {
    let s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s`;
    const h = Math.floor(s / 3600);
    s -= h * 3600;
    const m = Math.floor(s / 60);
    if (h) return `${h}h ${m}min`;
    return `${m}min ${s % 60}s`;
  }

  function formatarTamanho(bytes) {
    if (!bytes) return '';
    const mb = bytes / (1024 * 1024);
    return mb >= 1 ? `${mb.toFixed(1).replace('.', ',')} MB` : `${Math.round(bytes / 1024)} KB`;
  }

  function lerCaminho(obj, caminho) {
    return caminho.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
  }

  function gravarCaminho(obj, caminho, valor) {
    const partes = caminho.split('.');
    let o = obj;
    for (let i = 0; i < partes.length - 1; i++) {
      if (typeof o[partes[i]] !== 'object' || o[partes[i]] === null) o[partes[i]] = {};
      o = o[partes[i]];
    }
    o[partes[partes.length - 1]] = valor;
  }

  function embaralhar(lista) {
    const a = lista.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // ------------------------------------------------------------ perfil

  function perfilAtual() {
    return estado.perfis.find((p) => p.id === estado.perfilId) || null;
  }

  function configAtual() {
    const p = perfilAtual();
    return D.mesclar(p ? p.config : estado.configSemPerfil);
  }

  const pendentes = {};
  const timersPerfil = {};
  function salvarPerfilDepois(id, campos) {
    pendentes[id] = { ...(pendentes[id] || {}), ...campos };
    clearTimeout(timersPerfil[id]);
    timersPerfil[id] = setTimeout(async () => {
      const envio = pendentes[id];
      delete pendentes[id];
      try {
        await api('PUT', `/api/perfis/${id}`, envio);
      } catch (e) {
        avisar(`Não salvei o perfil: ${e.message}`, true);
      }
    }, 500);
  }

  /** Manda já o que está esperando. Na saída da página usa keepalive, para não perder a última mudança. */
  function enviarPendentes(saindo) {
    for (const id of Object.keys(pendentes)) {
      clearTimeout(timersPerfil[id]);
      const envio = pendentes[id];
      delete pendentes[id];
      fetch(`/api/perfis/${id}`, {
        method: 'PUT',
        keepalive: Boolean(saindo),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(envio),
      }).catch(() => {});
    }
  }

  function renderizarPerfis() {
    const sel = $('#perfil-sel');
    sel.textContent = '';
    if (!estado.perfis.length) {
      const op = new Option('Nenhum perfil ainda', '');
      op.disabled = true;
      sel.append(op);
    }
    for (const p of estado.perfis) sel.append(new Option(`${p.nome} (@${p.arroba})`, p.id));
    sel.value = estado.perfilId || '';

    const p = perfilAtual();
    $('#perfil-form').classList.toggle('desativado', !p);
    for (const el of $$('[data-perfil]')) {
      const campo = el.dataset.perfil;
      if (el.type === 'checkbox') el.checked = Boolean(p && p[campo]);
      else el.value = p ? p[campo] || '' : '';
    }
    for (const el of $$('#perfil-form input, #perfil-form button')) el.disabled = !p;
  }

  function atualizarMiniaturas() {
    const p = perfilAtual();
    for (const tipo of ['avatar', 'logo']) {
      const mini = $(`#mini-${tipo}`);
      mini.textContent = '';
      if (p && p[tipo]) {
        const img = document.createElement('img');
        img.alt = '';
        img.src = `/api/perfis/${p.id}/imagem?tipo=${tipo}&v=${p[tipo].versao}`;
        mini.append(img);
      }
    }
  }

  async function carregarImagensPerfil() {
    const p = perfilAtual();
    const imagens = { avatar: null, logo: null };
    if (p) {
      for (const tipo of ['avatar', 'logo']) {
        if (p[tipo]) imagens[tipo] = await carregarImagem(`/api/perfis/${p.id}/imagem?tipo=${tipo}&v=${p[tipo].versao}`);
      }
    }
    if (perfilAtual() === p) estado.imagens = imagens;
    atualizarMiniaturas();
  }

  async function trocarPerfil(id) {
    estado.perfilId = id || null;
    gravarLocal('editor-perfil', estado.perfilId);
    renderizarPerfis();
    preencherControles();
    await carregarImagensPerfil();
    voltarParaImagem();
    desenharPrevia();
  }

  async function novoPerfil() {
    const botao = $('#perfil-novo');
    botao.disabled = true;
    try {
      const config = configAtual();
      const p = await api('POST', '/api/perfis', { nome: 'Novo perfil', arroba: 'perfil' });
      p.config = config;
      await api('PUT', `/api/perfis/${p.id}`, { config });
      estado.perfis.push(p);
      await trocarPerfil(p.id);
      const nome = $('[data-perfil="nome"]');
      nome.focus();
      nome.select();
    } catch (e) {
      avisar(e.message, true);
    } finally {
      botao.disabled = false;
    }
  }

  async function excluirPerfil() {
    const p = perfilAtual();
    if (!p) return;
    if (!confirm(`Excluir o perfil "${p.nome}"? A foto e a marca d'água dele também serão apagadas.`)) return;
    try {
      await api('DELETE', `/api/perfis/${p.id}`);
      estado.perfis = estado.perfis.filter((x) => x.id !== p.id);
      await trocarPerfil(estado.perfis[0] ? estado.perfis[0].id : null);
    } catch (e) {
      avisar(e.message, true);
    }
  }

  function substituirPerfil(atualizado) {
    const i = estado.perfis.findIndex((x) => x.id === atualizado.id);
    if (i >= 0) {
      // Nome, @, selo e layout locais são sempre os mais novos (o salvamento
      // espera meio segundo); do servidor só vêm as imagens.
      const local = estado.perfis[i];
      estado.perfis[i] = { ...atualizado, nome: local.nome, arroba: local.arroba, verificado: local.verificado, config: local.config };
    }
  }

  async function enviarImagem(input) {
    const arquivo = input.files && input.files[0];
    const tipo = input.dataset.upload;
    input.value = '';
    const p = perfilAtual();
    if (!arquivo) return;
    if (!p) return avisar('Crie um perfil primeiro.', true);
    try {
      substituirPerfil(await api('POST', `/api/perfis/${p.id}/imagem?tipo=${tipo}`, arquivo, arquivo.type));
      await carregarImagensPerfil();
      voltarParaImagem();
      desenharPrevia();
      avisar(tipo === 'logo' ? "Marca d'água salva." : 'Foto salva.');
    } catch (e) {
      avisar(e.message, true);
    }
  }

  async function removerImagem(tipo) {
    const p = perfilAtual();
    if (!p || !p[tipo]) return;
    try {
      substituirPerfil(await api('DELETE', `/api/perfis/${p.id}/imagem?tipo=${tipo}`));
      await carregarImagensPerfil();
      desenharPrevia();
    } catch (e) {
      avisar(e.message, true);
    }
  }

  // ------------------------------------------------------------ controles

  function preencherControles() {
    const cfg = configAtual();
    for (const el of $$('[data-cfg]')) {
      const v = lerCaminho(cfg, el.dataset.cfg);
      if (el.type === 'radio') el.checked = String(v) === el.value;
      else if (el.type === 'checkbox') el.checked = Boolean(v);
      else el.value = v == null ? '' : String(v);
    }
    atualizarRotulos(cfg);
    alternarModo(cfg);
  }

  function atualizarRotulos(cfg) {
    for (const o of $$('output[data-saida]')) {
      const chave = o.dataset.saida;
      const v = lerCaminho(cfg, chave);
      const porcento = chave === 'marca.largura' || chave === 'marca.opacidade';
      o.textContent = porcento ? `${v}%` : `${chave === 'deslocamento' && v > 0 ? '+' : ''}${v}px`;
    }
  }

  function alternarModo(cfg) {
    for (const el of $$('[data-somente]')) el.hidden = el.dataset.somente !== cfg.modo;
  }

  function aplicarControle(el) {
    const caminho = el.dataset.cfg;
    let valor;
    if (el.type === 'checkbox') valor = el.checked;
    else if (el.type === 'radio') {
      if (!el.checked) return;
      valor = el.value;
    } else if (el.type === 'range' || el.type === 'number' || caminho === 'crf' || caminho === 'fps') valor = Number(el.value) || 0;
    else valor = el.value;

    const cfg = configAtual();
    gravarCaminho(cfg, caminho, valor);
    const p = perfilAtual();
    if (p) {
      p.config = cfg;
      salvarPerfilDepois(p.id, { config: cfg });
    } else estado.configSemPerfil = cfg;
    atualizarRotulos(cfg);
    alternarModo(cfg);
    voltarParaImagem();
    desenharPrevia();
  }

  // ------------------------------------------------------------ prévia

  let quadroPedido = false;
  function desenharPrevia() {
    if (quadroPedido) return;
    quadroPedido = true;
    requestAnimationFrame(() => {
      quadroPedido = false;
      const canvas = $('#previa');
      const ctx = canvas.getContext('2d');
      const cfg = configAtual();
      const p = perfilAtual() || { nome: 'Nome do perfil', arroba: 'perfil' };
      const frase = estado.selecionado ? estado.frases[estado.selecionado] || '' : 'Sua frase aparece aqui 😂';
      const layout = D.desenharBase(canvasPreviaBase, cfg, p, estado.imagens, frase);
      ctx.clearRect(0, 0, D.W, D.H);
      ctx.drawImage(canvasPreviaBase, 0, 0);
      if (estado.quadro) D.desenharQuadro(ctx, estado.quadro, layout.rect, cfg.ajuste);
      else D.desenharAreaVazia(ctx, layout.rect);
      if (D.desenharTopo(canvasPreviaTopo, cfg, estado.imagens, layout.rect)) ctx.drawImage(canvasPreviaTopo, 0, 0);
    });
  }

  function voltarParaImagem() {
    const video = $('#previa-video');
    if (video.hidden) return;
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.hidden = true;
    $('#btn-previa-imagem').hidden = true;
  }

  async function selecionar(caminho) {
    if (estado.selecionado === caminho && estado.quadro) return;
    estado.selecionado = caminho || null;
    for (const tr of $$('#lista tr')) tr.classList.toggle('ativo', tr.dataset.caminho === caminho);
    const v = estado.videos.find((x) => x.caminho === caminho);
    $('#previa-nome').textContent = v ? v.nome : 'Nenhum vídeo selecionado';
    voltarParaImagem();
    estado.quadro = null;
    desenharPrevia();
    if (!v || !v.temVideo) return;
    const img = await carregarImagem(`/api/quadro?caminho=${encodeURIComponent(caminho)}`);
    if (estado.selecionado !== caminho) return;
    estado.quadro = img;
    desenharPrevia();
  }

  function opcoesDe(cfg, p) {
    return {
      ajuste: cfg.ajuste,
      fps: cfg.fps,
      crf: cfg.crf,
      codificador: cfg.codificador,
      duracaoMax: cfg.duracaoMax,
      prefixo: p ? p.arroba : '',
    };
  }

  function montarLegenda(cfg, p, frase) {
    return String(cfg.legendaPadrao || '')
      .split('{frase}').join(frase)
      .split('{arroba}').join(p ? p.arroba : '')
      .split('{nome}').join(p ? p.nome : '')
      .trim();
  }

  /**
   * Desenha e envia as camadas de cada vídeo. Vídeos com a mesma frase
   * reaproveitam a mesma camada, então 300 vídeos sem frase viram 1 PNG.
   */
  async function prepararItens(videos, cfg, p) {
    const canvasBase = $('#trabalho-base');
    const canvasTopo = $('#trabalho-topo');
    const bases = new Map();
    const topos = new Map();
    const itens = [];
    for (const v of videos) {
      const frase = (estado.frases[v.caminho] || '').trim();
      const fraseNaTela = cfg.modo === 'post' ? frase : '';
      let base = bases.get(fraseNaTela);
      if (!base) {
        const layout = D.desenharBase(canvasBase, cfg, p, estado.imagens, fraseNaTela);
        const { id } = await api('POST', '/api/camada', await paraBlob(canvasBase), 'image/png');
        base = { id, rect: layout.rect };
        bases.set(fraseNaTela, base);
      }
      const chave = JSON.stringify(base.rect);
      if (!topos.has(chave)) {
        const temMarca = D.desenharTopo(canvasTopo, cfg, estado.imagens, base.rect);
        topos.set(chave, temMarca ? (await api('POST', '/api/camada', await paraBlob(canvasTopo), 'image/png')).id : null);
      }
      itens.push({ caminho: v.caminho, base: base.id, topo: topos.get(chave), rect: base.rect, frase, legenda: montarLegenda(cfg, p, frase) });
    }
    return itens;
  }

  function conferirAntes() {
    if (!estado.sistema || !estado.sistema.ffmpeg) {
      avisar('O FFmpeg não foi encontrado neste computador. Veja o README, seção "FFmpeg não encontrado".', true);
      return null;
    }
    const p = perfilAtual();
    if (!p) {
      avisar('Crie ou escolha um perfil antes.', true);
      return null;
    }
    const cfg = configAtual();
    if (cfg.marca.ativa && !estado.imagens.logo) {
      avisar("A marca d'água está ligada, mas este perfil não tem logo. Envie a logo ou desligue a marca d'água.", true);
      return null;
    }
    return { p, cfg };
  }

  async function previaVideo() {
    const v = estado.videos.find((x) => x.caminho === estado.selecionado);
    if (!v) return avisar('Selecione um vídeo na lista.', true);
    const ok = conferirAntes();
    if (!ok) return;
    const botao = $('#btn-previa-video');
    botao.disabled = true;
    botao.textContent = 'Gerando prévia…';
    try {
      const [item] = await prepararItens([v], ok.cfg, ok.p);
      const r = await api('POST', '/api/previa', { item, opcoes: opcoesDe(ok.cfg, ok.p) });
      const video = $('#previa-video');
      video.src = r.url;
      video.hidden = false;
      $('#btn-previa-imagem').hidden = false;
      video.play().catch(() => {});
    } catch (e) {
      if (!/substituída/i.test(e.message)) avisar(e.message, true);
    } finally {
      botao.disabled = false;
      botao.textContent = 'Prévia em vídeo (5s)';
    }
  }

  // ------------------------------------------------------------ lista de vídeos

  async function salvarAjustes(campos) {
    try {
      await api('PUT', '/api/ajustes', campos);
    } catch (e) {
      avisar(e.message, true);
    }
  }

  async function carregarVideos() {
    const botao = $('#btn-atualizar');
    const pasta = $('#pasta-entrada').value.trim();
    botao.disabled = true;
    botao.textContent = 'Lendo…';
    try {
      if (pasta) await salvarAjustes({ pastaEntrada: pasta });
      const r = await api('POST', '/api/videos/listar', { pasta });
      $('#pasta-entrada').value = r.pasta;
      const anteriores = new Set(estado.videos.map((v) => v.caminho));
      estado.videos = r.videos;
      for (const v of r.videos) {
        if (!anteriores.has(v.caminho) && v.temVideo) estado.marcados.add(v.caminho);
      }
      const existentes = new Set(r.videos.map((v) => v.caminho));
      for (const c of Array.from(estado.marcados)) if (!existentes.has(c)) estado.marcados.delete(c);
      renderizarLista();
      if (!existentes.has(estado.selecionado)) {
        const primeiro = r.videos.find((v) => v.temVideo);
        estado.quadro = null;
        await selecionar(primeiro ? primeiro.caminho : null);
      }
    } catch (e) {
      avisar(e.message, true);
    } finally {
      botao.disabled = false;
      botao.textContent = 'Carregar';
    }
  }

  function renderizarLista() {
    const corpo = $('#lista');
    corpo.textContent = '';
    const frag = document.createDocumentFragment();
    for (const v of estado.videos) {
      const tr = document.createElement('tr');
      tr.dataset.caminho = v.caminho;
      if (v.caminho === estado.selecionado) tr.classList.add('ativo');

      const tdCheck = document.createElement('td');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.className = 'marcar';
      check.checked = estado.marcados.has(v.caminho);
      check.disabled = !v.temVideo;
      check.setAttribute('aria-label', `Marcar ${v.nome}`);
      tdCheck.append(check);

      const tdNome = document.createElement('td');
      const nome = document.createElement('div');
      nome.className = 'nome-video';
      nome.textContent = v.nome;
      const detalhe = document.createElement('div');
      detalhe.className = 'detalhe-video';
      detalhe.textContent = v.temVideo
        ? [formatarDuracao(v.duracao), formatarTamanho(v.tamanho), v.temAudio ? '' : 'sem áudio'].filter(Boolean).join(' · ')
        : 'não consegui ler este arquivo';
      tdNome.append(nome, detalhe);

      const tdFrase = document.createElement('td');
      const frase = document.createElement('input');
      frase.type = 'text';
      frase.className = 'frase';
      frase.placeholder = 'Frase deste vídeo';
      frase.value = estado.frases[v.caminho] || '';
      frase.setAttribute('aria-label', `Frase de ${v.nome}`);
      tdFrase.append(frase);

      const tdStatus = document.createElement('td');
      const status = document.createElement('div');
      status.className = 'status';
      tdStatus.append(status);

      tr.append(tdCheck, tdNome, tdFrase, tdStatus);
      frag.append(tr);
    }
    corpo.append(frag);
    $('#lista-vazia').hidden = estado.videos.length > 0;
    atualizarContador();
    atualizarStatusLinhas();
  }

  function atualizarContador() {
    const total = estado.videos.length;
    $('#contador').textContent = total ? `· ${estado.marcados.size} de ${total} marcados` : '';
    const todos = $('#marcar-todos');
    const legiveis = estado.videos.filter((v) => v.temVideo).length;
    todos.checked = legiveis > 0 && estado.marcados.size === legiveis;
    todos.indeterminate = estado.marcados.size > 0 && estado.marcados.size < legiveis;
  }

  const ROTULOS = { 'na fila': 'Na fila', processando: 'Processando', pronto: 'Pronto', erro: 'Erro', cancelado: 'Cancelado' };

  function atualizarStatusLinhas() {
    for (const tr of $$('#lista tr')) {
      const el = tr.querySelector('.status');
      const item = estado.statusPorCaminho.get(tr.dataset.caminho);
      el.className = 'status';
      el.textContent = '';
      el.title = '';
      if (!item) {
        el.textContent = '—';
        continue;
      }
      el.classList.add(item.status === 'na fila' ? 'fila' : item.status);
      const texto = document.createElement('span');
      if (item.status === 'processando') {
        texto.textContent = `${ROTULOS.processando} ${Math.round(item.progresso * 100)}%`;
        const barra = document.createElement('div');
        barra.className = 'mini-barra';
        const dentro = document.createElement('div');
        dentro.style.width = `${Math.round(item.progresso * 100)}%`;
        barra.append(dentro);
        el.append(texto, barra);
        continue;
      }
      texto.textContent = ROTULOS[item.status] || item.status;
      el.append(texto);
      if (item.status === 'pronto') el.title = item.arquivoSaida;
      if (item.status === 'erro') {
        el.title = item.erro || '';
        const det = document.createElement('span');
        det.className = 'detalhe-video';
        det.textContent = (item.erro || '').slice(0, 80);
        el.append(det);
      }
    }
  }

  function aplicarFrasesEmLote() {
    let linhas = $('#frases-lote').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (!linhas.length) return avisar('Cole pelo menos uma frase.', true);
    if ($('#frases-embaralhar').checked) linhas = embaralhar(linhas);
    const repetir = $('#frases-repetir').checked;
    const alvo = estado.videos.filter((v) => estado.marcados.has(v.caminho));
    if (!alvo.length) return avisar('Marque os vídeos que vão receber as frases.', true);
    let aplicadas = 0;
    alvo.forEach((v, i) => {
      if (i < linhas.length || repetir) {
        estado.frases[v.caminho] = linhas[i % linhas.length];
        aplicadas++;
      }
    });
    gravarLocal('editor-frases', estado.frases);
    renderizarLista();
    desenharPrevia();
    avisar(`Frases aplicadas em ${aplicadas} vídeo(s).`);
  }

  function apagarFrasesMarcados() {
    for (const c of estado.marcados) delete estado.frases[c];
    gravarLocal('editor-frases', estado.frases);
    renderizarLista();
    desenharPrevia();
  }

  // ------------------------------------------------------------ enviar vários arquivos

  const EXT_VIDEO = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;

  function enviarUm(arquivo, aoProgredir) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/videos/enviar?nome=${encodeURIComponent(arquivo.name)}`);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = (e) => aoProgredir(e.loaded);
      xhr.onload = () => {
        let dados = null;
        try {
          dados = JSON.parse(xhr.responseText);
        } catch {
          // resposta sem JSON
        }
        if (xhr.status >= 200 && xhr.status < 300) resolve(dados);
        else reject(new Error((dados && dados.erro) || `Erro ${xhr.status}`));
      };
      xhr.onerror = () => reject(new Error('A conexão com o programa caiu durante o envio.'));
      xhr.send(arquivo);
    });
  }

  function mostrarEnvio(texto, fracao) {
    $('#envio').hidden = false;
    $('#envio-texto').textContent = texto;
    const pct = Math.max(0, Math.min(100, Math.round(fracao * 100)));
    $('#envio-porcento').textContent = `${pct}%`;
    $('#envio-barra').style.width = `${pct}%`;
  }

  async function enviarArquivos(lista) {
    const arquivos = Array.from(lista || []);
    if (!arquivos.length) return;
    if (estado.enviando) return avisar('Espere o envio atual terminar.', true);
    const videos = arquivos.filter((f) => EXT_VIDEO.test(f.name));
    const ignorados = arquivos.length - videos.length;
    if (!videos.length) return avisar('Nenhum vídeo nos arquivos escolhidos. O programa aceita mp4, mov, m4v, webm, mkv e avi.', true);

    estado.enviando = true;
    for (const el of $$('.zona-envio .botao-arquivo')) el.classList.add('ocupado');
    const pasta = $('#pasta-entrada').value.trim();
    if (pasta) await salvarAjustes({ pastaEntrada: pasta });

    const totalBytes = videos.reduce((s, f) => s + (f.size || 0), 0) || 1;
    let jaEnviado = 0;
    let ok = 0;
    const falhas = [];
    for (let i = 0; i < videos.length; i++) {
      const f = videos[i];
      const rotulo = `Enviando ${i + 1} de ${videos.length}: ${f.name}`;
      mostrarEnvio(rotulo, jaEnviado / totalBytes);
      try {
        await enviarUm(f, (carregado) => mostrarEnvio(rotulo, (jaEnviado + carregado) / totalBytes));
        ok++;
      } catch (e) {
        falhas.push(`${f.name}: ${e.message}`);
      }
      jaEnviado += f.size || 0;
    }
    mostrarEnvio(`${ok} de ${videos.length} enviados`, 1);

    estado.enviando = false;
    for (const el of $$('.zona-envio .botao-arquivo')) el.classList.remove('ocupado');
    await carregarVideos();
    setTimeout(() => {
      if (!estado.enviando) $('#envio').hidden = true;
    }, 2500);

    const partes = [`${ok} vídeo(s) adicionado(s).`];
    if (ignorados) partes.push(`${ignorados} arquivo(s) ignorado(s) por não serem vídeo.`);
    if (falhas.length) partes.push(`Falharam: ${falhas.slice(0, 3).join('; ')}${falhas.length > 3 ? '…' : ''}`);
    avisar(partes.join(' '), falhas.length > 0);
  }

  /** Arquivos de um arrastar e soltar, entrando nas pastas. Precisa ler os itens antes de qualquer await. */
  async function arquivosDoArraste(dt) {
    const entradas = Array.from(dt.items || [])
      .filter((i) => i.kind === 'file')
      .map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null))
      .filter(Boolean);
    const soltos = Array.from(dt.files || []);
    if (!entradas.length) return soltos;
    const saida = [];
    async function visitar(entrada) {
      if (entrada.isFile) saida.push(await new Promise((ok, erro) => entrada.file(ok, erro)));
      else if (entrada.isDirectory) {
        const leitor = entrada.createReader();
        let lote;
        do {
          lote = await new Promise((ok, erro) => leitor.readEntries(ok, erro));
          for (const e of lote) await visitar(e);
        } while (lote.length);
      }
    }
    for (const e of entradas) {
      try {
        await visitar(e);
      } catch {
        // pasta sem permissão de leitura: segue com o resto
      }
    }
    return saida;
  }

  function ligarArrastar() {
    const camada = $('#soltar');
    let profundidade = 0;
    const temArquivos = (e) => Array.from((e.dataTransfer && e.dataTransfer.types) || []).includes('Files');
    window.addEventListener('dragenter', (e) => {
      if (!temArquivos(e)) return;
      e.preventDefault();
      profundidade++;
      camada.hidden = false;
    });
    window.addEventListener('dragover', (e) => {
      if (!temArquivos(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (e) => {
      if (!temArquivos(e)) return;
      profundidade = Math.max(0, profundidade - 1);
      if (!profundidade) camada.hidden = true;
    });
    window.addEventListener('drop', (e) => {
      if (!temArquivos(e) && !(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length)) return;
      e.preventDefault();
      profundidade = 0;
      camada.hidden = true;
      arquivosDoArraste(e.dataTransfer).then(enviarArquivos);
    });
  }

  // ------------------------------------------------------------ fila

  async function processar() {
    const alvo = estado.videos.filter((v) => estado.marcados.has(v.caminho) && v.temVideo);
    if (!alvo.length) return avisar('Marque pelo menos um vídeo.', true);
    const ok = conferirAntes();
    if (!ok) return;
    const botao = $('#btn-processar');
    botao.disabled = true;
    botao.textContent = 'Preparando…';
    try {
      const itens = await prepararItens(alvo, ok.cfg, ok.p);
      await api('POST', '/api/fila/adicionar', { itens, opcoes: opcoesDe(ok.cfg, ok.p) });
      estado.fila = await api('POST', '/api/fila/iniciar');
      atualizarFila();
      acompanhar();
      avisar(`${itens.length} vídeo(s) na fila.`);
    } catch (e) {
      avisar(e.message, true);
    } finally {
      botao.disabled = false;
      botao.textContent = 'Processar marcados';
    }
  }

  function filaAtiva(f) {
    return Boolean(f && (f.processando > 0 || (f.naFila > 0 && !f.pausada)));
  }

  function acompanhar() {
    if (estado.acompanhando) return;
    estado.acompanhando = true;
    const passo = async () => {
      try {
        estado.fila = await api('GET', '/api/fila');
        atualizarFila();
      } catch {
        // servidor ocupado: tenta de novo no próximo passo
      }
      if (filaAtiva(estado.fila)) setTimeout(passo, 700);
      else estado.acompanhando = false;
    };
    passo();
  }

  function atualizarFila() {
    const f = estado.fila;
    if (!f) return;
    $('#m-prontos').textContent = f.prontos;
    $('#m-velocidade').textContent = f.velocidade ? f.velocidade.toFixed(1).replace('.', ',') : '0';
    $('#m-restante').textContent = f.restanteMs != null && filaAtiva(f) ? formatarTempo(f.restanteMs) : '–';
    $('#m-erros').textContent = f.erros;
    $('#m-barra').style.width = `${Math.round((f.progressoGeral || 0) * 100)}%`;

    const temTrabalho = f.processando > 0 || f.naFila > 0;
    const pausar = $('#btn-pausar');
    pausar.disabled = !temTrabalho;
    pausar.textContent = f.pausada && f.naFila > 0 ? 'Continuar' : 'Pausar';
    $('#btn-parar').disabled = !temTrabalho;

    estado.statusPorCaminho = new Map();
    for (const item of f.itens) estado.statusPorCaminho.set(item.caminho, item);
    atualizarStatusLinhas();
  }

  async function pausarOuContinuar() {
    const f = estado.fila;
    try {
      if (f && f.pausada && f.naFila > 0) {
        estado.fila = await api('POST', '/api/fila/iniciar');
        acompanhar();
      } else estado.fila = await api('POST', '/api/fila/pausar');
      atualizarFila();
    } catch (e) {
      avisar(e.message, true);
    }
  }

  async function parar() {
    if (!confirm('Parar agora? Os vídeos em andamento são interrompidos e o resto da fila é cancelado.')) return;
    try {
      estado.fila = await api('POST', '/api/fila/parar');
      atualizarFila();
      acompanhar();
    } catch (e) {
      avisar(e.message, true);
    }
  }

  async function limparFila() {
    try {
      estado.fila = await api('POST', '/api/fila/limpar');
      atualizarFila();
    } catch (e) {
      avisar(e.message, true);
    }
  }

  function baixarCsv() {
    const prontos = estado.fila ? estado.fila.itens.filter((i) => i.status === 'pronto') : [];
    if (!prontos.length) return avisar('Ainda não há vídeos prontos.', true);
    const linhas = [['arquivo', 'frase', 'legenda']];
    for (const it of prontos) linhas.push([it.arquivoSaida, it.frase || '', it.legenda || '']);
    const csv = '﻿' + linhas.map((l) => l.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    const agora = new Date();
    const carimbo = `${agora.getFullYear()}-${String(agora.getMonth() + 1).padStart(2, '0')}-${String(agora.getDate()).padStart(2, '0')}_${String(agora.getHours()).padStart(2, '0')}${String(agora.getMinutes()).padStart(2, '0')}`;
    a.href = url;
    a.download = `legendas_${carimbo}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }

  // ------------------------------------------------------------ sistema

  function mostrarSistema(s) {
    const el = $('#sistema');
    el.textContent = '';
    const span = document.createElement('span');
    if (!s.ffmpeg) {
      span.className = 'ruim';
      span.textContent = 'FFmpeg não encontrado: veja o README';
      el.append(span);
      return;
    }
    const gpu = s.codificadores.includes('h264_nvenc');
    el.append(`FFmpeg ${s.ffmpeg} · `);
    span.className = gpu ? 'ok' : '';
    span.textContent = gpu ? 'placa NVIDIA disponível' : 'usando o processador';
    el.append(span);
    const opNvidia = $('#codificador option[value="nvidia"]');
    if (opNvidia && !gpu) opNvidia.textContent = 'Placa NVIDIA (não encontrada)';
  }

  // ------------------------------------------------------------ eventos

  function ligarEventos() {
    window.addEventListener('pagehide', () => enviarPendentes(true));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') enviarPendentes(true);
    });

    const aoMudarControle = (e) => {
      const el = e.target.closest('[data-cfg]');
      if (el) aplicarControle(el);
    };
    document.addEventListener('input', aoMudarControle);
    document.addEventListener('change', aoMudarControle);

    $('#perfil-sel').addEventListener('change', (e) => trocarPerfil(e.target.value));
    $('#perfil-novo').addEventListener('click', novoPerfil);
    $('#perfil-excluir').addEventListener('click', excluirPerfil);
    for (const el of $$('[data-perfil]')) {
      el.addEventListener('input', () => {
        const p = perfilAtual();
        if (!p) return;
        const campo = el.dataset.perfil;
        let valor = el.type === 'checkbox' ? el.checked : el.value;
        if (campo === 'arroba') valor = String(valor).replace(/^@+/, '').replace(/\s+/g, '');
        p[campo] = valor;
        salvarPerfilDepois(p.id, { [campo]: valor });
        const op = $(`#perfil-sel option[value="${p.id}"]`);
        if (op) op.textContent = `${p.nome} (@${p.arroba})`;
        voltarParaImagem();
        desenharPrevia();
      });
    }
    for (const el of $$('[data-upload]')) el.addEventListener('change', () => enviarImagem(el));
    for (const el of $$('[data-remover]')) el.addEventListener('click', () => removerImagem(el.dataset.remover));

    for (const id of ['#arquivos-video', '#arquivos-pasta']) {
      $(id).addEventListener('change', (e) => {
        const arquivos = Array.from(e.target.files || []);
        e.target.value = '';
        enviarArquivos(arquivos);
      });
    }
    ligarArrastar();

    $('#btn-atualizar').addEventListener('click', carregarVideos);
    $('#pasta-entrada').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') carregarVideos();
    });
    $('#pasta-saida').addEventListener('change', (e) => salvarAjustes({ pastaSaida: e.target.value.trim() }));
    $('#paralelo').addEventListener('change', (e) => salvarAjustes({ paralelo: Number(e.target.value) }));
    $('#abrir-entrada').addEventListener('click', () => api('POST', '/api/abrir-pasta', { qual: 'entrada' }).catch((e) => avisar(e.message, true)));
    $('#abrir-saida').addEventListener('click', () => api('POST', '/api/abrir-pasta', { qual: 'saida' }).catch((e) => avisar(e.message, true)));

    const lista = $('#lista');
    lista.addEventListener('click', (e) => {
      if (e.target.closest('input')) return;
      const tr = e.target.closest('tr');
      if (tr) selecionar(tr.dataset.caminho);
    });
    lista.addEventListener('focusin', (e) => {
      if (!e.target.classList.contains('frase')) return;
      selecionar(e.target.closest('tr').dataset.caminho);
    });
    lista.addEventListener('change', (e) => {
      if (!e.target.classList.contains('marcar')) return;
      const caminho = e.target.closest('tr').dataset.caminho;
      if (e.target.checked) estado.marcados.add(caminho);
      else estado.marcados.delete(caminho);
      atualizarContador();
    });
    lista.addEventListener('input', (e) => {
      if (!e.target.classList.contains('frase')) return;
      const caminho = e.target.closest('tr').dataset.caminho;
      const valor = e.target.value;
      if (valor.trim()) estado.frases[caminho] = valor;
      else delete estado.frases[caminho];
      gravarLocal('editor-frases', estado.frases);
      if (caminho === estado.selecionado) desenharPrevia();
    });
    $('#marcar-todos').addEventListener('change', (e) => {
      estado.marcados = new Set(e.target.checked ? estado.videos.filter((v) => v.temVideo).map((v) => v.caminho) : []);
      for (const c of $$('#lista .marcar')) c.checked = estado.marcados.has(c.closest('tr').dataset.caminho);
      atualizarContador();
    });

    $('#btn-aplicar-frases').addEventListener('click', aplicarFrasesEmLote);
    $('#btn-limpar-frases').addEventListener('click', apagarFrasesMarcados);
    $('#btn-previa-video').addEventListener('click', previaVideo);
    $('#btn-previa-imagem').addEventListener('click', () => {
      voltarParaImagem();
      desenharPrevia();
    });
    $('#btn-processar').addEventListener('click', processar);
    $('#btn-pausar').addEventListener('click', pausarOuContinuar);
    $('#btn-parar').addEventListener('click', parar);
    $('#btn-limpar-fila').addEventListener('click', limparFila);
    $('#btn-csv').addEventListener('click', baixarCsv);
  }

  // ------------------------------------------------------------ início

  async function iniciar() {
    ligarEventos();
    desenharPrevia();
    try {
      const [sistema, ajustes, perfis] = await Promise.all([api('GET', '/api/sistema'), api('GET', '/api/ajustes'), api('GET', '/api/perfis')]);
      estado.sistema = sistema;
      mostrarSistema(sistema);
      estado.perfis = perfis;
      const lembrado = lerLocal('editor-perfil', null);
      estado.perfilId = perfis.some((p) => p.id === lembrado) ? lembrado : perfis[0] ? perfis[0].id : null;
      renderizarPerfis();
      preencherControles();
      await carregarImagensPerfil();
      desenharPrevia();

      $('#pasta-entrada').value = ajustes.pastaEntrada;
      $('#pasta-saida').value = ajustes.pastaSaida;
      $('#paralelo').value = String(Math.min(4, ajustes.paralelo));
      if (!perfis.length) avisar('Comece criando um perfil em "+ Novo".');

      await carregarVideos();
      estado.fila = await api('GET', '/api/fila');
      atualizarFila();
      if (filaAtiva(estado.fila)) acompanhar();
    } catch (e) {
      avisar(`Não consegui falar com o servidor. Ele está aberto? (${e.message})`, true);
    }
  }

  iniciar();
})();
