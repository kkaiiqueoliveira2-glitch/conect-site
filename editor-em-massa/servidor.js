#!/usr/bin/env node
'use strict';
/**
 * Editor em Massa: servidor local.
 *
 * Roda só no computador de quem usa (escuta em 127.0.0.1) e entrega a
 * interface em http://127.0.0.1:3210. A interface desenha as camadas no
 * navegador e este servidor chama o FFmpeg para montar os vídeos.
 *
 *   node servidor.js            sobe o servidor
 *   node servidor.js --abrir    sobe e abre o navegador
 *
 * Variáveis opcionais: PORTA, DADOS_DIR (onde ficam perfis e temporários),
 * FFMPEG_PATH (usar um ffmpeg específico).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawn } = require('child_process');

const ffmpeg = require('./src/ffmpeg');
const { Fila } = require('./src/fila');
const { Perfis, limparArroba } = require('./src/perfis');

const RAIZ = __dirname;
const PUBLICO = path.join(RAIZ, 'public');
const EXT_VIDEO = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi']);
const FPS_VALIDOS = new Set([24, 25, 30, 50, 60]);
const LIMITE_VIDEO = 8 * 1024 * 1024 * 1024; // 8 GB por arquivo
const DOIS_DIAS = 2 * 24 * 60 * 60 * 1000;

class ErroHttp extends Error {
  constructor(status, mensagem) {
    super(mensagem);
    this.status = status;
  }
}

function criarApp({ dados = process.env.DADOS_DIR || path.join(RAIZ, 'dados'), porta = Number(process.env.PORTA) || 3210 } = {}) {
  const DADOS = path.resolve(dados);
  const TMP = path.join(DADOS, 'tmp');
  const PASTA_CAMADAS = path.join(TMP, 'camadas');
  const PASTA_QUADROS = path.join(TMP, 'quadros');
  const PASTA_PREVIAS = path.join(TMP, 'previas');
  const ARQ_AJUSTES = path.join(DADOS, 'ajustes.json');
  for (const p of [DADOS, PASTA_CAMADAS, PASTA_QUADROS, PASTA_PREVIAS]) fs.mkdirSync(p, { recursive: true });
  limparTemporarios([PASTA_CAMADAS, PASTA_QUADROS, PASTA_PREVIAS]);

  const perfis = new Perfis(DADOS);
  const ajustesPadrao = {
    pastaEntrada: path.join(RAIZ, 'entrada'),
    pastaSaida: path.join(RAIZ, 'saida'),
    paralelo: Math.max(1, Math.min(3, Math.floor(os.cpus().length / 4) || 1)),
  };
  let ajustes = lerAjustes();
  for (const p of [ajustesPadrao.pastaEntrada, ajustesPadrao.pastaSaida]) fs.mkdirSync(p, { recursive: true });

  const fila = new Fila({ paralelo: ajustes.paralelo });
  const sistema = {
    ffmpeg: ffmpeg.versao(),
    caminhoFfmpeg: ffmpeg.FFMPEG,
    codificadores: ['libx264'],
    codificadoresProntos: false,
    plataforma: process.platform,
    cpus: os.cpus().length,
  };
  const deteccao = ffmpeg.detectarCodificadores().then((lista) => {
    sistema.codificadores = lista;
    sistema.codificadoresProntos = true;
  });

  const cacheSonda = new Map();
  const quadrosEmAndamento = new Map();
  let previaAtual = null;
  let ultimaPrevia = null;

  function hostPermitido(host) {
    const endereco = servidor.address();
    const p = endereco && typeof endereco === 'object' ? endereco.port : porta;
    return host === `127.0.0.1:${p}` || host === `localhost:${p}`;
  }

  function lerAjustes() {
    try {
      return { ...ajustesPadrao, ...JSON.parse(fs.readFileSync(ARQ_AJUSTES, 'utf8')) };
    } catch {
      return { ...ajustesPadrao };
    }
  }

  function gravarAjustes() {
    fs.writeFileSync(ARQ_AJUSTES, JSON.stringify(ajustes, null, 2));
  }

  function escolherCodificador(pedido) {
    if (pedido === 'cpu') return 'libx264';
    if (pedido === 'nvidia') return sistema.codificadores.includes('h264_nvenc') ? 'h264_nvenc' : 'libx264';
    return sistema.codificadores[0] || 'libx264';
  }

  async function sondarCache(caminho) {
    const st = await fs.promises.stat(caminho);
    const chave = `${caminho}|${st.mtimeMs}|${st.size}`;
    if (!cacheSonda.has(chave)) {
      const { metadados, ...info } = await ffmpeg.sondar(caminho);
      cacheSonda.set(chave, { ...info, tamanho: st.size });
    }
    return cacheSonda.get(chave);
  }

  async function listarVideos(pasta) {
    const abs = path.resolve(String(pasta || ''));
    let entradas;
    try {
      entradas = await fs.promises.readdir(abs, { withFileTypes: true });
    } catch {
      throw new ErroHttp(400, `Pasta não encontrada: ${abs}`);
    }
    const arquivos = entradas
      .filter((e) => e.isFile() && EXT_VIDEO.has(path.extname(e.name).toLowerCase()) && !/\.parcial\.mp4$/i.test(e.name))
      .map((e) => path.join(abs, e.name))
      .sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true, sensitivity: 'base' }));
    const videos = await mapaLimitado(arquivos, 4, async (caminho) => {
      const info = await sondarCache(caminho);
      return {
        caminho,
        nome: path.basename(caminho),
        tamanho: info.tamanho,
        duracao: info.duracao,
        temAudio: info.temAudio,
        temVideo: info.temVideo,
        largura: info.largura,
        altura: info.altura,
      };
    });
    return { pasta: abs, videos };
  }

  function validarVideo(caminho) {
    const abs = path.resolve(String(caminho || ''));
    if (!EXT_VIDEO.has(path.extname(abs).toLowerCase())) throw new ErroHttp(400, 'Isso não parece um arquivo de vídeo.');
    if (!fs.existsSync(abs)) throw new ErroHttp(404, `Vídeo não encontrado: ${abs}`);
    return abs;
  }

  async function quadro(caminho) {
    const abs = validarVideo(caminho);
    const st = fs.statSync(abs);
    const chave = crypto.createHash('sha1').update(`${abs}|${st.mtimeMs}|${st.size}`).digest('hex');
    const destino = path.join(PASTA_QUADROS, `${chave}.jpg`);
    if (fs.existsSync(destino)) return destino;
    if (!quadrosEmAndamento.has(destino)) {
      const tarefa = (async () => {
        const info = await sondarCache(abs);
        const temporario = path.join(PASTA_QUADROS, `${chave}.${process.pid}.jpg`);
        await ffmpeg.extrairQuadro(abs, temporario, Math.min(1, (info.duracao || 0) * 0.3));
        fs.renameSync(temporario, destino);
      })().finally(() => quadrosEmAndamento.delete(destino));
      quadrosEmAndamento.set(destino, tarefa);
    }
    await quadrosEmAndamento.get(destino);
    return destino;
  }

  function caminhoCamada(id, obrigatoria) {
    if (!id) {
      if (obrigatoria) throw new ErroHttp(400, 'Faltou a camada de fundo.');
      return null;
    }
    if (!/^[0-9a-f-]{36}$/.test(String(id))) throw new ErroHttp(400, 'Camada inválida.');
    const caminho = path.join(PASTA_CAMADAS, `${id}.png`);
    if (!fs.existsSync(caminho)) throw new ErroHttp(400, 'Camada não encontrada. Recarregue a página e tente de novo.');
    return caminho;
  }

  /** Nome livre na pasta: "clipe.mp4" já existe vira "clipe (2).mp4". */
  function nomeLivre(pasta, nomeOriginal) {
    const { name, ext } = path.parse(nomeOriginal);
    const base = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 150) || 'video';
    let candidato = path.join(pasta, `${base}${ext.toLowerCase()}`);
    let n = 2;
    while (fs.existsSync(candidato) || fs.existsSync(`${candidato}.enviando`)) {
      candidato = path.join(pasta, `${base} (${n++})${ext.toLowerCase()}`);
    }
    return candidato;
  }

  function nomeSaida(pastaSaida, nomeEntrada, prefixo, reservados) {
    const base = path.parse(nomeEntrada).name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 120) || 'video';
    const pre = prefixo ? `${limparArroba(prefixo)}_` : '';
    let candidato = path.join(pastaSaida, `${pre}${base}.mp4`);
    let n = 2;
    while (reservados.has(candidato.toLowerCase()) || fs.existsSync(candidato)) {
      candidato = path.join(pastaSaida, `${pre}${base}_${n++}.mp4`);
    }
    reservados.add(candidato.toLowerCase());
    return candidato;
  }

  async function montarJob(item, opcoes, saida) {
    const entrada = path.resolve(String(item.caminho || ''));
    const base = caminhoCamada(item.base, true);
    const topo = caminhoCamada(item.topo, false);
    let info = { duracao: 0, temAudio: false, temVideo: false };
    let erro = null;
    if (!fs.existsSync(entrada)) erro = 'Arquivo não encontrado.';
    else {
      info = await sondarCache(entrada);
      if (!info.temVideo) erro = 'O arquivo não tem vídeo que o FFmpeg consiga ler.';
    }
    return {
      entrada,
      nome: path.basename(entrada),
      saida,
      base,
      topo,
      rect: ffmpeg.normalizarRect(item.rect),
      ajuste: opcoes.ajuste,
      fps: FPS_VALIDOS.has(Number(opcoes.fps)) ? Number(opcoes.fps) : 30,
      crf: Math.max(10, Math.min(40, Math.round(Number(opcoes.crf) || 20))),
      codificador: escolherCodificador(opcoes.codificador),
      duracaoMax: Math.max(0, Number(opcoes.duracaoMax) || 0),
      duracao: info.duracao,
      temAudio: info.temAudio,
      frase: String(item.frase || '').slice(0, 1000),
      legenda: String(item.legenda || '').slice(0, 2200),
      erro,
    };
  }

  // ---------------------------------------------------------------- rotas

  const rotas = [
    ['GET', /^\/api\/sistema$/, async () => {
      await Promise.race([deteccao, new Promise((r) => setTimeout(r, 3000))]);
      return sistema;
    }],

    ['GET', /^\/api\/ajustes$/, async () => ajustes],
    ['PUT', /^\/api\/ajustes$/, async (req) => {
      const corpo = await lerJson(req);
      for (const chave of ['pastaEntrada', 'pastaSaida']) {
        if (typeof corpo[chave] === 'string' && corpo[chave].trim()) ajustes[chave] = path.resolve(corpo[chave].trim());
      }
      if (corpo.paralelo !== undefined) {
        ajustes.paralelo = Math.max(1, Math.min(4, Math.round(Number(corpo.paralelo) || 1)));
        fila.definirParalelo(ajustes.paralelo);
      }
      gravarAjustes();
      return ajustes;
    }],

    ['GET', /^\/api\/perfis$/, async () => perfis.listar()],
    ['POST', /^\/api\/perfis$/, async (req) => perfis.criar(await lerJson(req))],
    ['PUT', /^\/api\/perfis\/([\w-]+)$/, async (req, res, [id]) => {
      const p = perfis.atualizar(id, await lerJson(req));
      if (!p) throw new ErroHttp(404, 'Perfil não encontrado.');
      return p;
    }],
    ['DELETE', /^\/api\/perfis\/([\w-]+)$/, async (req, res, [id]) => {
      if (!perfis.remover(id)) throw new ErroHttp(404, 'Perfil não encontrado.');
      return { ok: true };
    }],
    ['POST', /^\/api\/perfis\/([\w-]+)\/imagem$/, async (req, res, [id], url) => {
      const corpo = await lerCorpo(req, 15 * 1024 * 1024);
      try {
        return perfis.salvarImagem(id, url.searchParams.get('tipo'), corpo, req.headers['content-type']);
      } catch (e) {
        throw new ErroHttp(400, e.message);
      }
    }],
    ['DELETE', /^\/api\/perfis\/([\w-]+)\/imagem$/, async (req, res, [id], url) => {
      try {
        return perfis.removerImagem(id, url.searchParams.get('tipo'));
      } catch (e) {
        throw new ErroHttp(400, e.message);
      }
    }],
    ['GET', /^\/api\/perfis\/([\w-]+)\/imagem$/, async (req, res, [id], url) => {
      const caminho = perfis.caminhoImagem(id, url.searchParams.get('tipo'));
      if (!caminho) throw new ErroHttp(404, 'Imagem não encontrada.');
      const tipo = { '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' }[path.extname(caminho)] || 'application/octet-stream';
      enviarArquivo(req, res, caminho, tipo);
    }],

    ['POST', /^\/api\/videos\/listar$/, async (req) => {
      const corpo = await lerJson(req);
      return listarVideos(corpo.pasta || ajustes.pastaEntrada);
    }],
    // Recebe um vídeo escolhido ou arrastado na tela e grava na pasta de entrada.
    // O arquivo vai direto para o disco (sem passar inteiro pela memória) e só
    // ganha o nome final quando chegou completo.
    ['POST', /^\/api\/videos\/enviar$/, async (req, res, m, url) => {
      const nomeOriginal = path.basename(String(url.searchParams.get('nome') || '').replace(/\\/g, '/'));
      if (!EXT_VIDEO.has(path.extname(nomeOriginal).toLowerCase())) {
        req.resume();
        throw new ErroHttp(400, `"${nomeOriginal || 'arquivo'}" não é um vídeo aceito (mp4, mov, m4v, webm, mkv ou avi).`);
      }
      const pasta = path.resolve(ajustes.pastaEntrada);
      try {
        fs.mkdirSync(pasta, { recursive: true });
      } catch {
        req.resume();
        throw new ErroHttp(400, `Não consegui criar a pasta de entrada: ${pasta}`);
      }
      const destino = nomeLivre(pasta, nomeOriginal);
      const temporario = `${destino}.enviando`;
      await gravarCorpo(req, temporario, LIMITE_VIDEO);
      fs.renameSync(temporario, destino);
      return { caminho: destino, nome: path.basename(destino) };
    }],
    ['GET', /^\/api\/quadro$/, async (req, res, m, url) => {
      enviarArquivo(req, res, await quadro(url.searchParams.get('caminho')), 'image/jpeg');
    }],

    ['POST', /^\/api\/camada$/, async (req) => {
      const corpo = await lerCorpo(req, 40 * 1024 * 1024);
      const assinaturaPng = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
      if (corpo.length < 8 || !corpo.subarray(0, 4).equals(assinaturaPng)) throw new ErroHttp(400, 'A camada precisa ser PNG.');
      const id = crypto.randomUUID();
      fs.writeFileSync(path.join(PASTA_CAMADAS, `${id}.png`), corpo);
      return { id };
    }],

    ['POST', /^\/api\/previa$/, async (req) => {
      const corpo = await lerJson(req);
      const opcoes = corpo.opcoes || {};
      if (previaAtual) previaAtual.cancelar();
      const id = crypto.randomUUID();
      const saida = path.join(PASTA_PREVIAS, `${id}.mp4`);
      const duracaoMax = Number(opcoes.duracaoMax) > 0 ? Math.min(5, Number(opcoes.duracaoMax)) : 5;
      const job = await montarJob(corpo.item || {}, { ...opcoes, duracaoMax }, saida);
      if (job.erro) throw new ErroHttp(400, job.erro);
      const execucao = ffmpeg.renderizar(job);
      previaAtual = execucao;
      try {
        await execucao.promessa;
      } catch (e) {
        fs.rmSync(saida, { force: true });
        if (e.cancelado) throw new ErroHttp(409, 'Prévia substituída por uma mais nova.');
        throw new ErroHttp(500, `A prévia falhou: ${e.message}`);
      } finally {
        if (previaAtual === execucao) previaAtual = null;
      }
      if (ultimaPrevia) fs.rmSync(ultimaPrevia, { force: true });
      ultimaPrevia = saida;
      return { url: `/api/previa/${id}.mp4`, codificador: job.codificador };
    }],
    ['GET', /^\/api\/previa\/([0-9a-f-]{36})\.mp4$/, async (req, res, [id]) => {
      enviarArquivo(req, res, path.join(PASTA_PREVIAS, `${id}.mp4`), 'video/mp4');
    }],

    ['GET', /^\/api\/fila$/, async () => fila.estado()],
    ['POST', /^\/api\/fila\/adicionar$/, async (req) => {
      const corpo = await lerJson(req);
      const itens = Array.isArray(corpo.itens) ? corpo.itens : [];
      if (!itens.length) throw new ErroHttp(400, 'Nenhum vídeo enviado para a fila.');
      const opcoes = corpo.opcoes || {};
      const pastaSaida = path.resolve(ajustes.pastaSaida);
      try {
        fs.mkdirSync(pastaSaida, { recursive: true });
      } catch {
        throw new ErroHttp(400, `Não consegui criar a pasta de saída: ${pastaSaida}`);
      }
      const reservados = fila.saidasReservadas();
      const jobs = [];
      for (const item of itens) {
        const entrada = path.resolve(String(item.caminho || ''));
        jobs.push(await montarJob(item, opcoes, nomeSaida(pastaSaida, path.basename(entrada), opcoes.prefixo, reservados)));
      }
      fila.adicionar(jobs);
      return fila.estado();
    }],
    ['POST', /^\/api\/fila\/iniciar$/, async () => (fila.iniciar(), fila.estado())],
    ['POST', /^\/api\/fila\/pausar$/, async () => (fila.pausar(), fila.estado())],
    ['POST', /^\/api\/fila\/parar$/, async () => (fila.parar(), fila.estado())],
    ['POST', /^\/api\/fila\/limpar$/, async () => (fila.limpar(), fila.estado())],

    ['POST', /^\/api\/abrir-pasta$/, async (req) => {
      const { qual } = await lerJson(req);
      const alvo = qual === 'entrada' ? ajustes.pastaEntrada : ajustes.pastaSaida;
      fs.mkdirSync(alvo, { recursive: true });
      abrirNoSistema(alvo);
      return { ok: true, pasta: alvo };
    }],
  ];

  async function tratar(req, res) {
    // Só atende quem chama pelo endereço local. Impede que um site aberto em
    // outra aba use o servidor por trás (DNS rebinding / requisição forjada).
    if (!hostPermitido(req.headers.host)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Acesso negado.');
    }
    if (req.headers.origin) {
      let origem = '';
      try {
        origem = new URL(req.headers.origin).host;
      } catch {
        // origem ilegível: tratada como estranha
      }
      if (!hostPermitido(origem)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Acesso negado.');
      }
    }

    const url = new URL(req.url, `http://${req.headers.host}`);
    try {
      if (url.pathname.startsWith('/api/')) {
        for (const [metodo, padrao, fn] of rotas) {
          if (metodo !== req.method) continue;
          const m = padrao.exec(url.pathname);
          if (!m) continue;
          const resultado = await fn(req, res, m.slice(1), url);
          if (!res.headersSent) responderJson(res, 200, resultado === undefined ? { ok: true } : resultado);
          return;
        }
        throw new ErroHttp(404, 'Rota não encontrada.');
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new ErroHttp(405, 'Método não permitido.');
      servirEstatico(req, res, url.pathname);
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) responderJson(res, status, { erro: e.message || 'Erro interno.' });
      else res.end();
    }
  }

  const servidor = http.createServer((req, res) => {
    tratar(req, res);
  });

  return { servidor, fila, perfis, sistema, porta, deteccao, obterAjustes: () => ajustes };
}

