# Plotema

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](../../LICENSE)

[English](../../README.md) · [Español](es.md) · [Русский](ru.md) · [Français](fr.md) · [简体中文](zh-CN.md) · [日本語](ja.md) · [한국어](ko.md) · **Deutsch** · [Português do Brasil](pt-BR.md)

Plotema ist ein quelloffener Desktop-Editor für Drehbücher, Romane und Geschichten mit verzweigten Handlungssträngen. Schreib eine Szene, spiel die Entscheidungen durch, die zu ihr führen, und lies anschließend den gesamten Weg als zusammenhängendes Drehbuch.

Du kannst ohne Konto offline arbeiten. Für gemeinsame Projekte kannst du [einen Arbeitsbereich auf deinem eigenen Server einrichten](../../docs/hosting.md) und andere zum Mitschreiben und Gegenlesen einladen.

**[Downloads](https://github.com/tomasmarekk/plotema/releases)** · [Handbuch](../../docs/guide.md) · [Datensicherung und Wiederherstellung](../../docs/guide.md#workspace-backups) · [Laufzeitumgebung für Geschichten](../../crates/runtime/README.md)

![The Night Watch im Drehbucheditor mit Maras Dialog und den Handlungssträngen, die in dieser Szene zusammenlaufen](../screenshots/writing.png)

## Probiere zwei Varianten derselben Szene aus

Beim ersten Start öffnet Plotema *The Last Signal*. Mara ist allein im Leuchtturm, als sie über Funk eine vertraute Stimme hört. Ihr Bruder bittet sie, das Leuchtfeuer zu löschen.

1. Wähle in **The Night Watch** nacheinander **Play → Check the logbook → Continue**. In **Footsteps Below** kann Mara nun mit **Show Ida the page** die Seite aus dem Logbuch zeigen.
2. Geh zurück zum Anfang und wähle **Answer the call → Continue**. Auf demselben Treppenabsatz kann Mara jetzt mit **Ask Eli about the light** nach dem Leuchtfeuer fragen.
3. Öffne **Inspect path**. Auf dem ersten Weg erhält Mara eine Seite aus dem Logbuch. Auf dem zweiten erhält sie einen Funkspruch und zwei Punkte für **Trust**. Wähle **Edit path in script**, um das Gespräch im Zusammenhang zu lesen und zu überarbeiten.

Beide Wege führen zu ein und derselben Szene *Footsteps Below*. Beschreibe das Geräusch des Schlüssels im Schloss einmal anders, und die neue Zeile erscheint auf beiden Wegen.

![Die Handlungskarte zeigt, wie die beiden Zweige aus The Night Watch in Footsteps Below wieder zusammenlaufen](../screenshots/story-map.png)

Mit **File → New project** beginnst du deine eigene Geschichte. Über **File → Projects → Sample project** erhältst du eine neue Kopie des Beispielprojekts.

## Vom Entwurf bis zur Aufnahme

| Was du vorhast | So geht’s |
| --- | --- |
| Ein Geheimnis früher lüften | Ordne die [Szenenkarten](../../docs/guide.md#planning-on-scene-cards) neu und prüfe dann, [was jede Figur weiß](../../docs/guide.md#checking-what-a-character-knows), wenn sie in der Szene auftritt. |
| Ein Kapitel am Stück lesen | [Schreib über Szenengrenzen hinweg](../../docs/guide.md#writing-across-scenes). Die Szenenstruktur bleibt für die Navigation und den Export erhalten. |
| Eine Überarbeitung prüfen | [Speichere einen Weg durch die Geschichte als Test](../../docs/guide.md#testing-a-story-after-a-rewrite). Spiel ihn erneut durch, um die erste Entscheidung zu finden, die sich geändert hat. |
| Ein Drehbuch weitergeben | [Bereite das Drehbuch](../../docs/guide.md#preparing-a-screenplay) als PDF oder im Fountain-Format vor. Der Austausch über FDX ist experimentell. Prüfe das Ergebnis in dem Editor, in dem das Drehbuch weiterbearbeitet wird. |
| Eine Übersetzung aktualisieren | Tausche [XLIFF-Dateien](../../docs/guide.md#translating-a-project) aus. Ändert sich der Originaldialog, werden bereits freigegebene Übersetzungen erneut zur Prüfung vorgelegt. |
| Einen zweiten Take aufnehmen | [Stelle die Szenenauszüge](../../docs/guide.md#preparing-actor-sides) für eine einzelne Person zusammen. Wenn du eine bereits aufgenommene Zeile umschreibst, markiert Plotema sie für eine [Nachaufnahme](../../docs/guide.md#preparing-a-recording-session). |

![Dialogtabelle mit Elis Text, Aufnahmestatus und Regieanweisung für die ausgewählte Zeile](../screenshots/dialogue.png)

## Lass andere deine Geschichte durchspielen

Wähle **File → Delivery → Build**, lege die Startszene und die Sprache fest und klicke auf **Download HTML**. Schick die Datei zum Probelesen weiter. Sie lässt sich in einem modernen Browser offline öffnen, ohne dass Plotema installiert sein muss.

Setze bei Prosa ein Häkchen bei **Include action and directions**. Lies diese Absätze vor der Weitergabe noch einmal durch und prüfe, ob sie private Notizen enthalten. [So organisierst du einen Offline-Spieltest](../../docs/guide.md#sending-an-offline-playtest)

Die Ansicht **Locations** beantwortet eine andere Frage als die Handlungskarte. Wenn Mara jetzt den Leuchtturm verlässt, wo könnte sie beim nächsten Funkspruch sein?

![Auf einer Küstenkarte von North Point sind Szenen und die Wege zwischen den Schauplätzen eingezeichnet](../screenshots/locations.png)

Für Spiele findest du den Einstieg unter [Laufzeitformat und Player](../../crates/runtime/README.md). Die Anleitungen für [Godot](../../integrations/godot/README.md), [Unity](../../integrations/unity/README.md) und [Unreal Engine](../../integrations/unreal/README.md) erklären die Einbindung, zeigen Beispiele und beschreiben die aktuellen Einschränkungen.

## Plotema herunterladen

**0.1.0 RC1 ist eine Vorabversion.** [Sichere deinen Arbeitsbereich](../../docs/guide.md#workspace-backups), bevor du ein bestehendes Projekt öffnest. Wähle auf der [Release-Seite](https://github.com/tomasmarekk/plotema/releases) das passende Paket für deinen Rechner.

| System | Desktop-Paket |
| --- | --- |
| Windows x64 | Installationsprogramm `-setup.exe` oder direkt ausführbare `.exe` |
| macOS | `.dmg` für Apple-Chips (`arm64`) oder Intel (`x64`) |
| Linux x64 | `.deb` oder `.AppImage` |

Die Windows-Versionen sind nicht signiert. Die macOS-Versionen haben eine Ad-hoc-Signatur und wurden von Apple nicht notarisiert. Das Betriebssystem kann den Start blockieren. Prüfe die heruntergeladene Datei anhand der Prüfsumme in `SHA256SUMS`.

### Aus dem Quellcode starten

Installiere die stabile Version von Rust, Node.js 24 LTS (24.7 oder neuer), npm, tar und die [für Tauri 2 benötigten Komponenten](https://v2.tauri.app/start/prerequisites/) für deine Plattform. Führe die folgenden Befehle im Stammverzeichnis des Repositorys aus.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

Die [Anleitung zur Desktop-Entwicklung](../../docs/guide.md#desktop-development) beschreibt die Build-Optionen. Hinweise zu Tests findest du unter [Architektur und Prüfungen](../../docs/guide.md#architecture-and-checks).

## Hilf mit, Plotema zu verbessern

Wenn etwas nicht funktioniert, [melde den Fehler](https://github.com/tomasmarekk/plotema/issues). Nenne dein Betriebssystem und deine Plotema-Version. Beschreibe, welche Schritte du ausgeführt hast und was du erwartet hast. Mit einem kurzen Beispiel aus *The Last Signal* können andere das Problem nachvollziehen, ohne dass du dein Manuskript weitergeben musst.

Plotema steht unter der [GNU Affero General Public License v3.0](../../LICENSE).
