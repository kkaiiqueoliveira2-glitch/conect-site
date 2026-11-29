'use strict';
/**
 * Tudo que fala com o FFmpeg mora aqui: achar o executável, ler a duração,
 * tirar um quadro para a prévia e montar o comando que gera o vídeo final.
 *
 * O vídeo final é sempre uma tela 1080x1920 montada em três camadas:
 *   1. base  (PNG): fundo + cabeçalho do perfil, desenhado pela interface;
 *   2. vídeo: encaixado no retângulo `rect`, do jeito escolhido em `ajuste`;
 *   3. topo  (PNG, opcional): a marca d'água, já com posição e opacidade.
 *
 * A interface desenha as camadas no canvas do navegador, então a prévia e o
 * resultado usam exatamente o mesmo desenho. Aqui só se empilha.
 */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');

const LARGURA = 1080;
const ALTURA = 1920;

/**
 * Ordem: FFMPEG_PATH > FFmpeg instalado no sistema > o que vem no `npm install`.
 * O do sistema ganha porque, quando alguém instala um (ex.: winget install
 * Gyan.FFmpeg), costuma ser uma versão completa, com suporte à placa NVIDIA.
 */
function acharFfmpeg() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) return process.env.FFMPEG_PATH;
  const sistema = spawnSync('ffmpeg', ['-hide_banner', '-version'], { windowsHide: true });
  if (!sistema.error && sistema.status === 0) return 'ffmpeg';
  try {
    // Dependência opcional: já traz o executável, sem instalar nada à parte.
    const estatico = require('ffmpeg-static');
    if (estatico && fs.existsSync(estatico)) return estatico;
  } catch {
    // sem ffmpeg-static
  }
  return 'ffmpeg';
}

const FFMPEG = acharFfmpeg();

/** Primeira linha do `ffmpeg -version`, ou null se o FFmpeg não roda. */
function versao() {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-version'], { encoding: 'utf8', windowsHide: true });
  if (r.error || r.status !== 0) return null;
  const linha = (r.stdout.split('\n')[0] || '').trim();
  const m = /ffmpeg version (\S+)/.exec(linha);
  return m ? m[1] : linha;
}

/** Lê duração, tamanho e se há áudio, a partir do `ffmpeg -i` (sem precisar de ffprobe). */
function sondar(arquivo) {
  return new Promise((resolve) => {
    const vazio = { duracao: 0, temVideo: false, temAudio: false, fps: null, largura: 0, altura: 0 };
    let p;
    try {
      p = spawn(FFMPEG, ['-hide_banner', '-nostdin', '-i', arquivo], { windowsHide: true });
    } catch {
      return resolve(vazio);
    }
    let err = '';
    p.stderr.on('data', (d) => {
      if (err.length < 200000) err += d;
    });
    p.on('error', () => resolve(vazio));
    p.on('close', () => {
      const dur = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(err);
      const linhaVideo = (/Stream #[^\n]*Video:[^\n]*/.exec(err) || [''])[0];
      const dims = /\b(\d{2,5})x(\d{2,5})\b/.exec(linhaVideo);
      const fps = /(\d+(?:\.\d+)?) fps/.exec(linhaVideo);
      resolve({
        duracao: dur ? Number(dur[1]) * 3600 + Number(dur[2]) * 60 + parseFloat(dur[3]) : 0,
        temVideo: Boolean(linhaVideo),
        temAudio: /Stream #[^\n]*Audio:/.test(err),
        fps: fps ? parseFloat(fps[1]) : null,
        largura: dims ? Number(dims[1]) : 0,
        altura: dims ? Number(dims[2]) : 0,
        metadados: err,
      });
    });
  });
}

function rodar(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, args, { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => {
      err += d;
      if (err.length > 20000) err = err.slice(-20000);
    });
    p.on('error', reject);
    p.on('close', (codigo) => (codigo === 0 ? resolve() : reject(new Error(ultimaLinha(err) || `ffmpeg saiu com código ${codigo}`))));
  });
}

