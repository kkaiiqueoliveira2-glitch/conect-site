'use strict';
// Gera vídeos e camadas de teste com o próprio FFmpeg e lê o resultado.
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { FFMPEG } = require('../src/ffmpeg');

function ff(args) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', ...args], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`ffmpeg falhou: ${r.stderr.toString()}`);
  return r.stdout;
}

function pastaTemporaria(prefixo) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefixo));
}

/** Vídeo de teste com metadados "de origem", para conferir que eles somem. */
function criarVideo(destino, { largura = 640, altura = 360, segundos = 3, audio = true } = {}) {
  const args = ['-f', 'lavfi', '-i', `testsrc2=size=${largura}x${altura}:rate=30:duration=${segundos}`];
  if (audio) args.push('-f', 'lavfi', '-i', `sine=frequency=440:duration=${segundos}`);
  args.push(
    '-metadata', 'title=Video original',
    '-metadata', 'comment=baixado de outro perfil',
    '-metadata', 'artist=Autor Original',
    '-metadata', 'creation_time=2025-05-01T12:00:00Z',
    '-metadata:s:v', 'handler_name=Instagram Video',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p'
  );
  if (audio) args.push('-metadata:s:a', 'handler_name=Instagram Audio', '-c:a', 'aac', '-shortest');
  args.push(destino);
  ff(args);
  return destino;
}

function criarBase(destino, cor = 'white') {
  ff(['-f', 'lavfi', '-i', `color=c=${cor}:s=1080x1920`, '-frames:v', '1', destino]);
  return destino;
}

/** Camada transparente com um retângulo vermelho (faz o papel da marca d'água). */
function criarTopo(destino, { x = 800, y = 1700, w = 200, h = 100 } = {}) {
  ff([
    '-f', 'lavfi', '-i', 'color=c=black@0.0:s=1080x1920,format=rgba',
    '-f', 'lavfi', '-i', `color=c=red:s=${w}x${h},format=rgba`,
    '-filter_complex', `[0][1]overlay=${x}:${y}`,
    '-frames:v', '1', destino,
  ]);
  return destino;
}

/** Cor [r,g,b] de um pixel do vídeo no segundo indicado. */
function pixel(video, x, y, segundo = 1) {
  const bruto = ff(['-ss', String(segundo), '-i', video, '-frames:v', '1', '-vf', `format=rgb24,crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  return Array.from(bruto.subarray(0, 3));
}

module.exports = { ff, pastaTemporaria, criarVideo, criarBase, criarTopo, pixel };
