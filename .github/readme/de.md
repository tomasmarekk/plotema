![Die Szene The Night Watch in Plotemas Drehbucheditor mit Szenenübersicht und zwei Handlungssträngen](../screenshots/writing.png)

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](../../LICENSE)

**Quelloffene Drehbuchsoftware für Film, Fernsehen und Spiele.**

Schreib ein Drehbuch, plane eine Staffel oder entwirf Dialoge, die sich je nach Entscheidungen im Spiel verändern. Drehbuch, Handlungskarte und Dialogtabelle greifen auf dieselben Szenen zu. Schreib eine Zeile um und sieh sofort, welche Übersetzungen geprüft und welche Aufnahmen wiederholt werden müssen.

Arbeite unter Windows, macOS oder Linux offline und ohne Konto. Für dein Autorenteam kannst du [einen gemeinsamen Arbeitsbereich auf einem eigenen Server einrichten](../../docs/hosting.md).

**[Plotema herunterladen](#plotema-herunterladen)** · [Beispiel ausprobieren](#the-last-signal-durchspielen) · [Handbuch](../../docs/guide.md)

**0.1.0 RC1** ist eine Vorabversion. [Sichere deinen Arbeitsbereich](../../docs/guide.md#workspace-backups), bevor du sie mit vorhandenen Daten startest.

Sprachen [English](../../README.md) · [Español](es.md) · [Русский](ru.md) · [Français](fr.md) · [简体中文](zh-CN.md) · [日本語](ja.md) · [한국어](ko.md) · **Deutsch** · [Português do Brasil](pt-BR.md)

## Für Film und Fernsehen schreiben

Wähle unter **File → New project** die Vorlage **Feature film** für einen Dreiakter oder **Series**, um einzelne Folgen zu planen. Wenn du deinen ersten Satz schon im Kopf hast, fang mit einer leeren Szene an.

- **Probiere einen anderen Einstieg aus.** Ordne die [Szenenkarten](../../docs/guide.md#trying-and-saving-a-different-order) neu und vergleiche die Reihenfolge mit deinem Entwurf, bevor du sie übernimmst.
- **Finde die richtige Formulierung.** Lies [Dialogvarianten](../../docs/guide.md#trying-alternate-lines) im Zusammenhang, lass [zwei Stimmen gleichzeitig sprechen](../../docs/guide.md#writing-two-voices-at-once) oder übe eine Rolle bei einer [Leseprobe](../../docs/guide.md#rehearsing-a-script-or-a-played-path), ohne deinen eigenen Text zu sehen.
- **Plane den Dreh.** Stimme die Dauer der [einzelnen Bilder im Storyboard](../../docs/guide.md#cutting-a-storyboard) auf den Dialog ab, [prüfe die Besetzung jeder Szene](../../docs/guide.md#tracking-a-cast-across-scenes) und [stelle Listen für Requisite und Kostüm zusammen](../../docs/guide.md#breaking-down-a-script-for-production).
- **Gib Austauschseiten aus.** Behalte bei einer Überarbeitung die Seitenzahlen bei und [exportiere nur die geänderten Seiten](../../docs/guide.md#issuing-pages-to-cast-and-crew) für Ensemble und Filmteam.

**Probiere es im Beispielprojekt aus.** Wähle in *The Last Signal* die Szene **The Night Watch** und öffne das [Storyboard](../../docs/guide.md#cutting-a-storyboard). Bei `00:07.400` schneidet das Storyboard auf Maras Reaktion, während Eli noch spricht. Zieh den Schnitt vor und beobachte, wie sich die Wirkung der Szene verändert.

Du schreibst einen Roman? [Schreib über Szenengrenzen hinweg](../../docs/guide.md#writing-across-scenes) und behalte dabei deine Kapitelübersicht im Blick. Es gibt auch [Projektvorlagen](../../docs/guide.md#starting-from-a-template) für Theaterstücke und Hörspiele.

## Für Spiele und interaktive Geschichten schreiben

Verbinde Szenen auf der Handlungskarte. Mach eine Antwort von einer früheren Entscheidung abhängig, spiel das Ergebnis durch und [bearbeite den gesamten Weg als zusammenhängendes Drehbuch](../../docs/guide.md#writing-along-a-playable-path).

![Die Handlungskarte verzweigt sich von The Night Watch zu A Familiar Voice und The Logbook. In Footsteps Below laufen beide Wege wieder zusammen](../screenshots/story-map.png)

### The Last Signal durchspielen

Die Stimme im Funkgerät klingt wie die von Maras vermisstem Bruder. Antwortest du oder siehst du im Logbuch des Leuchtturms nach? Beide Entscheidungen führen in dasselbe Treppenhaus. Je nach Weg wird eine andere Antwort möglich.

<details>
<summary>Beide Wege ausprobieren und die gemeinsame Szene umschreiben</summary>

Wenn du in der Desktop-App einen neuen Arbeitsbereich anlegst, öffnet sich *The Last Signal*. Mit **File → Projects → Sample project** erhältst du eine neue Kopie.

1. Wähle in **The Night Watch** nacheinander **Play → Check the logbook → Continue**. Öffne in **Footsteps Below** die Ansicht **Inspect path**. Unter **Evidence** steht **Logbook**. Deshalb kann Mara mit **Show Ida the page** die Seite aus dem Logbuch zeigen.
2. Wähle **Restart → Answer the call → Continue**. Zurück in derselben Szene steht unter **Evidence** jetzt **Radio call** und unter **Trust** der Wert **2**. Mara kann mit **Ask Eli about the light** nach dem Leuchtfeuer fragen.
3. Wähle **Edit path in script**. Ändere die Zeile „A key scrapes in the lock“ und spiel beide Wege noch einmal durch. Schon diese eine Änderung ist auf beiden Wegen zu sehen.

</details>

[Speichere einen Weg durch die Geschichte als Test](../../docs/guide.md#testing-a-story-after-a-rewrite). So erkennst du nach einer Überarbeitung, ob sich die verfügbaren Entscheidungen, der Zustand der Geschichte oder die möglichen Enden verändert haben.

## Auf Kontinuität achten

Mara findet zwei Münzen in ihrem Mantel. Hat man beim Spielen das Gespräch mitbekommen, das den Münzen ihre Bedeutung gibt? [Vergleiche die Wege](../../docs/guide.md#checking-setups-and-payoffs), um herauszufinden, auf welchem dieser Hinweis fehlt.

Prüfe für eine bestimmte Dialogzeile, [was die Figuren zu diesem Zeitpunkt wissen](../../docs/guide.md#checking-what-a-character-knows) und [wer einen bestimmten Gegenstand besitzt](../../docs/guide.md#tracking-an-object-through-a-story). Verwende [Figurenprofile](../../docs/guide.md#reusing-a-cast-in-another-project) sowie [Einträge zur Erzählwelt und Schauplätze](../../docs/guide.md#reusing-a-world-across-episodes) über mehrere Folgen hinweg.

## Vom Dialog ins Tonstudio

Elis erste Zeile in *The Night Watch* ist als **Final** und **Recorded** gekennzeichnet.

![Elis erster Funkspruch ist in der Dialogtabelle als Final und Recorded markiert](../screenshots/dialogue.png)

Ändere „Can you see us?“ in „Can you still see us?“ und öffne **Dialogue**. An der Zeile steht jetzt **In review** und **Pickup**. Das Team sieht, welche Aufnahme ersetzt werden muss.

- **Für das Ensemble** kannst du [Rollenauszüge erstellen](../../docs/guide.md#preparing-actor-sides), die ausgewählte Szenen, die Stichworte der anderen Figuren und eine persönliche Anmerkung für die jeweilige Rolle enthalten.
- **Für die Regie** kannst du [eine Aufnahmesitzung planen](../../docs/guide.md#preparing-a-recording-session), Takes vergleichen und festhalten, welche Zeilen neu aufgenommen werden müssen.
- **Für die Übersetzung** kannst du [XLIFF-Dateien austauschen](../../docs/guide.md#exchange-translations-with-a-localization-team) und bereits freigegebene Übersetzungen prüfen, wenn sich der Originaldialog ändert.

## Gemeinsam schreiben

[Verteilt Szenen im Team](../../docs/guide.md#assigning-scenes-to-writers), schlagt Änderungen an einer bestimmten Zeile vor und [prüft die Überarbeitungen](../../docs/guide.md#reviewing-a-script) gemeinsam im Browser. Vergleicht Fassungen und [stellt eine frühere Zeile wieder her](../../docs/guide.md#tracking-versions-and-recovering-a-line), ohne den ganzen Entwurf zu ersetzen.

## Ein Drehbuch oder eine spielbare Geschichte weitergeben

**Drehbücher.** Über **File → Page preview → Save PDF** erstellst du eine [Lesefassung](../../docs/guide.md#preparing-a-screenplay). Dateien in den Formaten Fountain und Final Draft FDX kannst du [importieren](../../docs/guide.md#reviewing-a-screenplay-before-import) oder [exportieren](../../docs/guide.md#sending-an-editable-screenplay). Der Austausch über FDX ist experimentell. Prüfe das Ergebnis in dem Editor, in dem das Drehbuch weiterbearbeitet wird.

**Offline-Spieltests.** Wer deine Geschichte ausprobiert, kann eine einzelne HTML-Datei in einem modernen Browser öffnen und [den eigenen Weg mit Kommentaren zurückschicken](../../docs/guide.md#reviewing-feedback-from-several-branches). Dafür sind weder Installation noch Konto nötig.

<details>
<summary>Einen Offline-Spieltest für The Last Signal erstellen</summary>

1. Öffne **File → Delivery → Build**. Wähle die Startszene und den Umfang des Tests. Aktiviere für das Beispiel **Include action and directions**, damit beim Spielen die Logbuchseite und das Geschehen im Treppenhaus zu sehen sind.
2. Füge vorhandene Übersetzungen hinzu und wähle **Download HTML**. Öffne die Datei offline und probiere beide Wege aus.

</details>

[Prüfe die Datei vor der Weitergabe](../../docs/guide.md#sending-an-offline-playtest). Wer sie erhält, kann alle enthaltenen Zweige einsehen, auch gesperrte Auswahlmöglichkeiten, sowie den Ausgangstext und die ausgewählten Übersetzungen. Audiodateien bleiben separat.

**Spiele.** [Importiere statische Verknüpfungen aus Twine](../../docs/guide.md#bringing-a-branching-story-from-twine) oder erstelle eigene Verzweigungen. Plotema führt keine Twine-Skripte oder -Makros aus. Weitere Informationen findest du in der [Dokumentation zur Laufzeitumgebung](../../crates/runtime/README.md) und in den Anleitungen für [Unreal Engine](../../integrations/unreal/README.md), [Unity](../../integrations/unity/README.md) und [reaktive Dialoge in Godot](../../integrations/godot/README.md).

## Plotema herunterladen

Suche auf [GitHub Releases](https://github.com/tomasmarekk/plotema/releases) nach **0.1.0 RC1**. Falls dort noch keine Pakete aufgeführt sind, kannst du Plotema [aus dem Quellcode starten](#aus-dem-quellcode-starten). In der App findest du die Kennzeichnung RC1 unter **Settings**.

| System | Desktop-Paket |
| --- | --- |
| Windows x64 | Installationsprogramm `-windows-x64-setup.exe` oder direkt ausführbare Anwendung `-windows-x64.exe` |
| macOS | `.dmg` für Apple-Chips (`arm64`) oder Intel (`x64`) |
| Linux x64 | `.deb` oder `.AppImage` |

Die Windows-Versionen sind nicht signiert. Die direkt ausführbare Anwendung benötigt WebView2 und verwendet standardmäßig deinen gewohnten Arbeitsbereich. Die macOS-Versionen haben eine Ad-hoc-Signatur und wurden von Apple nicht notarisiert. Dein Betriebssystem kann den Start dieser Versionen blockieren. Vergleiche die SHA-256-Prüfsumme der Datei mit dem zugehörigen Eintrag in `SHA256SUMS`.

### Aus dem Quellcode starten

<details>
<summary>Den Desktop-Editor kompilieren und starten</summary>

Installiere die stabile Version von Rust über rustup, dazu Node.js 24 LTS (24.7 oder neuer), npm, tar und die [für Tauri 2 benötigten Komponenten](https://v2.tauri.app/start/prerequisites/). Führe die folgenden Befehle im Stammverzeichnis des Repositorys aus.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

Die [Anleitung zur Desktop-Entwicklung](../../docs/guide.md#desktop-development) beschreibt die Build-Optionen. Hinweise zu Tests findest du unter [Architektur und Prüfungen](../../docs/guide.md#architecture-and-checks).

</details>

### Plotema mit dem SDK und MCP steuern

Mit dem [Node.js-SDK und dem MCP-Server](../../sdk/README.md) kannst du Drehbücher bearbeiten, Handlungswege testen und den Desktop-Editor steuern. Führe nach der Einrichtung oben `npm run sdk:build` aus. Beginne im MCP-Client mit `plotema_projects` und `plotema_scenes`. Für Änderungen brauchst du `--write`.

### Hilf mit, Plotema zu verbessern

[Melde einen Fehler](https://github.com/tomasmarekk/plotema/issues) mit Angaben zu deinem Betriebssystem, deiner Plotema-Version, den ausgeführten Schritten sowie dem erwarteten und dem tatsächlichen Ergebnis. Mit einem Beispiel aus *The Last Signal* kannst du dein Manuskript für dich behalten.

Plotema steht unter der [GNU Affero General Public License, ausschließlich Version 3](../../LICENSE) (`AGPL-3.0-only`).