/** Salva um quadro do vídeo como JPG, para a prévia da interface. */
async function extrairQuadro(arquivo, destino, segundo) {
  const base = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y'];
  const saida = ['-frames:v', '1', '-q:v', '3', destino];
  try {
    await rodar([...base, '-ss', String(segundo), '-i', arquivo, ...saida]);
    if (fs.existsSync(destino) && fs.statSync(destino).size > 0) return;
  } catch {
    // vídeo mais curto que `segundo`: tenta o primeiro quadro
  }
  await rodar([...base, '-i', arquivo, ...saida]);
}

/** Codificadores que funcionam de verdade nesta máquina, do mais rápido ao mais garantido. */
async function detectarCodificadores() {
  const lista = ['libx264'];
  if (await testarCodificador('h264_nvenc')) lista.unshift('h264_nvenc');
  return lista;
}

function testarCodificador(nome) {
  return new Promise((resolve) => {
    let p;
    try {
      p = spawn(
        FFMPEG,
        ['-hide_banner', '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=0.3', '-c:v', nome, '-f', 'null', '-'],
        { windowsHide: true }
      );
    } catch {
      return resolve(false);
    }
    p.on('error', () => resolve(false));
    p.on('close', (codigo) => resolve(codigo === 0));
  });
}

/** Arredonda para número par (o H.264 em 4:2:0 exige largura e altura pares). */
function par(n) {
  n = Math.round(Number(n) || 0);
  return n % 2 ? n - 1 : n;
}

function normalizarRect(rect, largura = LARGURA, altura = ALTURA) {
  const r = rect || {};
  const x = Math.max(0, Math.min(largura - 2, par(r.x)));
  const y = Math.max(0, Math.min(altura - 2, par(r.y)));
  const w = Math.max(2, Math.min(largura - x, par(r.w || largura)));
  const h = Math.max(2, Math.min(altura - y, par(r.h || altura)));
  return { x, y, w, h };
}

const AJUSTES = new Set(['cobrir', 'conter', 'desfocar']);

/**
 * Grafo de filtros: base -> vídeo no retângulo -> marca d'água por cima.
 *   cobrir   : o vídeo preenche o retângulo e as sobras são cortadas no centro;
 *   conter   : o vídeo aparece inteiro, o fundo da base aparece nas sobras;
 *   desfocar : como "conter", mas as sobras são o próprio vídeo ampliado e desfocado.
 */
function montarGrafo({ rect, ajuste, temTopo, largura = LARGURA, altura = ALTURA }) {
  const { x, y, w, h } = normalizarRect(rect, largura, altura);
  const partes = [`[0:v]scale=${largura}:${altura},setsar=1[base]`];
  let posicao = `x=${x}:y=${y}`;

  if (ajuste === 'conter') {
    partes.push(`[1:v]scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[vid]`);
    posicao = `x=${x}+(${w}-w)/2:y=${y}+(${h}-h)/2`;
  } else if (ajuste === 'desfocar') {
    // O desfoque roda numa versão reduzida e depois amplia: mesmo visual, bem mais rápido.
    const pw = Math.max(2, par(w / 4));
    const ph = Math.max(2, par(h / 4));
    partes.push(
      '[1:v]split=2[v1][v2]',
      `[v1]scale=${pw}:${ph}:force_original_aspect_ratio=increase,crop=${pw}:${ph},gblur=sigma=10,scale=${w}:${h},setsar=1[fundo]`,
      `[v2]scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1[frente]`,
      '[fundo][frente]overlay=x=(W-w)/2:y=(H-h)/2[vid]'
    );
  } else {
    partes.push(`[1:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1[vid]`);
  }

  partes.push(`[base][vid]overlay=${posicao}:shortest=1[c1]`);
  let ultimo = 'c1';
  if (temTopo) {
    partes.push('[c1][2:v]overlay=x=0:y=0:shortest=1[c2]');
    ultimo = 'c2';
  }
  partes.push(`[${ultimo}]format=yuv420p[saida]`);
  return partes.join(';');
}

