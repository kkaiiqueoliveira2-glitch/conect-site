# Editor em Massa

Ferramenta interna para editar vídeos em lote. Para cada vídeo ela:

- coloca a **marca d'água** do perfil (tamanho, posição e transparência ajustáveis);
- monta o formato **post**: foto, nome, @, selo azul e uma frase em cima do vídeo. Ou deixa o vídeo em **tela cheia**;
- entrega em **1080×1920** (Reels, TikTok, Shorts), com três jeitos de encaixar vídeo horizontal: preencher, inteiro, ou inteiro com fundo desfocado;
- tira os **metadados** do arquivo original (título, autor, comentário, data e nome das faixas);
- gera um **CSV de legendas** (arquivo, frase e legenda) para subir na ferramenta de postagem.

Roda no próprio computador. Não precisa de internet depois de instalado e não tem limite de vídeos.

---

## Instalar no Windows (só uma vez)

1. Instale o **Node.js LTS**: <https://nodejs.org>. É só ir clicando em "Next".
2. Copie esta pasta `editor-em-massa` para o computador, por exemplo `C:\EditorEmMassa`.
3. Dê **dois cliques em `iniciar.bat`**.
   Na primeira vez ele baixa o FFmpeg, o que leva um ou dois minutos. Depois o navegador abre sozinho em <http://127.0.0.1:3210>.

**Nos outros dias:** dois cliques em `iniciar.bat`.
**Para fechar:** feche a janela preta.

> Mac ou Linux: na pasta, rode `npm install` e depois `npm start`.

---

## Como usar

1. **Perfil.** Clique em **+ Novo** e preencha o nome e o @. Marque o selo se quiser e envie a **foto** e a **marca d'água**, de preferência um PNG com fundo transparente.
   Cada perfil guarda o seu próprio layout. Trocou de perfil, trocou o visual.
2. **Vídeos.** São três jeitos de mandar vários vídeos de uma vez:
   - **Adicionar vídeos:** abre a janela do Windows. Selecione quantos quiser, com Ctrl+A, Ctrl+clique ou Shift+clique;
   - **Adicionar pasta:** pega todos os vídeos de uma pasta. O que não for vídeo é ignorado;
   - **arrastar e soltar:** arraste arquivos ou pastas do Explorador para cima da tela.

   Os vídeos são copiados para a pasta `entrada` e entram na lista já marcados. Nome repetido não sobrescreve: vira `clipe (2).mp4`.
   Também dá para colocar os vídeos direto na pasta (o botão **Abrir** abre a pasta) e clicar em **Carregar**.
3. **Frases.** Digite direto na lista ou use **Colar frases em lote**: uma por linha, aplicadas nos vídeos marcados, na ordem.
   Dá para repetir quando faltar frase e embaralhar.
4. **Layout.** Escolha entre *Post com frase* e *Tela cheia*, o encaixe do vídeo, as cores, a altura do vídeo, a posição e o tamanho da frase.
5. **Confira.** Clique num vídeo da lista para ver a prévia ao lado. **Prévia em vídeo (5s)** gera um trecho de verdade.
6. **Processar marcados.** Os vídeos saem na pasta `saida` com o nome `perfil_nome-original.mp4`.
   A barra mostra quantos estão prontos, a velocidade e o tempo restante. Dá para **Pausar** (termina os que já começaram) e **Parar** (interrompe tudo).
7. **Baixar legendas (CSV).** Planilha com o nome de cada arquivo pronto, a frase e a legenda, montada a partir da *Legenda padrão*.
   Ela aceita `{frase}`, `{arroba}` e `{nome}`. Abre no Excel.

### O que sai

- MP4 (H.264 + AAC), 1080×1920, 30 quadros por segundo (ou o que você escolher).
- Sem os metadados do arquivo original.
- Nada é sobrescrito: se o nome já existe, o arquivo novo ganha `_2`, `_3`…
- Enquanto um vídeo está sendo gerado, ele se chama `.parcial.mp4`. Só ganha o nome final quando termina.

### Velocidade

- **Ao mesmo tempo:** 2 vídeos serve para a maioria dos computadores. Com processador forte, use 3 ou 4.
- **Placa NVIDIA:** o programa detecta sozinho e usa a placa, bem mais rápido. Quando ela é encontrada, o topo da tela mostra "placa NVIDIA disponível".
  Se o computador tem placa NVIDIA e o topo mostra "usando o processador", instale o FFmpeg completo com o comando abaixo e abra o programa de novo. Ele passa a usar esse FFmpeg sozinho.

  ```
  winget install Gyan.FFmpeg
  ```
- **Cortar em (segundos):** limita a duração de cada vídeo. Use 0 para não cortar.

---

## Problemas comuns

**"FFmpeg não encontrado"**
Abra o `iniciar.bat` de novo com internet ligada, para ele terminar a instalação. Se continuar, instale o FFmpeg pelo terminal e abra o programa de novo:

```
winget install Gyan.FFmpeg
```

**"O Editor em Massa já está aberto"**
Ele já está rodando em outra janela. O navegador abre na página certa.

**A porta 3210 está ocupada por outro programa**
No terminal, dentro da pasta, rode estes dois comandos:

```
set PORTA=3311
```

```
node servidor.js --abrir
```

**Onde ficam os perfis e as logos?**
Na pasta `dados`, dentro desta pasta. Para levar para outro computador, copie a pasta `dados` junto.

---

## Para quem for mexer no código

```
npm test
```

Roda os testes do motor de vídeo, da fila e do servidor. Eles geram vídeos de teste com o próprio FFmpeg.

| Arquivo | O que faz |
|---|---|
| `servidor.js` | servidor local (só aceita conexões do próprio computador) e API |
| `src/ffmpeg.js` | monta o comando do FFmpeg: camadas, encaixe, codificador e limpeza de metadados |
| `src/fila.js` | fila com vídeos em paralelo, pausar, parar e progresso |
| `src/perfis.js` | perfis, fotos e logos em `dados/` |
| `public/desenho.js` | desenha as camadas (cabeçalho e marca d'água); é o mesmo código na prévia e no vídeo final |
| `public/app.js` | a tela |

Como o vídeo é montado: a tela desenha no navegador duas imagens PNG. A **base** tem o fundo e o cabeçalho do perfil; o **topo** tem a marca d'água. O FFmpeg empilha base, vídeo e topo. Por isso a prévia é igual ao resultado.

Variáveis opcionais: `PORTA` (padrão 3210), `DADOS_DIR` (onde ficam os perfis) e `FFMPEG_PATH` (usar um FFmpeg específico).