// ------------------------------------------------------------------ apoio

function limparTemporarios(pastas) {
  const agora = Date.now();
  for (const pasta of pastas) {
    let arquivos = [];
    try {
      arquivos = fs.readdirSync(pasta);
    } catch {
      continue;
    }
    for (const nome of arquivos) {
      const caminho = path.join(pasta, nome);
      try {
        if (agora - fs.statSync(caminho).mtimeMs > DOIS_DIAS) fs.rmSync(caminho, { force: true });
      } catch {
        // arquivo em uso ou já removido
      }
    }
  }
}

async function mapaLimitado(lista, limite, fn) {
  const resultado = new Array(lista.length);
  let proximo = 0;
  async function trabalhador() {
    while (proximo < lista.length) {
      const i = proximo++;
      resultado[i] = await fn(lista[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limite, lista.length) }, trabalhador));
  return resultado;
}

function responderJson(res, status, dados) {
  const corpo = JSON.stringify(dados);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(corpo);
}

function lerCorpo(req, limite) {
  return new Promise((resolve, reject) => {
    const partes = [];
    let tamanho = 0;
    req.on('data', (d) => {
      tamanho += d.length;
      if (tamanho > limite) {
        reject(new ErroHttp(413, 'Arquivo grande demais.'));
        req.destroy();
        return;
      }
      partes.push(d);
    });
    req.on('end', () => resolve(Buffer.concat(partes)));
    req.on('error', reject);
  });
}

