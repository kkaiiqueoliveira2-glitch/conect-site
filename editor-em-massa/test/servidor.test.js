'use strict';
// Sobe o servidor de verdade numa porta livre e usa a API como a interface usa.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');

const { criarApp } = require('../servidor');
const { sondar } = require('../src/ffmpeg');
const { pastaTemporaria, criarVideo, criarBase, criarTopo } = require('./apoio');

const raiz = pastaTemporaria('editor-servidor-');
const entrada = path.join(raiz, 'entrada');
const saida = path.join(raiz, 'saida');
fs.mkdirSync(entrada, { recursive: true });
criarVideo(path.join(entrada, 'clipe 1.mp4'), { segundos: 2 });
criarVideo(path.join(entrada, 'clipe 2.mp4'), { segundos: 2, audio: false });
fs.writeFileSync(path.join(entrada, 'leia-me.txt'), 'não é vídeo');
const basePng = fs.readFileSync(criarBase(path.join(raiz, 'base.png')));
const topoPng = fs.readFileSync(criarTopo(path.join(raiz, 'topo.png')));

let app;
let url;

test.before(async () => {
  app = criarApp({ dados: path.join(raiz, 'dados'), porta: 0 });
  await new Promise((r) => app.servidor.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${app.servidor.address().port}`;
});

test.after(() => {
  app.servidor.close();
  fs.rmSync(raiz, { recursive: true, force: true });
});

async function chamar(metodo, rota, corpo, tipo) {
  const opcoes = { method: metodo, headers: {} };
  if (Buffer.isBuffer(corpo)) {
    opcoes.body = corpo;
    opcoes.headers['Content-Type'] = tipo;
  } else if (corpo !== undefined) {
    opcoes.body = JSON.stringify(corpo);
    opcoes.headers['Content-Type'] = 'application/json';
  }
  const r = await fetch(url + rota, opcoes);
  const texto = await r.text();
  let dados;
  try {
    dados = JSON.parse(texto);
  } catch {
    dados = texto;
  }
  return { status: r.status, dados, cabecalhos: r.headers };
}

test('recusa quem chama por outro endereço (proteção contra site malicioso)', async () => {
  const { port } = app.servidor.address();
  const status = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, path: '/api/perfis', headers: { Host: 'site-estranho.com' } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
  });
  assert.equal(status, 403);
});

test('entrega a interface', async () => {
  const r = await fetch(`${url}/`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Editor em Massa/);
  assert.equal((await fetch(`${url}/../servidor.js`)).status, 404);
});

test('fluxo completo: perfil, lista, camadas, fila e vídeo pronto', async () => {
  const sistema = await chamar('GET', '/api/sistema');
  assert.ok(sistema.dados.ffmpeg, 'FFmpeg deveria aparecer no sistema');

  const ajustes = await chamar('PUT', '/api/ajustes', { pastaEntrada: entrada, pastaSaida: saida, paralelo: 2 });
  assert.equal(ajustes.dados.pastaSaida, saida);

  const criado = await chamar('POST', '/api/perfis', { nome: 'Página Teste', arroba: '@pagina.teste' });
  assert.equal(criado.status, 200);
  assert.equal(criado.dados.arroba, 'pagina.teste');
  const id = criado.dados.id;

  const logo = await chamar('POST', `/api/perfis/${id}/imagem?tipo=logo`, topoPng, 'image/png');
  assert.equal(logo.status, 200);
  assert.ok(logo.dados.logo);
  const imagem = await fetch(`${url}/api/perfis/${id}/imagem?tipo=logo`);
  assert.equal(imagem.headers.get('content-type'), 'image/png');
  const invalida = await chamar('POST', `/api/perfis/${id}/imagem?tipo=logo`, Buffer.from('oi'), 'text/plain');
  assert.equal(invalida.status, 400);

  const lista = await chamar('POST', '/api/videos/listar', { pasta: entrada });
  assert.deepEqual(lista.dados.videos.map((v) => v.nome), ['clipe 1.mp4', 'clipe 2.mp4']);
  const [v1, v2] = lista.dados.videos;
  assert.equal(v1.temAudio, true);
  assert.equal(v2.temAudio, false);

  const quadro = await fetch(`${url}/api/quadro?caminho=${encodeURIComponent(v1.caminho)}`);
  assert.equal(quadro.status, 200);
  assert.equal(quadro.headers.get('content-type'), 'image/jpeg');

  const recusada = await chamar('POST', '/api/camada', Buffer.from('nao e png'), 'image/png');
  assert.equal(recusada.status, 400);
  const base = (await chamar('POST', '/api/camada', basePng, 'image/png')).dados.id;
  const topo = (await chamar('POST', '/api/camada', topoPng, 'image/png')).dados.id;

  const rect = { x: 0, y: 400, w: 1080, h: 1080 };
  const itens = [v1, v2].map((v) => ({ caminho: v.caminho, base, topo, rect, frase: 'frase de teste', legenda: 'legenda de teste' }));
  const opcoes = { ajuste: 'cobrir', fps: 30, crf: 23, codificador: 'cpu', prefixo: 'pagina.teste' };
  const adicionado = await chamar('POST', '/api/fila/adicionar', { itens, opcoes });
  assert.equal(adicionado.status, 200);
  await chamar('POST', '/api/fila/iniciar');
  await app.fila.esperarFim();

  const fila = (await chamar('GET', '/api/fila')).dados;
  assert.equal(fila.prontos, 2, JSON.stringify(fila.itens.map((i) => i.erro)));
  assert.deepEqual(fs.readdirSync(saida).sort(), ['pagina.teste_clipe 1.mp4', 'pagina.teste_clipe 2.mp4']);
  assert.equal(fila.itens[0].legenda, 'legenda de teste');
  const info = await sondar(path.join(saida, 'pagina.teste_clipe 1.mp4'));
  assert.equal(info.largura, 1080);
  assert.equal(info.altura, 1920);

  // Processar de novo não sobrescreve: ganha _2 no nome.
  await chamar('POST', '/api/fila/adicionar', { itens: [itens[0]], opcoes });
  await chamar('POST', '/api/fila/iniciar');
  await app.fila.esperarFim();
  assert.ok(fs.existsSync(path.join(saida, 'pagina.teste_clipe 1_2.mp4')));

  const previa = await chamar('POST', '/api/previa', { item: itens[0], opcoes });
  assert.equal(previa.status, 200, JSON.stringify(previa.dados));
  const parcial = await fetch(url + previa.dados.url, { headers: { Range: 'bytes=0-99' } });
  assert.equal(parcial.status, 206);
  assert.equal((await parcial.arrayBuffer()).byteLength, 100);

  const apagado = await chamar('DELETE', `/api/perfis/${id}`);
  assert.equal(apagado.status, 200);
  assert.deepEqual((await chamar('GET', '/api/perfis')).dados, []);
});

test('recebe vários vídeos enviados pela tela, sem sobrescrever nem sair da pasta', async () => {
  await chamar('PUT', '/api/ajustes', { pastaEntrada: entrada });
  const conteudo = fs.readFileSync(path.join(entrada, 'clipe 1.mp4'));
  const enviar = (nome, corpo = conteudo) => chamar('POST', `/api/videos/enviar?nome=${encodeURIComponent(nome)}`, corpo, 'application/octet-stream');

  const primeiro = await enviar('novo clipe.MP4');
  assert.equal(primeiro.status, 200, JSON.stringify(primeiro.dados));
  assert.equal(primeiro.dados.nome, 'novo clipe.mp4');
  assert.equal(Buffer.compare(fs.readFileSync(primeiro.dados.caminho), conteudo), 0, 'o arquivo tem que chegar inteiro');

  const repetido = await enviar('novo clipe.mp4');
  assert.equal(repetido.dados.nome, 'novo clipe (2).mp4');

  const fuga = await enviar('../../fora.mp4');
  assert.equal(path.dirname(fuga.dados.caminho), entrada, 'o nome não pode tirar o arquivo da pasta de entrada');
  const fugaWindows = await enviar('..\\..\\fora2.mp4');
  assert.equal(path.dirname(fugaWindows.dados.caminho), entrada);

  const naoVideo = await enviar('planilha.xlsx', Buffer.from('oi'));
  assert.equal(naoVideo.status, 400);
  assert.match(naoVideo.dados.erro, /não é um vídeo/);

  const nomes = fs.readdirSync(entrada);
  assert.ok(!nomes.some((n) => n.endsWith('.enviando')), 'não pode sobrar arquivo pela metade');
  const lista = (await chamar('POST', '/api/videos/listar', { pasta: entrada })).dados.videos.map((v) => v.nome);
  for (const esperado of ['novo clipe.mp4', 'novo clipe (2).mp4', 'fora.mp4', 'fora2.mp4']) assert.ok(lista.includes(esperado), `faltou ${esperado}`);
  assert.equal((await sondar(primeiro.dados.caminho)).temVideo, true);
});

test('pasta que não existe dá erro claro', async () => {
  const r = await chamar('POST', '/api/videos/listar', { pasta: path.join(raiz, 'nao-existe') });
  assert.equal(r.status, 400);
  assert.match(r.dados.erro, /Pasta não encontrada/);
});
