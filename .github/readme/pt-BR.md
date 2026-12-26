# Plotema

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](../../LICENSE)

[English](../../README.md) · [Español](es.md) · [Русский](ru.md) · [Français](fr.md) · [简体中文](zh-CN.md) · [日本語](ja.md) · [한국어](ko.md) · [Deutsch](de.md) · **Português do Brasil**

O Plotema é um editor de código aberto para desktop que permite escrever roteiros, romances e histórias com ramificações. Escreva uma cena, experimente as escolhas que levam até ela e depois leia todo o percurso como um roteiro contínuo.

Trabalhe offline sem precisar criar uma conta. Para compartilhar um projeto, [configure um espaço de trabalho no seu próprio servidor](../../docs/hosting.md) e convide outras pessoas para escrever e revisar o texto.

**[Downloads](https://github.com/tomasmarekk/plotema/releases)** · [Guia do usuário](../../docs/guide.md) · [Backup e recuperação](../../docs/guide.md#workspace-backups) · [Motor de execução de histórias](../../crates/runtime/README.md)

![The Night Watch no editor de roteiros, com as falas de Mara e as tramas que se cruzam na cena](../screenshots/writing.png)

## Experimente duas versões da mesma cena

Ao abrir o Plotema pela primeira vez, você encontra a história *The Last Signal*. Mara está sozinha em um farol quando ouve uma voz conhecida pelo rádio. Seu irmão quer que ela apague a luz do farol.

1. Em **The Night Watch**, escolha **Play → Check the logbook → Continue**. Ao chegar a **Footsteps Below**, Mara pode mostrar a página a Ida com a opção **Show Ida the page**.
2. Volte ao início e escolha **Answer the call → Continue**. No mesmo patamar da escada, Mara agora pode perguntar a Eli sobre a luz com a opção **Ask Eli about the light**.
3. Abra **Inspect path**. No primeiro percurso, Mara consegue uma página do diário de bordo. No segundo, recebe uma chamada pelo rádio e ganha dois pontos de **Trust**. Selecione **Edit path in script** para ler a conversa em contexto e reescrevê-la.

Os dois percursos compartilham a mesma cena, *Footsteps Below*. Basta alterar a descrição do som da chave na fechadura uma vez para que o novo texto apareça nos dois percursos.

![Mapa da história com as duas ramificações que saem de The Night Watch e se encontram em Footsteps Below](../screenshots/story-map.png)

Abra **File → New project** para começar sua própria história. Para obter uma nova cópia do exemplo, escolha **File → Projects → Sample project**.

## Do rascunho à gravação

| Se você quiser… | Experimente |
| --- | --- |
| Antecipar uma revelação | Reorganize os [cartões de cena](../../docs/guide.md#planning-on-scene-cards) e confira [o que cada personagem sabe](../../docs/guide.md#checking-what-a-character-knows) ao entrar em cena. |
| Ler um capítulo sem interrupções | [Escreva de uma cena à outra](../../docs/guide.md#writing-across-scenes) sem perder a estrutura de cenas usada na navegação e na exportação. |
| Conferir o efeito de uma reescrita | [Salve um percurso como teste da história](../../docs/guide.md#testing-a-story-after-a-rewrite). Percorra o mesmo caminho para identificar a primeira escolha que mudou. |
| Enviar o roteiro a alguém da equipe | [Prepare o roteiro](../../docs/guide.md#preparing-a-screenplay) em PDF ou Fountain. A troca de arquivos FDX é experimental. Confira o resultado no editor de destino. |
| Atualizar uma tradução | Troque [arquivos XLIFF](../../docs/guide.md#translating-a-project) com a equipe de tradução. Quando o diálogo original muda, as traduções aprovadas voltam para revisão. |
| Gravar uma segunda tomada | [Separe os trechos do roteiro para um integrante do elenco](../../docs/guide.md#preparing-actor-sides). Se você reescrever uma fala já gravada, o Plotema vai marcá-la para [regravação](../../docs/guide.md#preparing-a-recording-session). |

![Tabela de diálogos com as falas de Eli, o status da gravação e a orientação de interpretação para a fala selecionada](../screenshots/dialogue.png)

## Convide alguém para jogar a história

Acesse **File → Delivery → Build**, escolha a cena inicial e o idioma e clique em **Download HTML**. Envie o arquivo a quem vai ler a história. A pessoa poderá abri-lo offline em um navegador moderno, sem instalar o Plotema.

Para incluir a prosa, marque **Include action and directions**. Antes de compartilhar o arquivo, confira se esses parágrafos contêm anotações particulares. [Como organizar um teste de jogo offline](../../docs/guide.md#sending-an-offline-playtest)

O mapa da história mostra como as cenas se conectam. A visualização **Locations** mostra onde elas acontecem. Se Mara sair do farol agora, onde ela poderá estar quando receber a próxima chamada?

![Cenas marcadas em uma carta náutica da costa de North Point, com trajetos entre os locais](../screenshots/locations.png)

Para usar o Plotema em um jogo, comece pelo [formato de execução e pelo reprodutor de histórias](../../crates/runtime/README.md). Os guias de [Godot](../../integrations/godot/README.md), [Unity](../../integrations/unity/README.md) e [Unreal Engine](../../integrations/unreal/README.md) explicam a integração, apresentam exemplos e descrevem as limitações atuais.

## Baixe o Plotema

**A versão 0.1.0 RC1 é preliminar.** [Faça um backup do espaço de trabalho](../../docs/guide.md#workspace-backups) antes de abrir um projeto existente. Na [página de versões](https://github.com/tomasmarekk/plotema/releases), procure o pacote compatível com o seu computador.

| Sistema | Pacote para desktop |
| --- | --- |
| Windows x64 | Instalador `-setup.exe` ou executável independente `.exe` |
| macOS | `.dmg` para chips da Apple (`arm64`) ou Intel (`x64`) |
| Linux x64 | `.deb` ou `.AppImage` |

As versões para Windows não têm assinatura digital. As versões para macOS têm assinatura ad hoc e não passaram pela notarização da Apple. O sistema operacional pode bloquear a execução. Use `SHA256SUMS` para verificar o arquivo baixado.

### Execute a partir do código-fonte

Instale a versão estável do Rust, o Node.js 24 LTS (24.7 ou posterior), o npm, o tar e os [pré-requisitos do Tauri 2](https://v2.tauri.app/start/prerequisites/) para a sua plataforma. Na raiz do repositório, execute os comandos a seguir.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

Consulte as [opções de compilação do aplicativo para desktop](../../docs/guide.md#desktop-development) e veja como executar os testes na seção de [arquitetura e verificações](../../docs/guide.md#architecture-and-checks).

## Ajude a melhorar o Plotema

Se algo der errado, [abra uma issue](https://github.com/tomasmarekk/plotema/issues) e informe o sistema operacional, a versão do Plotema, os passos que você seguiu e o resultado esperado. Um exemplo curto com *The Last Signal* ajuda outras pessoas a reproduzir o problema sem que você precise compartilhar seu manuscrito.

O Plotema é distribuído sob a licença [GNU Affero General Public License v3.0](../../LICENSE).