function argsCodificador(codificador, crf, fps) {
  const gop = ['-g', String(Math.round(fps * 2))];
  if (codificador === 'h264_nvenc') {
    return ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', String(Math.min(51, crf + 3)), '-b:v', '0', '-profile:v', 'high', ...gop];
  }
  return ['-c:v', 'libx264', '-preset', 'faster', '-crf', String(crf), '-profile:v', 'high', ...gop];
}

/**
 * Remove os metadados do arquivo de origem (título, autor, comentário, data,
 * nomes de faixa) e não grava a assinatura da versão do FFmpeg.
 * Sobram só os campos estruturais que todo MP4 tem.
 */
function argsSemMetadados(temAudio) {
  const args = [
    '-map_metadata', '-1',
    '-map_metadata:s', '-1',
    '-map_chapters', '-1',
    '-metadata:s:v', 'handler_name=',
    '-metadata:s:v', 'language=und',
    '-fflags', '+bitexact',
    '-flags:v', '+bitexact',
  ];
  if (temAudio) args.push('-metadata:s:a', 'handler_name=', '-metadata:s:a', 'language=und', '-flags:a', '+bitexact');
  return args;
}

function montarArgs(job) {
  const fps = Number(job.fps) || 30;
  const crf = Math.max(10, Math.min(40, Number(job.crf) || 20));
  const ajuste = AJUSTES.has(job.ajuste) ? job.ajuste : 'cobrir';
  const args = ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats'];

  args.push('-loop', '1', '-framerate', String(fps), '-i', job.base);
  if (job.duracaoMax > 0) args.push('-t', String(job.duracaoMax));
  args.push('-i', job.entrada);
  if (job.topo) args.push('-loop', '1', '-framerate', String(fps), '-i', job.topo);

  args.push('-filter_complex', montarGrafo({ rect: job.rect, ajuste, temTopo: Boolean(job.topo) }));
  args.push('-map', '[saida]');
  if (job.temAudio) args.push('-map', '1:a:0', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000');

  args.push(...argsCodificador(job.codificador, crf, fps));
  args.push(...argsSemMetadados(job.temAudio));
  args.push('-r', String(fps), '-shortest', '-movflags', '+faststart', job.saida);
  return args;
}

function ultimaLinha(texto) {
  return String(texto || '')
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-2)
    .join(' | ');
}

/**
 * Gera um vídeo. Devolve { promessa, cancelar }.
 * `aoProgredir(segundos)` recebe quantos segundos do vídeo já foram gerados.
 */
function renderizar(job, aoProgredir = () => {}) {
  const args = montarArgs(job);
  let cancelado = false;
  const filho = spawn(FFMPEG, args, { windowsHide: true });
  let erro = '';
  let resto = '';

  filho.stdout.on('data', (d) => {
    resto += d;
    let i;
    while ((i = resto.indexOf('\n')) >= 0) {
      const linha = resto.slice(0, i).trim();
      resto = resto.slice(i + 1);
      const [chave, valor] = linha.split('=');
      if (chave === 'out_time_us' || chave === 'out_time_ms') {
        const s = parseInt(valor, 10) / 1e6;
        if (Number.isFinite(s) && s >= 0) aoProgredir(s);
      }
    }
  });
  filho.stderr.on('data', (d) => {
    erro += d;
    if (erro.length > 20000) erro = erro.slice(-20000);
  });

  const promessa = new Promise((resolve, reject) => {
    filho.on('error', (e) => reject(Object.assign(new Error(`Não consegui rodar o FFmpeg: ${e.message}`), { cancelado })));
    filho.on('close', (codigo) => {
      if (codigo === 0 && !cancelado) return resolve();
      const e = new Error(cancelado ? 'cancelado' : ultimaLinha(erro) || `FFmpeg saiu com código ${codigo}`);
      e.cancelado = cancelado;
      reject(e);
    });
  });

  return {
    promessa,
    cancelar() {
      cancelado = true;
      try {
        filho.kill('SIGKILL');
      } catch {
        // já terminou
      }
    },
  };
}

module.exports = {
  LARGURA,
  ALTURA,
  FFMPEG,
  versao,
  sondar,
  extrairQuadro,
  detectarCodificadores,
  montarGrafo,
  montarArgs,
  normalizarRect,
  renderizar,
};
