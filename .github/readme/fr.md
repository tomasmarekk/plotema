# Plotema

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](../../LICENSE)

[English](../../README.md) · [Español](es.md) · [Русский](ru.md) · **Français** · [简体中文](zh-CN.md) · [日本語](ja.md) · [한국어](ko.md) · [Deutsch](de.md) · [Português do Brasil](pt-BR.md)

Plotema est un éditeur de bureau libre et open source pour l’écriture de scénarios, de romans et de récits à embranchements. Écrivez une scène, explorez les choix qui y mènent, puis relisez tout le parcours d’un seul tenant, comme un scénario.

Vous pouvez travailler hors ligne sans créer de compte. Pour un projet collectif, [hébergez un espace de travail sur votre propre serveur](../../docs/hosting.md) et invitez d’autres personnes à écrire ou à relire le texte.

**[Téléchargements](https://github.com/tomasmarekk/plotema/releases)** · [Guide d’utilisation](../../docs/guide.md) · [Sauvegarde et restauration](../../docs/guide.md#workspace-backups) · [Moteur narratif](../../crates/runtime/README.md)

![The Night Watch dans l’éditeur de scénario, avec les répliques de Mara et les fils narratifs qui se rejoignent dans cette scène](../screenshots/writing.png)

## Essayez deux versions de la même scène

Au premier lancement, Plotema ouvre *The Last Signal*. Mara est seule dans un phare quand une voix familière résonne à la radio. Son frère lui demande d’éteindre le feu du phare.

1. Dans **The Night Watch**, choisissez **Play → Check the logbook → Continue**. Dans **Footsteps Below**, Mara peut alors montrer la page à Ida en choisissant **Show Ida the page**.
2. Revenez au début et choisissez **Answer the call → Continue**. Sur le même palier, Mara peut maintenant interroger Eli sur le feu du phare avec **Ask Eli about the light**.
3. Ouvrez **Inspect path**. Le premier parcours donne à Mara une page du journal de bord. Dans le second, elle reçoit un appel radio et gagne deux points de **Trust**. Choisissez **Edit path in script** pour relire la conversation dans son contexte et la retravailler.

Les deux parcours mènent à une seule et même scène, *Footsteps Below*. Il suffit de modifier une fois la description du bruit de la clé dans la serrure pour que la nouvelle ligne apparaisse dans les deux parcours.

![Sur la carte du récit, les deux branches qui partent de The Night Watch se rejoignent dans Footsteps Below](../screenshots/story-map.png)

Choisissez **File → New project** pour commencer votre propre récit. La commande **File → Projects → Sample project** vous donne une nouvelle copie du projet d’exemple.

## Du brouillon à l’enregistrement

| Votre objectif | Marche à suivre |
| --- | --- |
| Avancer une révélation | Réorganisez les [fiches de scènes](../../docs/guide.md#planning-on-scene-cards), puis vérifiez [ce que sait chaque personnage](../../docs/guide.md#checking-what-a-character-knows) au moment où il entre en scène. |
| Lire un chapitre d’une traite | [Écrivez en continu d’une scène à l’autre](../../docs/guide.md#writing-across-scenes). Le découpage en scènes reste disponible pour la navigation et l’export. |
| Vérifier une réécriture | [Enregistrez un parcours comme test du récit](../../docs/guide.md#testing-a-story-after-a-rewrite). Rejouez-le pour repérer le premier choix qui a changé. |
| Envoyer un scénario à un collègue | [Préparez le scénario](../../docs/guide.md#preparing-a-screenplay) au format PDF ou Fountain. Les échanges au format FDX sont expérimentaux. Vérifiez le résultat dans l’éditeur du destinataire. |
| Mettre à jour une traduction | Échangez des [fichiers XLIFF](../../docs/guide.md#translating-a-project). Si une réplique originale change, les traductions déjà approuvées repassent en relecture. |
| Enregistrer une deuxième prise | [Préparez des extraits du scénario](../../docs/guide.md#preparing-actor-sides) pour un seul interprète. Si vous réécrivez une réplique déjà enregistrée, Plotema indique qu’il faut [la réenregistrer](../../docs/guide.md#preparing-a-recording-session). |

![Tableau des dialogues avec les répliques d’Eli, leur état d’enregistrement et l’indication de jeu pour la réplique sélectionnée](../screenshots/dialogue.png)

## Faites essayer votre histoire

Choisissez **File → Delivery → Build**, sélectionnez la scène de départ et la langue, puis cliquez sur **Download HTML**. Envoyez le fichier à la personne qui va lire votre histoire. Elle pourra l’ouvrir hors ligne dans un navigateur récent, sans installer Plotema.

Pour un texte en prose, cochez **Include action and directions**. Avant l’envoi, relisez ces paragraphes pour vérifier qu’ils ne contiennent pas de notes privées. [Organiser un test de jeu hors ligne](../../docs/guide.md#sending-an-offline-playtest)

La vue **Locations** répond à une autre question que la carte du récit. Si Mara quitte le phare maintenant, où pourrait-elle se trouver au prochain appel radio ?

![Scènes repérées sur une carte du littoral de North Point et itinéraires entre les lieux](../screenshots/locations.png)

Pour créer un jeu, commencez par le [format d’exécution et le lecteur de récits](../../crates/runtime/README.md). Les guides pour [Godot](../../integrations/godot/README.md), [Unity](../../integrations/unity/README.md) et [Unreal Engine](../../integrations/unreal/README.md) expliquent comment intégrer le moteur narratif, donnent des exemples et précisent les limites actuelles.

## Télécharger Plotema

**La version 0.1.0 RC1 est une préversion.** [Sauvegardez votre espace de travail](../../docs/guide.md#workspace-backups) avant d’ouvrir un projet existant. Sur la [page des versions](https://github.com/tomasmarekk/plotema/releases), choisissez le fichier qui correspond à votre ordinateur.

| Système | Application de bureau |
| --- | --- |
| Windows x64 | Programme d’installation `-setup.exe` ou fichier `.exe` autonome |
| macOS | `.dmg` pour puce Apple (`arm64`) ou processeur Intel (`x64`) |
| Linux x64 | `.deb` ou `.AppImage` |

Les versions pour Windows ne sont pas signées. Celles pour macOS portent une signature ad hoc et ne sont pas notariées par Apple. Le système d’exploitation peut bloquer leur lancement. Vérifiez le fichier téléchargé à l’aide de la somme de contrôle indiquée dans `SHA256SUMS`.

### Lancer Plotema à partir des sources

Installez la version stable de Rust, Node.js 24 LTS (24.7 ou version ultérieure), npm, tar et les [prérequis de Tauri 2](https://v2.tauri.app/start/prerequisites/) pour votre plateforme. Exécutez les commandes suivantes à la racine du dépôt.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

Consultez la section [Développement de l’application de bureau](../../docs/guide.md#desktop-development) pour les options de compilation et la section [Architecture et vérifications](../../docs/guide.md#architecture-and-checks) pour les tests.

## Aidez-nous à améliorer Plotema

Si vous rencontrez un problème, [signalez-le sur GitHub](https://github.com/tomasmarekk/plotema/issues). Précisez votre système d’exploitation, la version de Plotema, les étapes suivies et le résultat attendu. Un court exemple tiré de *The Last Signal* aidera les autres à reproduire le problème sans que vous ayez à partager votre manuscrit.

Plotema est distribué sous la licence [GNU Affero General Public License v3.0](../../LICENSE).
