'use strict';
/**
 * Fila de vídeos. Roda até `paralelo` FFmpegs ao mesmo tempo.
 *   pausar: não começa vídeos novos; os que estão rodando terminam.
 *   parar : interrompe os que estão rodando e cancela o resto.
 * Cada vídeo é gravado primeiro como `.parcial.mp4` e só ganha o nome final
 * quando termina inteiro, então a pasta de saída nunca fica com arquivo pela metade.
 */
const fs = require('fs');
const path = require('path');
const { renderizar } = require('./ffmpeg');

let sequencia = 0;

class Fila {
  constructor({ paralelo = 2, render = renderizar } = {}) {
    this.paralelo = paralelo;
    this.render = render;
    this.itens = [];
    this.ativos = new Map();
    this.pausada = true;
    this.inicioLote = null;
    this.ouvintes = new Set();
  }

  definirParalelo(n) {
    this.paralelo = Math.max(1, Math.min(8, Math.round(Number(n) || 1)));
    this.bombear();
  }

  /** Nomes de saída já reservados por itens que ainda não terminaram. */
  saidasReservadas() {
    return new Set(this.itens.filter((i) => i.status !== 'erro' && i.status !== 'cancelado').map((i) => i.saida.toLowerCase()));
  }

  adicionar(jobs) {
    const novos = jobs.map((job) => ({
      ...job,
      id: `v${Date.now().toString(36)}${(sequencia++).toString(36)}`,
      status: job.erro ? 'erro' : 'na fila',
      progresso: 0,
      inicio: null,
      fim: null,
    }));
    this.itens.push(...novos);
    this.bombear();
    return novos;
  }

  iniciar() {
    // Começar com nada rodando abre um lote novo: velocidade e tempo restante
    // contam só a partir daqui, sem misturar com o que já estava pronto.
    if (!this.ativos.size) {
      this.inicioLote = Date.now();
      this.prontosAntes = this.itens.filter((i) => i.status === 'pronto').length;
    }
    this.pausada = false;
    this.bombear();
  }

  pausar() {
    this.pausada = true;
  }

  parar() {
    this.pausada = true;
    for (const item of this.itens) if (item.status === 'na fila') item.status = 'cancelado';
    for (const execucao of this.ativos.values()) execucao.cancelar();
  }

  /** Tira da lista o que já terminou (pronto, erro, cancelado). */
  limpar() {
    this.itens = this.itens.filter((i) => i.status === 'na fila' || i.status === 'processando');
    this.prontosAntes = 0;
    if (!this.itens.length) this.inicioLote = null;
  }

  bombear() {
    while (!this.pausada && this.ativos.size < this.paralelo) {
      const proximo = this.itens.find((i) => i.status === 'na fila');
      if (!proximo) break;
      this.rodar(proximo);
    }
    if (!this.ativos.size && !this.itens.some((i) => i.status === 'na fila')) this.emitir('ocioso');
  }

  async rodar(item) {
    item.status = 'processando';
    item.inicio = Date.now();
    item.progresso = 0;
    const parcial = item.saida.replace(/\.mp4$/i, '') + '.parcial.mp4';
    const total = item.duracaoMax > 0 ? Math.min(item.duracao || item.duracaoMax, item.duracaoMax) : item.duracao;
    try {
      fs.mkdirSync(path.dirname(item.saida), { recursive: true });
    } catch {
      // se não der para criar, o FFmpeg devolve o erro com o caminho
    }

    const execucao = this.render({ ...item, saida: parcial }, (segundos) => {
      if (total > 0) item.progresso = Math.min(0.99, segundos / total);
    });
    this.ativos.set(item.id, execucao);

    try {
      await execucao.promessa;
      fs.renameSync(parcial, item.saida);
      item.status = 'pronto';
      item.progresso = 1;
    } catch (e) {
      item.status = e.cancelado ? 'cancelado' : 'erro';
      item.erro = e.cancelado ? null : e.message;
      try {
        fs.rmSync(parcial, { force: true });
      } catch {
        // sem parcial para apagar
      }
    } finally {
      item.fim = Date.now();
      this.ativos.delete(item.id);
      this.emitir('item', item);
      this.bombear();
    }
  }

  aoEvento(fn) {
    this.ouvintes.add(fn);
    return () => this.ouvintes.delete(fn);
  }

  emitir(tipo, dado) {
    for (const fn of this.ouvintes) {
      try {
        fn(tipo, dado);
      } catch {
        // ouvinte com erro não derruba a fila
      }
    }
  }

  /** Esperar até não sobrar nada rodando nem na fila (usado nos testes). */
  esperarFim() {
    return new Promise((resolve) => {
      const conferir = () => !this.ativos.size && !this.itens.some((i) => i.status === 'na fila' && !this.pausada);
      if (conferir()) return resolve();
      const sair = this.aoEvento(() => {
        if (conferir()) {
          sair();
          resolve();
        }
      });
    });
  }

  estado() {
    const conta = { 'na fila': 0, processando: 0, pronto: 0, erro: 0, cancelado: 0 };
    let andamento = 0;
    for (const i of this.itens) {
      conta[i.status] = (conta[i.status] || 0) + 1;
      if (i.status === 'processando') andamento += i.progresso;
    }
    const decorrido = this.inicioLote ? Date.now() - this.inicioLote : 0;
    const prontosLote = Math.max(0, conta.pronto - (this.prontosAntes || 0));
    const feitos = prontosLote + andamento;
    const doLote = prontosLote + conta.processando + conta['na fila'];
    const velocidade = decorrido > 5000 && prontosLote ? prontosLote / (decorrido / 60000) : 0;
    const restanteMs = feitos > 0.05 && doLote > feitos ? (decorrido / feitos) * (doLote - feitos) : null;

    return {
      pausada: this.pausada,
      paralelo: this.paralelo,
      total: this.itens.length,
      naFila: conta['na fila'],
      processando: conta.processando,
      prontos: conta.pronto,
      erros: conta.erro,
      cancelados: conta.cancelado,
      progressoGeral: doLote ? feitos / doLote : 0,
      velocidade,
      restanteMs,
      itens: this.itens.map((i) => ({
        id: i.id,
        caminho: i.entrada,
        nome: i.nome,
        saida: i.saida,
        arquivoSaida: path.basename(i.saida),
        frase: i.frase || '',
        legenda: i.legenda || '',
        status: i.status,
        progresso: i.progresso,
        erro: i.erro || null,
      })),
    };
  }
}

module.exports = { Fila };
