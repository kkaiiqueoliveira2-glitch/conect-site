'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ffmpeg = require('../src/ffmpeg');
const { Fila } = require('../src/fila');
const { pastaTemporaria, criarVideo, criarBase, criarTopo, pixel } = require('./apoio');

const pasta = pastaTemporaria('editor-render-');
const horizontal = criarVideo(path.join(pasta, 'horizontal.mp4'), { largura: 640, altura: 360, segundos: 3, audio: true });
const vertical = criarVideo(path.join(pasta, 'vertical.mp4'), { largura: 360, altura: 640, segundos: 2, audio: false });
const base = criarBase(path.join(pasta, 'base.png'));
const topo = criarTopo(path.join(pasta, 'topo.png'));
const RECT_POST = { x: 0, y: 400, w: 1080, h: 1080 };

test.after(() => fs.rmSync(pasta, { recursive: true, force: true }));

function job(extra) {
  return { base, topo, rect: RECT_POST, ajuste: 'cobrir', fps: 30, crf: 23, codificador: 'libx264', duracaoMax: 0, ...extra };
}

async function gerar(extra) {
  const info = await ffmpeg.sondar(extra.entrada);
  const saida = path.join(pasta, `saida-${Math.random().toString(36).slice(2)}.mp4`);
  await ffmpeg.renderizar(job({ temAudio: info.temAudio, duracao: info.duracao, saida, ...extra })).promessa;
  return saida;
}

test('o FFmpeg está disponível', () => {
  assert.ok(ffmpeg.versao(), `FFmpeg não encontrado em ${ffmpeg.FFMPEG}`);
});

test('lê duração, tamanho e áudio do vídeo', async () => {
  const h = await ffmpeg.sondar(horizontal);
  assert.ok(Math.abs(h.duracao - 3) < 0.15, `duração ${h.duracao}`);
  assert.equal(h.temVideo, true);
  assert.equal(h.temAudio, true);
  assert.equal(h.largura, 640);
  assert.equal(h.altura, 360);
  const v = await ffmpeg.sondar(vertical);
  assert.equal(v.temAudio, false);
});

for (const ajuste of ['cobrir', 'conter', 'desfocar']) {
  test(`gera 1080x1920 com o encaixe "${ajuste}"`, async () => {
    const saida = await gerar({ entrada: horizontal, ajuste });
    const info = await ffmpeg.sondar(saida);
    assert.equal(info.largura, 1080);
    assert.equal(info.altura, 1920);
    assert.ok(Math.abs(info.duracao - 3) < 0.3, `duração ${info.duracao}`);
    assert.equal(info.temAudio, true, 'o áudio original tem que ser mantido');
  });
}

test('vídeo sem áudio continua sem áudio e sem erro', async () => {
  const saida = await gerar({ entrada: vertical, ajuste: 'conter' });
  const info = await ffmpeg.sondar(saida);
  assert.equal(info.temAudio, false);
  assert.ok(Math.abs(info.duracao - 2) < 0.3, `duração ${info.duracao}`);
});

test('o vídeo final sai sem os metadados do original', async () => {
  const original = await ffmpeg.sondar(horizontal);
  assert.match(original.metadados, /baixado de outro perfil/, 'o vídeo de teste precisa ter metadados');
  const saida = await gerar({ entrada: horizontal });
  const { metadados } = await ffmpeg.sondar(saida);
  for (const resto of ['Video original', 'baixado de outro perfil', 'Autor Original', 'creation_time', 'Instagram', 'Lavf']) {
    assert.ok(!metadados.includes(resto), `sobrou "${resto}" no arquivo final`);
  }
});

test('empilha base, vídeo e marca d\'água nos lugares certos', async () => {
  const saida = await gerar({ entrada: horizontal });
  const [r, g, b] = pixel(saida, 900, 1750);
  assert.ok(r > 200 && g < 60 && b < 60, `marca d'água deveria ser vermelha, veio ${[r, g, b]}`);
  const fundo = pixel(saida, 540, 100);
  assert.ok(fundo.every((c) => c > 235), `fundo acima do vídeo deveria ser branco, veio ${fundo}`);
  const meio = pixel(saida, 540, 940);
  assert.ok(!meio.every((c) => c > 235), 'o meio deveria ser o vídeo, não o fundo');
});

test('corta na duração máxima pedida', async () => {
  const saida = await gerar({ entrada: horizontal, duracaoMax: 1.5 });
  const info = await ffmpeg.sondar(saida);
  assert.ok(Math.abs(info.duracao - 1.5) < 0.25, `duração ${info.duracao}`);
});

test('a fila processa em paralelo e não deixa arquivo parcial', async () => {
  const destino = path.join(pasta, 'fila');
  const fila = new Fila({ paralelo: 2 });
  const info = await ffmpeg.sondar(horizontal);
  const jobs = [1, 2, 3].map((n) => job({ entrada: horizontal, nome: `v${n}`, saida: path.join(destino, `v${n}.mp4`), temAudio: true, duracao: info.duracao }));
  fila.adicionar(jobs);
  fila.iniciar();
  await fila.esperarFim();
  const estado = fila.estado();
  assert.equal(estado.prontos, 3, JSON.stringify(estado.itens.map((i) => i.erro)));
  assert.deepEqual(fs.readdirSync(destino).sort(), ['v1.mp4', 'v2.mp4', 'v3.mp4']);
});

test('parar cancela o que está rodando e o que está na fila', async () => {
  const destino = path.join(pasta, 'parar');
  const fila = new Fila({ paralelo: 1 });
  const info = await ffmpeg.sondar(horizontal);
  fila.adicionar([1, 2, 3].map((n) => job({ entrada: horizontal, nome: `p${n}`, saida: path.join(destino, `p${n}.mp4`), temAudio: true, duracao: info.duracao })));
  fila.iniciar();
  await new Promise((r) => setTimeout(r, 150));
  fila.parar();
  await fila.esperarFim();
  const estado = fila.estado();
  assert.equal(estado.prontos + estado.cancelados, 3);
  assert.ok(estado.cancelados >= 2, `esperava pelo menos 2 cancelados, veio ${estado.cancelados}`);
  const sobras = fs.existsSync(destino) ? fs.readdirSync(destino).filter((n) => n.includes('.parcial')) : [];
  assert.deepEqual(sobras, [], 'não pode sobrar arquivo parcial');
});
