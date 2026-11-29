/* Desenho das camadas do vídeo (1080x1920).
 *
 * Usado para a prévia na tela e para gerar os PNGs que o FFmpeg empilha:
 *   base: fundo + cabeçalho do perfil (foto, nome, selo, @ e frase);
 *   topo: marca d'água, já com tamanho, posição e opacidade.
 * Como prévia e vídeo final saem do mesmo código, o que aparece é o que sai.
 */
(function () {
  'use strict';

  const W = 1080;
  const H = 1920;
  const FONTE = '"Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';
  const AVATAR = 120;

  const PADRAO = {
    modo: 'post', // 'post' (cabeçalho + vídeo) | 'tela' (vídeo na tela inteira)
    ajuste: 'cobrir', // 'cobrir' | 'conter' | 'desfocar'
    corFundo: '#ffffff',
    corTexto: '#0f1419',
    corSecundaria: '#536471',
    margem: 48,
    alturaVideo: 1080,
    deslocamento: 0,
    tamFrase: 46,
    negritoFrase: false,
    marca: { ativa: true, posicao: 'inf-dir', largura: 22, opacidade: 85, margem: 32 },
    fps: 30,
    crf: 20,
    codificador: 'auto',
    duracaoMax: 0,
    legendaPadrao: '{frase}\n\nSiga @{arroba}',
  };

  function mesclar(cfg) {
    const c = cfg || {};
    return { ...PADRAO, ...c, marca: { ...PADRAO.marca, ...(c.marca || {}) } };
  }

  function par(n) {
    n = Math.round(n);
    return n % 2 ? n - 1 : n;
  }

  function fonteFrase(cfg) {
    return `${cfg.negritoFrase ? 700 : 500} ${cfg.tamFrase}px ${FONTE}`;
  }

  /** Quebra o texto em linhas que cabem na largura (respeita quebras de linha digitadas). */
  function quebrarTexto(ctx, texto, largura) {
    const linhas = [];
    for (const paragrafo of String(texto).split(/\r?\n/)) {
      const palavras = paragrafo.split(/\s+/).filter(Boolean);
      if (!palavras.length) {
        linhas.push('');
        continue;
      }
      let linha = '';
      for (const palavra of palavras) {
        const teste = linha ? `${linha} ${palavra}` : palavra;
        if (ctx.measureText(teste).width <= largura) {
          linha = teste;
          continue;
        }
        if (linha) linhas.push(linha);
        // Palavra maior que a linha inteira (ex.: KKKKKKKKKK): quebra por letra.
        if (ctx.measureText(palavra).width > largura) {
          let pedaco = '';
          for (const letra of Array.from(palavra)) {
            if (ctx.measureText(pedaco + letra).width > largura && pedaco) {
              linhas.push(pedaco);
              pedaco = letra;
            } else pedaco += letra;
          }
          linha = pedaco;
        } else linha = palavra;
      }
      if (linha) linhas.push(linha);
    }
    while (linhas.length && linhas[linhas.length - 1] === '') linhas.pop();
    return linhas;
  }

  function cortarComReticencias(ctx, texto, largura) {
    if (ctx.measureText(texto).width <= largura) return texto;
    const letras = Array.from(texto);
    while (letras.length && ctx.measureText(`${letras.join('')}…`).width > largura) letras.pop();
    return `${letras.join('')}…`;
  }

  /** Onde fica cada coisa na tela, para uma frase. */
  function calcularLayout(ctx, cfgBruta, frase) {
    const cfg = mesclar(cfgBruta);
    if (cfg.modo === 'tela') return { rect: { x: 0, y: 0, w: W, h: H }, cab: null };

    const m = cfg.margem;
    ctx.font = fonteFrase(cfg);
    const texto = String(frase || '').trim();
    const linhas = texto ? quebrarTexto(ctx, texto, W - 2 * m) : [];
    const alturaLinha = Math.round(cfg.tamFrase * 1.32);
    const blocoFrase = linhas.length ? 30 + linhas.length * alturaLinha : 0;
    const alturaCab = AVATAR + blocoFrase;
    const vao = 36;

    let alturaVideo = par(Math.min(cfg.alturaVideo, H - alturaCab - vao));
    alturaVideo = Math.max(240, alturaVideo);
    const total = alturaCab + vao + alturaVideo;
    let topo = Math.round((H - total) / 2 + Number(cfg.deslocamento || 0));
    topo = Math.max(0, Math.min(Math.max(0, H - total), topo));

    const y = par(topo + alturaCab + vao);
    const rect = { x: 0, y, w: W, h: par(Math.min(alturaVideo, H - y)) };
    return { rect, cab: { topo, m, linhas, alturaLinha } };
  }

  function desenharCobrindo(ctx, img, x, y, w, h) {
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const s = Math.max(w / iw, h / ih);
    ctx.drawImage(img, x + (w - iw * s) / 2, y + (h - ih * s) / 2, iw * s, ih * s);
  }

  function desenharContendo(ctx, img, x, y, w, h) {
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const s = Math.min(w / iw, h / ih);
    ctx.drawImage(img, x + (w - iw * s) / 2, y + (h - ih * s) / 2, iw * s, ih * s);
  }

  function desenharSelo(ctx, cx, cy, r) {
    ctx.save();
    ctx.fillStyle = '#1d9bf0';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = r * 0.26;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.42, cy + r * 0.02);
    ctx.lineTo(cx - r * 0.1, cy + r * 0.34);
    ctx.lineTo(cx + r * 0.45, cy - r * 0.3);
    ctx.stroke();
    ctx.restore();
  }

  /** Camada de baixo. Devolve o layout (onde o vídeo vai entrar). */
  function desenharBase(canvas, cfgBruta, perfil, imagens, frase) {
    const cfg = mesclar(cfgBruta);
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = cfg.corFundo;
    ctx.fillRect(0, 0, W, H);

    const layout = calcularLayout(ctx, cfg, frase);
    if (!layout.cab) return layout;

    const { topo, m, linhas, alturaLinha } = layout.cab;
    const p = perfil || {};

    // Foto redonda
    const cx = m + AVATAR / 2;
    const cy = topo + AVATAR / 2;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, AVATAR / 2, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    if (imagens && imagens.avatar) desenharCobrindo(ctx, imagens.avatar, m, topo, AVATAR, AVATAR);
    else {
      ctx.fillStyle = cfg.corSecundaria;
      ctx.fillRect(m, topo, AVATAR, AVATAR);
      ctx.fillStyle = cfg.corFundo;
      ctx.font = `700 56px ${FONTE}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(Array.from(String(p.nome || '?').trim())[0] || '?', cx, cy + 2);
    }
    ctx.restore();

    // Nome, selo e @
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const xTexto = m + AVATAR + 28;
    ctx.fillStyle = cfg.corTexto;
    ctx.font = `700 42px ${FONTE}`;
    const espacoSelo = p.verificado ? 58 : 0;
    const nome = cortarComReticencias(ctx, String(p.nome || 'Nome do perfil'), W - m - xTexto - espacoSelo);
    ctx.fillText(nome, xTexto, topo + 52);
    if (p.verificado) desenharSelo(ctx, xTexto + ctx.measureText(nome).width + 30, topo + 38, 19);

    ctx.fillStyle = cfg.corSecundaria;
    ctx.font = `400 34px ${FONTE}`;
    ctx.fillText(cortarComReticencias(ctx, `@${p.arroba || 'perfil'}`, W - m - xTexto), xTexto, topo + 100);

    // Frase
    if (linhas.length) {
      ctx.fillStyle = cfg.corTexto;
      ctx.font = fonteFrase(cfg);
      let y = topo + AVATAR + 30 + Math.round(cfg.tamFrase * 0.98);
      for (const linha of linhas) {
        ctx.fillText(linha, m, y);
        y += alturaLinha;
      }
    }
    return layout;
  }

  /** Camada de cima (marca d'água). Devolve false se não há marca para desenhar. */
  function desenharTopo(canvas, cfgBruta, imagens, rect) {
    const cfg = mesclar(cfgBruta);
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    const mk = cfg.marca;
    const logo = imagens && imagens.logo;
    if (!mk.ativa || !logo) return false;

    const lw = (rect.w * mk.largura) / 100;
    const lh = (lw * (logo.naturalHeight || logo.height)) / (logo.naturalWidth || logo.width);
    const d = Number(mk.margem) || 0;
    const [vertical, horizontal] = String(mk.posicao || 'inf-dir').split('-');
    const x = horizontal === 'esq' ? rect.x + d : horizontal === 'dir' ? rect.x + rect.w - lw - d : rect.x + (rect.w - lw) / 2;
    const y = vertical === 'sup' ? rect.y + d : vertical === 'inf' ? rect.y + rect.h - lh - d : rect.y + (rect.h - lh) / 2;
    ctx.globalAlpha = Math.max(0, Math.min(1, mk.opacidade / 100));
    ctx.drawImage(logo, x, y, lw, lh);
    ctx.globalAlpha = 1;
    return true;
  }

  /** Simula na prévia o encaixe que o FFmpeg faz no vídeo de verdade. */
  function desenharQuadro(ctx, img, rect, ajuste) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w, rect.h);
    ctx.clip();
    if (ajuste === 'cobrir') desenharCobrindo(ctx, img, rect.x, rect.y, rect.w, rect.h);
    else {
      if (ajuste === 'desfocar') {
        ctx.filter = 'blur(28px)';
        desenharCobrindo(ctx, img, rect.x - 40, rect.y - 40, rect.w + 80, rect.h + 80);
        ctx.filter = 'none';
      }
      desenharContendo(ctx, img, rect.x, rect.y, rect.w, rect.h);
    }
    ctx.restore();
  }

  function desenharAreaVazia(ctx, rect) {
    ctx.save();
    ctx.fillStyle = '#1b2420';
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.fillStyle = '#6f8a7d';
    ctx.font = `600 48px ${FONTE}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('área do vídeo', rect.x + rect.w / 2, rect.y + rect.h / 2);
    ctx.restore();
  }

  window.Desenho = {
    W,
    H,
    PADRAO,
    mesclar,
    calcularLayout,
    desenharBase,
    desenharTopo,
    desenharQuadro,
    desenharAreaVazia,
  };
})();