/** Grava o corpo da requisição direto num arquivo. Se o envio falhar ou passar do limite, apaga o pedaço. */
function gravarCorpo(req, destino, limite) {
  return new Promise((resolve, reject) => {
    const saida = fs.createWriteStream(destino);
    let total = 0;
    let terminou = false;
    const falhar = (e) => {
      if (terminou) return;
      terminou = true;
      req.unpipe(saida);
      saida.destroy();
      fs.rm(destino, { force: true }, () => reject(e));
    };
    req.on('data', (d) => {
      total += d.length;
      if (total > limite) {
        falhar(new ErroHttp(413, 'Arquivo grande demais (o máximo é 8 GB por vídeo).'));
        req.destroy();
      }
    });
    req.on('error', falhar);
    req.on('close', () => {
      if (!req.complete) falhar(new ErroHttp(400, 'O envio foi interrompido.'));
    });
    saida.on('error', (e) => falhar(new ErroHttp(500, `Não consegui gravar o arquivo: ${e.message}`)));
    saida.on('finish', () => {
      if (terminou) return;
      terminou = true;
      resolve(total);
    });
    req.pipe(saida);
  });
}

async function lerJson(req) {
  const corpo = await lerCorpo(req, 10 * 1024 * 1024);
  if (!corpo.length) return {};
  try {
    return JSON.parse(corpo.toString('utf8'));
  } catch {
    throw new ErroHttp(400, 'JSON inválido.');
  }
}

