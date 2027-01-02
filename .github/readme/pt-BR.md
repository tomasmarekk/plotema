![The Night Watch no editor de roteiros do Plotema, com a escaleta e duas tramas que se cruzam](../screenshots/writing.png)

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](../../LICENSE)

**Software de código aberto para escrever roteiros de cinema, TV e jogos.**

Escreva um roteiro, planeje uma temporada ou crie diálogos que mudam conforme as escolhas do jogador. O roteiro, o mapa da história e a tabela de diálogos compartilham as mesmas cenas. Basta reescrever uma fala para ver quais traduções precisam de revisão e quais falas precisam ser gravadas de novo.

Trabalhe offline no Windows, macOS ou Linux sem precisar criar uma conta. [Hospede um espaço de trabalho compartilhado](../../docs/hosting.md) para sua equipe de roteiristas.

**[Baixe o Plotema](#baixe-o-plotema)** · [Explore o projeto de exemplo](#jogue-the-last-signal) · [Guia do usuário](../../docs/guide.md)

A versão **0.1.0 RC1** é preliminar. Se já tiver dados salvos, [faça um backup do espaço de trabalho](../../docs/guide.md#workspace-backups) antes de abri-lo nessa versão.

Leia esta página em [English](../../README.md) · [Español](es.md) · [Русский](ru.md) · [Français](fr.md) · [简体中文](zh-CN.md) · [日本語](ja.md) · [한국어](ko.md) · [Deutsch](de.md) · **Português do Brasil**

## Escreva para cinema e TV

Em **File → New project**, escolha **Feature film** para montar uma escaleta em três atos ou **Series** para planejar os episódios. Se já sabe como será a primeira frase, comece com uma cena em branco.

- **Experimente outra abertura.** Reorganize os [cartões de cena](../../docs/guide.md#trying-and-saving-a-different-order) e compare a nova ordem com a do rascunho antes de aplicar a mudança.
- **Encontre a fala certa.** Veja como [versões alternativas de uma fala](../../docs/guide.md#trying-alternate-lines) funcionam na cena, escreva [duas falas simultâneas](../../docs/guide.md#writing-two-voices-at-once) ou ensaie um papel em uma [leitura de mesa](../../docs/guide.md#rehearsing-a-script-or-a-played-path) com suas falas ocultas.
- **Planeje a filmagem.** Sincronize os [quadros do storyboard](../../docs/guide.md#cutting-a-storyboard) com o diálogo, [veja quem aparece em cada cena](../../docs/guide.md#tracking-a-cast-across-scenes) e [liste os objetos de cena e os figurinos](../../docs/guide.md#breaking-down-a-script-for-production).
- **Distribua as páginas revisadas.** Mantenha a numeração das páginas ao reescrever o roteiro e [exporte apenas as páginas que mudaram](../../docs/guide.md#issuing-pages-to-cast-and-crew) para o elenco e a equipe.

**Experimente no projeto de exemplo.** Em *The Last Signal*, selecione **The Night Watch** e abra [Storyboard](../../docs/guide.md#cutting-a-storyboard). Em `00:07.400`, o storyboard corta para a reação de Mara enquanto Eli ainda está falando. Antecipe o corte e veja como a cena muda.

Está escrevendo um romance? [Passe de uma cena à outra sem parar de escrever](../../docs/guide.md#writing-across-scenes) e mantenha a estrutura dos capítulos à vista. Há também [modelos de projeto](../../docs/guide.md#starting-from-a-template) para peças de teatro e audiodramas.

## Escreva para jogos e ficção interativa

Conecte as cenas no mapa da história. Faça uma resposta depender de uma escolha anterior, jogue para ver o resultado e [edite o percurso inteiro como um roteiro contínuo](../../docs/guide.md#writing-along-a-playable-path).

![No mapa da história, dois caminhos partem de The Night Watch, passam por A Familiar Voice e The Logbook e voltam a se encontrar em Footsteps Below](../screenshots/story-map.png)

### Jogue The Last Signal

A voz no rádio parece ser a do irmão desaparecido de Mara. Você responde ou consulta o livro de registros do farol? As duas escolhas levam à mesma escadaria, mas cada uma libera uma resposta diferente.

<details>
<summary>Experimente os dois caminhos e reescreva a cena que eles têm em comum</summary>

Quando você cria um espaço de trabalho no aplicativo para desktop, o Plotema abre *The Last Signal*. Para começar com uma cópia nova, escolha **File → Projects → Sample project**.

1. Em **The Night Watch**, escolha **Play → Check the logbook → Continue**. Em **Footsteps Below**, abra **Inspect path**. O valor de **Evidence** é **Logbook**, então Mara pode mostrar a página a Ida com a opção **Show Ida the page**.
2. Escolha **Restart → Answer the call → Continue**. De volta à mesma cena, você verá que **Evidence** agora vale **Radio call** e **Trust** vale **2**. Mara pode perguntar a Eli sobre a luz com a opção **Ask Eli about the light**.
3. Escolha **Edit path in script**. Altere “A key scrapes in the lock” e refaça os dois percursos. Uma única edição muda a cena em ambos.

</details>

[Salve um percurso como teste da história](../../docs/guide.md#testing-a-story-after-a-rewrite) para detectar mudanças nas escolhas disponíveis, no estado da história ou nos finais depois de reescrever o roteiro.

## Mantenha a coerência da história

Mara encontra duas moedas no casaco. O jogador ouviu a conversa que explica por que elas são importantes? [Compare os caminhos](../../docs/guide.md#checking-setups-and-payoffs) para descobrir qual deles pula essa conversa.

Em qualquer fala, confira [o que os personagens sabem](../../docs/guide.md#checking-what-a-character-knows) e [quem está com determinado objeto](../../docs/guide.md#tracking-an-object-through-a-story) naquele momento. Reaproveite os [perfis dos personagens](../../docs/guide.md#reusing-a-cast-in-another-project) e os [verbetes sobre o universo da história e suas locações](../../docs/guide.md#reusing-a-world-across-episodes) de um episódio para outro.

## Leve os diálogos para o estúdio de gravação

A primeira fala de Eli em *The Night Watch* está marcada como **Final** e **Recorded**.

![Na tabela de diálogos, a primeira chamada de rádio de Eli aparece como Final e Recorded](../screenshots/dialogue.png)

Troque “Can you see us?” por “Can you still see us?” e abra **Dialogue**. A fala agora está marcada como **In review** e **Pickup**. A equipe consegue ver qual tomada precisa ser refeita.

- **Para o elenco**, [prepare trechos do roteiro](../../docs/guide.md#preparing-actor-sides) com as cenas escolhidas, as deixas dos outros personagens e uma orientação para quem vai interpretar o papel.
- **Para a direção**, [planeje uma sessão de gravação](../../docs/guide.md#preparing-a-recording-session), compare tomadas e acompanhe as falas que precisam ser regravadas.
- **Para a equipe de tradução**, [troque arquivos XLIFF](../../docs/guide.md#exchange-translations-with-a-localization-team) e revise as traduções aprovadas quando o diálogo original mudar.

## Escreva em equipe

[Distribua as cenas entre os roteiristas](../../docs/guide.md#assigning-scenes-to-writers), sugira mudanças em uma fala específica e [revise as alterações](../../docs/guide.md#reviewing-a-script) com a equipe no navegador. Compare versões e [recupere uma fala anterior](../../docs/guide.md#tracking-versions-and-recovering-a-line) sem substituir o rascunho inteiro.

## Compartilhe um roteiro ou uma história jogável

**Roteiros.** Escolha **File → Page preview → Save PDF** para gerar uma [cópia para leitura](../../docs/guide.md#preparing-a-screenplay). [Importe](../../docs/guide.md#reviewing-a-screenplay-before-import) ou [exporte](../../docs/guide.md#sending-an-editable-screenplay) roteiros nos formatos Fountain e Final Draft FDX. A troca de arquivos FDX é experimental. Confira o resultado no editor de destino.

**Testes de jogo offline.** Os leitores podem abrir um único arquivo HTML em um navegador moderno e [enviar o percurso que fizeram com comentários](../../docs/guide.md#reviewing-feedback-from-several-branches). Não precisam instalar nada nem criar uma conta.

<details>
<summary>Prepare um teste de jogo offline de The Last Signal</summary>

1. Abra **File → Delivery → Build**. Escolha a cena inicial e que parte da história incluir. No projeto de exemplo, ative **Include action and directions** para que os leitores vejam a página do livro de registros e o que acontece na escadaria.
2. Adicione as traduções disponíveis e escolha **Download HTML**. Abra o arquivo offline e experimente os dois caminhos.

</details>

[Confira o arquivo antes de compartilhá-lo](../../docs/guide.md#sending-an-offline-playtest). Os leitores podem examinar todas as ramificações incluídas, até mesmo as escolhas bloqueadas, além do texto original e das traduções selecionadas. Os arquivos de áudio ficam separados.

**Jogos.** [Importe links estáticos do Twine](../../docs/guide.md#bringing-a-branching-story-from-twine) ou crie suas próprias ramificações. O Plotema não executa scripts nem macros do Twine. Consulte a documentação do [motor de execução de histórias](../../crates/runtime/README.md) e os guias de [Unreal Engine](../../integrations/unreal/README.md), [Unity](../../integrations/unity/README.md) e [diálogos reativos no Godot](../../integrations/godot/README.md).

## Baixe o Plotema

Procure a versão **0.1.0 RC1** em [GitHub Releases](https://github.com/tomasmarekk/plotema/releases). Se os pacotes ainda não estiverem disponíveis, você pode [executar o Plotema a partir do código-fonte](#compilar-e-executar-o-plotema). O aplicativo exibe a identificação RC1 em **Settings**.

| Sistema | Pacote para desktop |
| --- | --- |
| Windows x64 | Instalador `-windows-x64-setup.exe` ou aplicativo que dispensa instalação `-windows-x64.exe` |
| macOS | `.dmg` para Apple silicon (`arm64`) ou Intel (`x64`) |
| Linux x64 | `.deb` ou `.AppImage` |

As versões para Windows não têm assinatura digital. O aplicativo que dispensa instalação requer o WebView2 e usa seu espaço de trabalho habitual por padrão. As versões para macOS têm assinatura ad hoc e não foram notarizadas pela Apple. O sistema operacional pode bloquear essas versões. Compare o hash SHA-256 do arquivo com o valor correspondente em `SHA256SUMS`.

### Compilar e executar o Plotema

<details>
<summary>Compile e execute o editor para desktop</summary>

Instale a versão estável do Rust pelo rustup, o Node.js 24 LTS (24.7 ou posterior), o npm, o tar e os [pré-requisitos do Tauri 2](https://v2.tauri.app/start/prerequisites/). Execute estes comandos na raiz do repositório.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

Consulte as opções de compilação em [Desenvolvimento para desktop](../../docs/guide.md#desktop-development) e os testes em [Arquitetura e verificações](../../docs/guide.md#architecture-and-checks).

</details>

### Controle o Plotema com o SDK e o MCP

Com o [SDK para Node.js e o servidor MCP](../../sdk/README.md), você pode editar roteiros, testar caminhos e controlar o editor para desktop. Depois de instalar as dependências, execute `npm run sdk:build`. No cliente MCP, comece com `plotema_projects` e `plotema_scenes`. Para permitir alterações, adicione `--write`.

### Ajude a melhorar o Plotema

Ao [relatar um problema](https://github.com/tomasmarekk/plotema/issues), informe o sistema operacional, a versão do Plotema, os passos que seguiu, o que esperava e o que aconteceu. Usar um exemplo de *The Last Signal* ajuda a manter seu manuscrito em sigilo.

O Plotema é licenciado sob a [GNU Affero General Public License, exclusivamente na versão 3](../../LICENSE) (`AGPL-3.0-only`).
