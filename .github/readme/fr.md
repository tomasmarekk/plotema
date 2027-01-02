![The Night Watch dans l’éditeur de scénario de Plotema, avec le plan des scènes et deux fils narratifs qui se croisent](../screenshots/writing.png)

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](../../LICENSE)

**Logiciel libre d’écriture de scénarios pour le cinéma, la télévision et les jeux vidéo.**

Écrivez un scénario, tracez les grandes lignes d’une saison ou imaginez des dialogues qui changent au gré des choix du joueur. Le scénario, la carte du récit et le tableau des dialogues s’appuient sur les mêmes scènes. Réécrivez une réplique une seule fois pour voir quelles traductions sont à relire et quelles prises sont à refaire.

Travaillez hors ligne sous Windows, macOS ou Linux sans créer de compte. Vous pouvez aussi [héberger un espace de travail partagé](../../docs/hosting.md) pour votre équipe de scénaristes.

**[Télécharger Plotema](#télécharger-plotema)** · [Découvrir le projet d’exemple](#jouer-à-the-last-signal) · [Guide d’utilisation](../../docs/guide.md)

**0.1.0 RC1** est une préversion. [Sauvegardez votre espace de travail](../../docs/guide.md#workspace-backups) avant de la lancer avec vos données existantes.

Langues [English](../../README.md) · [Español](es.md) · [Русский](ru.md) · **Français** · [简体中文](zh-CN.md) · [日本語](ja.md) · [한국어](ko.md) · [Deutsch](de.md) · [Português do Brasil](pt-BR.md)

## Écrire pour le cinéma et la télévision

Dans **File → New project**, choisissez **Feature film** pour partir d’un plan en trois actes ou **Series** pour préparer les épisodes. Si vous avez déjà la première phrase en tête, commencez par une scène vierge.

- **Essayez une autre ouverture.** Réorganisez les [fiches de scènes](../../docs/guide.md#trying-and-saving-a-different-order) et comparez le nouvel ordre à votre version de travail avant de l’appliquer.
- **Trouvez la réplique juste.** Lisez des [variantes de dialogue](../../docs/guide.md#trying-alternate-lines) en contexte, écrivez un échange où [deux personnages parlent en même temps](../../docs/guide.md#writing-two-voices-at-once) ou répétez un rôle en masquant vos répliques lors d’une [lecture à la table](../../docs/guide.md#rehearsing-a-script-or-a-played-path).
- **Préparez le tournage.** Réglez la durée des [vignettes du storyboard](../../docs/guide.md#cutting-a-storyboard) en fonction des dialogues, [vérifiez qui apparaît dans chaque scène](../../docs/guide.md#tracking-a-cast-across-scenes) et [dressez la liste des accessoires et des costumes](../../docs/guide.md#breaking-down-a-script-for-production).
- **Diffusez les pages révisées.** Conservez la pagination après une réécriture et [exportez uniquement les pages modifiées](../../docs/guide.md#issuing-pages-to-cast-and-crew) pour les interprètes et l’équipe technique.

**Essayez dans le projet d’exemple.** Dans *The Last Signal*, sélectionnez **The Night Watch** et ouvrez [Storyboard](../../docs/guide.md#cutting-a-storyboard). À `00:07.400`, le storyboard passe à un plan sur la réaction de Mara alors qu’Eli parle encore. Avancez la coupe et observez l’effet sur la scène.

Vous écrivez un roman ? [Écrivez en continu d’une scène à l’autre](../../docs/guide.md#writing-across-scenes) en gardant le plan des chapitres sous les yeux. Les [modèles de projet](../../docs/guide.md#starting-from-a-template) couvrent aussi les pièces de théâtre et les fictions sonores.

## Écrire pour les jeux vidéo et la fiction interactive

Reliez les scènes sur la carte du récit. Faites dépendre une réponse d’un choix antérieur, jouez le parcours obtenu et [retravaillez l’ensemble comme un scénario continu](../../docs/guide.md#writing-along-a-playable-path).

![Sur la carte du récit, The Night Watch mène à A Familiar Voice et à The Logbook. Les deux branches se rejoignent dans Footsteps Below](../screenshots/story-map.png)

### Jouer à The Last Signal

À la radio, Mara croit reconnaître la voix de son frère disparu. Allez-vous répondre ou consulter le journal de bord du phare ? Les deux choix mènent à la même cage d’escalier. Chacun débloque une réplique différente.

<details>
<summary>Essayer les deux parcours et réécrire leur scène commune</summary>

Lorsque vous créez un espace de travail dans l’application de bureau, *The Last Signal* s’ouvre automatiquement. Pour en obtenir une nouvelle copie, choisissez **File → Projects → Sample project**.

1. Dans **The Night Watch**, choisissez **Play → Check the logbook → Continue**. Dans **Footsteps Below**, ouvrez **Inspect path**. Le champ **Evidence** indique **Logbook**. Mara peut donc montrer la page à Ida avec **Show Ida the page**.
2. Choisissez **Restart → Answer the call → Continue**. De retour dans la même scène, le champ **Evidence** indique maintenant **Radio call** et la valeur de **Trust** est de **2**. Mara peut interroger Eli sur le feu du phare avec **Ask Eli about the light**.
3. Choisissez **Edit path in script**. Modifiez la phrase « A key scrapes in the lock » et rejouez les deux parcours. Une seule modification suffit pour changer la scène dans les deux cas.

</details>

[Enregistrez un parcours comme test du récit](../../docs/guide.md#testing-a-story-after-a-rewrite) pour repérer les changements dans les choix disponibles, l’état du récit ou les dénouements après une réécriture.

## Veiller à la cohérence du récit

Mara trouve deux pièces de monnaie dans son manteau. Le joueur a-t-il entendu la conversation qui leur donne tout leur sens ? [Comparez les parcours](../../docs/guide.md#checking-setups-and-payoffs) pour trouver celui qui fait l’impasse sur cette scène préparatoire.

Pour une réplique donnée, vérifiez [ce que savent les personnages](../../docs/guide.md#checking-what-a-character-knows) et [qui détient un objet précis](../../docs/guide.md#tracking-an-object-through-a-story) à ce moment du récit. Réutilisez les [fiches des personnages](../../docs/guide.md#reusing-a-cast-in-another-project) ainsi que les [fiches de l’univers et les lieux](../../docs/guide.md#reusing-a-world-across-episodes) d’un épisode à l’autre.

## Du dialogue au studio d’enregistrement

Dans *The Night Watch*, la première réplique d’Eli porte les mentions **Final** et **Recorded**.

![Le premier appel radio d’Eli porte les mentions Final et Recorded dans le tableau des dialogues](../screenshots/dialogue.png)

Remplacez « Can you see us? » par « Can you still see us? » et ouvrez **Dialogue**. La réplique porte maintenant les mentions **In review** et **Pickup**. L’équipe voit quelle prise est à refaire.

- **Pour les interprètes**, [préparez des extraits de scénario](../../docs/guide.md#preparing-actor-sides) avec les scènes choisies, les dernières répliques des autres personnages avant chaque intervention et une note à leur intention.
- **Pour la direction artistique**, [planifiez une séance d’enregistrement](../../docs/guide.md#preparing-a-recording-session), comparez les prises et suivez les répliques à réenregistrer.
- **Pour la traduction**, [échangez des fichiers XLIFF](../../docs/guide.md#exchange-translations-with-a-localization-team) et relisez les traductions déjà approuvées lorsque le dialogue original change.

## Écrire en équipe

[Répartissez les scènes entre les scénaristes](../../docs/guide.md#assigning-scenes-to-writers), proposez une modification sur une réplique précise et [relisez les changements](../../docs/guide.md#reviewing-a-script) ensemble dans un navigateur. Comparez les versions et [rétablissez une ancienne réplique](../../docs/guide.md#tracking-versions-and-recovering-a-line) sans remplacer toute la version de travail.

## Partager un scénario ou un récit jouable

**Scénarios.** Choisissez **File → Page preview → Save PDF** pour obtenir une [copie de lecture](../../docs/guide.md#preparing-a-screenplay). Vous pouvez [importer](../../docs/guide.md#reviewing-a-screenplay-before-import) ou [exporter](../../docs/guide.md#sending-an-editable-screenplay) des fichiers Fountain et Final Draft FDX. Les échanges au format FDX sont expérimentaux. Vérifiez le résultat dans l’éditeur du destinataire.

**Tests de jeu hors ligne.** Les lecteurs peuvent ouvrir un seul fichier HTML dans un navigateur récent et [vous renvoyer leur parcours commenté](../../docs/guide.md#reviewing-feedback-from-several-branches). Aucune installation ni création de compte n’est nécessaire.

<details>
<summary>Préparer un test hors ligne de The Last Signal</summary>

1. Ouvrez **File → Delivery → Build**. Choisissez la scène de départ et la partie du récit à inclure. Pour le projet d’exemple, activez **Include action and directions** afin que les lecteurs voient la page du journal de bord et ce qui se passe dans la cage d’escalier.
2. Ajoutez les traductions disponibles, puis choisissez **Download HTML**. Ouvrez le fichier hors ligne et essayez les deux parcours.

</details>

[Vérifiez le fichier avant de le partager](../../docs/guide.md#sending-an-offline-playtest). Les lecteurs peuvent examiner toutes les branches incluses, y compris les choix verrouillés, ainsi que le texte original et les traductions sélectionnées. Les fichiers audio restent séparés.

**Jeux vidéo.** [Importez les liens statiques d’un récit Twine](../../docs/guide.md#bringing-a-branching-story-from-twine) ou créez vos propres embranchements. Plotema n’exécute ni les scripts ni les macros de Twine. Consultez la documentation du [moteur narratif](../../crates/runtime/README.md) et les guides pour [Unreal Engine](../../integrations/unreal/README.md), [Unity](../../integrations/unity/README.md) et les [dialogues réactifs dans Godot](../../integrations/godot/README.md).

## Télécharger Plotema

Cherchez la version **0.1.0 RC1** sur [GitHub Releases](https://github.com/tomasmarekk/plotema/releases). Si les fichiers ne sont pas encore disponibles, vous pouvez [lancer Plotema à partir des sources](#lancer-plotema-à-partir-des-sources). Dans l’application, la mention RC1 figure dans **Settings**.

| Système | Application de bureau |
| --- | --- |
| Windows x64 | Programme d’installation `-windows-x64-setup.exe` ou application autonome `-windows-x64.exe` |
| macOS | `.dmg` pour puce Apple (`arm64`) ou processeur Intel (`x64`) |
| Linux x64 | `.deb` ou `.AppImage` |

Les versions pour Windows ne sont pas signées. L’application autonome nécessite WebView2 et utilise par défaut votre espace de travail habituel. Les versions pour macOS portent une signature ad hoc et ne sont pas notariées par Apple. Votre système d’exploitation peut bloquer le lancement de ces versions. Comparez l’empreinte SHA-256 du fichier à celle indiquée dans `SHA256SUMS`.

### Lancer Plotema à partir des sources

<details>
<summary>Compiler et lancer l’éditeur de bureau</summary>

Installez la version stable de Rust avec rustup, puis Node.js 24 LTS (24.7 ou version ultérieure), npm, tar et les [prérequis de Tauri 2](https://v2.tauri.app/start/prerequisites/). Exécutez les commandes suivantes à la racine du dépôt.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

Consultez la section [Développement de l’application de bureau](../../docs/guide.md#desktop-development) pour les options de compilation et la section [Architecture et vérifications](../../docs/guide.md#architecture-and-checks) pour les tests.

</details>

### Piloter Plotema avec le SDK et MCP

Le [SDK Node.js et le serveur MCP](../../sdk/README.md) permettent de modifier les scénarios, de tester des parcours et de piloter l’éditeur de bureau. Une fois les dépendances installées, lancez `npm run sdk:build`. Dans le client MCP, commencez par `plotema_projects` et `plotema_scenes`. Ajoutez `--write` pour autoriser les modifications.

### Aidez-nous à améliorer Plotema

[Signalez un problème](https://github.com/tomasmarekk/plotema/issues) en précisant votre système d’exploitation, la version de Plotema, les étapes suivies, le résultat attendu et ce qui s’est produit. Un exemple tiré de *The Last Signal* vous évite de partager votre manuscrit.

Plotema est distribué sous la licence [GNU Affero General Public License, version 3 uniquement](../../LICENSE) (`AGPL-3.0-only`).