const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function servirEstatico(req, res, caminhoUrl) {
  let rel;
  try {
    rel = decodeURIComponent(caminhoUrl);
  } catch {
    throw new ErroHttp(400, 'Endereço inválido.');
  }
  if (rel === '/') rel = '/index.html';
  const alvo = path.normalize(path.join(PUBLICO, rel));
  if (!alvo.startsWith(PUBLICO + path.sep) || !fs.existsSync(alvo) || !fs.statSync(alvo).isFile()) {
    throw new ErroHttp(404, 'Página não encontrada.');
  }
  enviarArquivo(req, res, alvo, TIPOS[path.extname(alvo)] || 'application/octet-stream');
}

function enviarArquivo(req, res, arquivo, tipo) {
  let st;
  try {
    st = fs.statSync(arquivo);
  } catch {
    throw new ErroHttp(404, 'Arquivo não encontrado.');
  }
  const cabecalhos = { 'Content-Type': tipo, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  const pedido = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (pedido && (pedido[1] || pedido[2])) {
    let inicio = pedido[1] ? parseInt(pedido[1], 10) : st.size - parseInt(pedido[2], 10);
    let fim = pedido[1] && pedido[2] ? Math.min(parseInt(pedido[2], 10), st.size - 1) : st.size - 1;
    inicio = Math.max(0, inicio);
    if (inicio > fim || inicio >= st.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
      return res.end();
    }
    res.writeHead(206, { ...cabecalhos, 'Content-Range': `bytes ${inicio}-${fim}/${st.size}`, 'Content-Length': fim - inicio + 1 });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(arquivo, { start: inicio, end: fim }).pipe(res);
  }
  res.writeHead(200, { ...cabecalhos, 'Content-Length': st.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(arquivo).pipe(res);
}

function abrirNoSistema(alvo) {
  let comando;
  let args;
  if (process.platform === 'win32') {
    comando = 'cmd';
    args = ['/c', 'start', '', alvo];
  } else if (process.platform === 'darwin') {
    comando = 'open';
    args = [alvo];
  } else {
    comando = 'xdg-open';
    args = [alvo];
  }
  try {
    const p = spawn(comando, args, { detached: true, stdio: 'ignore', windowsHide: true });
    p.on('error', () => {});
    p.unref();
  } catch {
    // sem como abrir: o endereço continua impresso no terminal
  }
}

// ------------------------------------------------------------------ início

if (require.main === module) {
  const app = criarApp();
  const endereco = `http://127.0.0.1:${app.porta}`;
  const abrir = process.argv.includes('--abrir');

  app.servidor.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.log(`\nO Editor em Massa já está aberto em ${endereco}`);
      if (abrir) abrirNoSistema(endereco);
      setTimeout(() => process.exit(0), 500);
      return;
    }
    console.error(e);
    process.exit(1);
  });

  app.servidor.listen(app.porta, '127.0.0.1', () => {
    const ajustes = app.obterAjustes();
    console.log('\n  EDITOR EM MASSA');
    console.log(`  Aberto em ${endereco}\n`);
    if (app.sistema.ffmpeg) console.log(`  FFmpeg ${app.sistema.ffmpeg}  (${app.sistema.caminhoFfmpeg})`);
    else console.log('  ATENÇÃO: FFmpeg não encontrado. Veja o README, seção "FFmpeg não encontrado".');
    console.log(`  Entrada: ${ajustes.pastaEntrada}`);
    console.log(`  Saída:   ${ajustes.pastaSaida}`);
    console.log('\n  Para fechar, feche esta janela ou aperte Ctrl+C.\n');
    if (abrir) abrirNoSistema(endereco);
  });

  const encerrar = () => {
    app.fila.parar();
    setTimeout(() => process.exit(0), 300);
  };
  process.on('SIGINT', encerrar);
  process.on('SIGTERM', encerrar);
}

module.exports = { criarApp };
