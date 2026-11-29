'use strict';
/**
 * Perfis das páginas. Cada perfil guarda o nome, o @, se tem selo, a foto,
 * a logo da marca d'água e o layout escolhido (`config`), para cada página
 * sair sempre com a mesma cara.
 *
 * Fica tudo em `dados/perfis.json` e as imagens em `dados/perfis/<id>/`.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TIPOS_IMAGEM = new Set(['avatar', 'logo']);
const EXTENSOES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

function limparArroba(texto) {
  return String(texto || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/\s+/g, '')
    .slice(0, 60);
}

class Perfis {
  constructor(pastaDados) {
    this.pasta = path.join(pastaDados, 'perfis');
    this.arquivo = path.join(pastaDados, 'perfis.json');
    fs.mkdirSync(this.pasta, { recursive: true });
  }

  listar() {
    try {
      const lista = JSON.parse(fs.readFileSync(this.arquivo, 'utf8'));
      return Array.isArray(lista) ? lista : [];
    } catch {
      return [];
    }
  }

  gravar(lista) {
    const temporario = `${this.arquivo}.${process.pid}.tmp`;
    fs.writeFileSync(temporario, JSON.stringify(lista, null, 2));
    fs.renameSync(temporario, this.arquivo);
  }

  obter(id) {
    return this.listar().find((p) => p.id === id) || null;
  }

  criar({ nome, arroba, verificado } = {}) {
    const lista = this.listar();
    const perfil = {
      id: crypto.randomBytes(5).toString('hex'),
      nome: String(nome || 'Novo perfil').slice(0, 80),
      arroba: limparArroba(arroba) || 'perfil',
      verificado: Boolean(verificado),
      avatar: null,
      logo: null,
      config: {},
    };
    lista.push(perfil);
    this.gravar(lista);
    return perfil;
  }

  atualizar(id, campos = {}) {
    const lista = this.listar();
    const perfil = lista.find((p) => p.id === id);
    if (!perfil) return null;
    if (campos.nome !== undefined) perfil.nome = String(campos.nome).slice(0, 80);
    if (campos.arroba !== undefined) perfil.arroba = limparArroba(campos.arroba);
    if (campos.verificado !== undefined) perfil.verificado = Boolean(campos.verificado);
    if (campos.config && typeof campos.config === 'object') perfil.config = campos.config;
    this.gravar(lista);
    return perfil;
  }

  remover(id) {
    const lista = this.listar();
    const restante = lista.filter((p) => p.id !== id);
    if (restante.length === lista.length) return false;
    this.gravar(restante);
    fs.rmSync(path.join(this.pasta, path.basename(id)), { recursive: true, force: true });
    return true;
  }

  salvarImagem(id, tipo, buffer, mime) {
    if (!TIPOS_IMAGEM.has(tipo)) throw new Error('Tipo de imagem inválido.');
    const ext = EXTENSOES[String(mime || '').split(';')[0].trim()];
    if (!ext) throw new Error('Use uma imagem PNG, JPG ou WebP.');
    if (!buffer || !buffer.length) throw new Error('Imagem vazia.');
    const lista = this.listar();
    const perfil = lista.find((p) => p.id === id);
    if (!perfil) throw new Error('Perfil não encontrado.');

    const pasta = path.join(this.pasta, path.basename(id));
    fs.mkdirSync(pasta, { recursive: true });
    for (const antigo of fs.readdirSync(pasta)) {
      if (antigo.startsWith(`${tipo}.`)) fs.rmSync(path.join(pasta, antigo), { force: true });
    }
    const arquivo = `${tipo}.${ext}`;
    fs.writeFileSync(path.join(pasta, arquivo), buffer);
    perfil[tipo] = { arquivo, versao: Date.now() };
    this.gravar(lista);
    return perfil;
  }

  removerImagem(id, tipo) {
    if (!TIPOS_IMAGEM.has(tipo)) throw new Error('Tipo de imagem inválido.');
    const lista = this.listar();
    const perfil = lista.find((p) => p.id === id);
    if (!perfil) throw new Error('Perfil não encontrado.');
    if (perfil[tipo]) fs.rmSync(path.join(this.pasta, path.basename(id), perfil[tipo].arquivo), { force: true });
    perfil[tipo] = null;
    this.gravar(lista);
    return perfil;
  }

  caminhoImagem(id, tipo) {
    const perfil = this.obter(id);
    if (!perfil || !TIPOS_IMAGEM.has(tipo) || !perfil[tipo]) return null;
    const caminho = path.join(this.pasta, path.basename(id), path.basename(perfil[tipo].arquivo));
    return fs.existsSync(caminho) ? caminho : null;
  }
}

module.exports = { Perfis, limparArroba };
