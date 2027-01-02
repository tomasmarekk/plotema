![Сцена The Night Watch в редакторе сценариев Plotema. Слева план сцен, справа две пересекающиеся сюжетные линии.](../screenshots/writing.png)

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](../../LICENSE)

**Редактор с открытым исходным кодом для сценаристов кино, телевидения и игр.**

Напишите черновик сценария, наметьте план сезона или придумайте диалоги, которые меняются в зависимости от решений игрока. Сценарий, карта сюжета и таблица диалогов используют одни и те же сцены. Перепишите реплику один раз, и вы увидите, какие переводы нужно проверить и какие реплики придётся записать заново.

Работайте в Windows, macOS или Linux без интернета и учётной записи. Для команды сценаристов можно [развернуть общее рабочее пространство на своём сервере](../../docs/hosting.md).

**[Скачать Plotema](#скачать-plotema)** · [Попробовать на примере](#прохождение-the-last-signal) · [Руководство пользователя](../../docs/guide.md)

**0.1.0 RC1** — предварительная версия. Прежде чем запускать её с уже имеющимися данными, [создайте резервную копию рабочего пространства](../../docs/guide.md#workspace-backups).

Языки [English](../../README.md) · [Español](es.md) · **Русский** · [Français](fr.md) · [简体中文](zh-CN.md) · [日本語](ja.md) · [한국어](ko.md) · [Deutsch](de.md) · [Português do Brasil](pt-BR.md)

## Сценарии для кино и телевидения

В меню **File → New project** выберите **Feature film**, чтобы начать с плана из трёх актов, или **Series**, чтобы спланировать серии. Если вы уже придумали первую фразу, начните с пустой сцены.

- **Попробуйте другое начало.** Переставьте [карточки сцен](../../docs/guide.md#trying-and-saving-a-different-order) и сравните новый порядок с черновиком, прежде чем применять изменения.
- **Найдите точную реплику.** Прочитайте [разные варианты диалога](../../docs/guide.md#trying-alternate-lines) в контексте сцены, напишите [реплики двух персонажей, которые говорят одновременно](../../docs/guide.md#writing-two-voices-at-once), или отрепетируйте роль, скрыв свой текст на [читке сценария](../../docs/guide.md#rehearsing-a-script-or-a-played-path).
- **Спланируйте съёмки.** Согласуйте длительность [планов в раскадровке](../../docs/guide.md#cutting-a-storyboard) с диалогом, [проверьте, кто появляется в каждой сцене](../../docs/guide.md#tracking-a-cast-across-scenes), и [составьте списки реквизита и костюмов](../../docs/guide.md#breaking-down-a-script-for-production).
- **Разошлите исправленные страницы.** Сохраните нумерацию страниц после правок и [экспортируйте только изменённые страницы](../../docs/guide.md#issuing-pages-to-cast-and-crew) для актёров и съёмочной группы.

**Попробуйте на примере.** В *The Last Signal* выберите сцену **The Night Watch** и откройте [Storyboard](../../docs/guide.md#cutting-a-storyboard). На отметке `00:07.400` в раскадровке появляется план с реакцией героини Mara, хотя Eli ещё говорит. Перенесите склейку на более ранний момент и посмотрите, как изменится сцена.

Пишете роман? [Работайте над текстом без разрывов между сценами](../../docs/guide.md#writing-across-scenes), держа перед глазами план глав. Среди [шаблонов проектов](../../docs/guide.md#starting-from-a-template) есть также пьесы и радиоспектакли.

## Сценарии для игр и интерактивной литературы

Соедините сцены на карте сюжета. Настройте ответ так, чтобы он зависел от предыдущего решения игрока, пройдите получившийся путь и [отредактируйте его как единый сценарий](../../docs/guide.md#writing-along-a-playable-path).

![На карте сюжета из The Night Watch ведут две ветви, к A Familiar Voice и к The Logbook. В Footsteps Below они снова сходятся](../screenshots/story-map.png)

### Прохождение The Last Signal

Mara слышит по рации голос, похожий на голос её пропавшего брата. Ответить на вызов или заглянуть в журнал маяка? Оба пути ведут на одну и ту же лестничную площадку, но в каждом случае открывается своя реплика.

<details>
<summary>Пройдите оба пути и перепишите общую для них сцену</summary>

В новом рабочем пространстве настольного приложения открывается *The Last Signal*. Чтобы получить свежую копию примера, выберите **File → Projects → Sample project**.

1. В сцене **The Night Watch** выберите **Play → Check the logbook → Continue**. В сцене **Footsteps Below** откройте **Inspect path**. В поле **Evidence** указано **Logbook**, поэтому Mara может показать страницу из журнала, выбрав **Show Ida the page**.
2. Выберите **Restart → Answer the call → Continue**. Вы снова окажетесь в той же сцене. Теперь в поле **Evidence** указано **Radio call**, а значение **Trust** равно **2**. Теперь Mara может спросить об огне маяка, выбрав **Ask Eli about the light**.
3. Выберите **Edit path in script**. Измените строку «A key scrapes in the lock» и пройдите оба пути ещё раз. Одна правка изменит сцену на обоих путях.

</details>

[Сохраните путь как тест истории](../../docs/guide.md#testing-a-story-after-a-rewrite), чтобы после переработки сценария заметить изменения в доступных вариантах выбора, состоянии сюжета или концовках.

## Как следить за логикой сюжета

Mara находит в пальто две монеты. Слышал ли игрок разговор, из которого становится понятно, почему они важны? [Сравните пути](../../docs/guide.md#checking-setups-and-payoffs) и найдите тот, на котором игрок пропускает эту подсказку.

Для любой реплики можно проверить, [что известно персонажам](../../docs/guide.md#checking-what-a-character-knows) и [у кого находится определённый предмет](../../docs/guide.md#tracking-an-object-through-a-story) в этот момент. Используйте [профили персонажей](../../docs/guide.md#reusing-a-cast-in-another-project), [записи о мире и локации](../../docs/guide.md#reusing-a-world-across-episodes) в разных сериях.

## От диалога до студийной записи

У первой реплики персонажа Eli в сцене *The Night Watch* стоят отметки **Final** и **Recorded**.

![В таблице диалогов первый вызов Eli по рации отмечен как Final и Recorded.](../screenshots/dialogue.png)

Замените «Can you see us?» на «Can you still see us?» и откройте **Dialogue**. У реплики теперь стоят отметки **In review** и **Pickup**. Команда сразу видит, какой дубль нужно заменить.

- **Для актёров** [подготовьте отрывки сценария](../../docs/guide.md#preparing-actor-sides) с выбранными сценами, репликами партнёров, после которых нужно вступать, и примечанием для исполнителя.
- **Для режиссёров** можно [спланировать сеанс записи](../../docs/guide.md#preparing-a-recording-session), сравнить дубли и отметить реплики, которые нужно записать заново.
- **Для переводчиков** предусмотрен [обмен файлами XLIFF](../../docs/guide.md#exchange-translations-with-a-localization-team) и проверка утверждённых переводов при изменении исходного диалога.

## Работа в команде

[Распределите сцены между авторами](../../docs/guide.md#assigning-scenes-to-writers), предложите изменить конкретную реплику и вместе [проверьте правки](../../docs/guide.md#reviewing-a-script) в браузере. Сравните редакции и [восстановите прежний текст реплики](../../docs/guide.md#tracking-versions-and-recovering-a-line), сохранив остальной черновик без изменений.

## Как поделиться сценарием или интерактивной историей

**Сценарии.** Выберите **File → Page preview → Save PDF**, чтобы получить [экземпляр для чтения](../../docs/guide.md#preparing-a-screenplay). Доступны [импорт](../../docs/guide.md#reviewing-a-screenplay-before-import) и [экспорт](../../docs/guide.md#sending-an-editable-screenplay) в форматах Fountain и Final Draft FDX. Обмен файлами FDX пока экспериментальный. Проверьте результат в редакторе получателя.

**Тестовые прохождения без интернета.** Читатели могут открыть один HTML-файл в современном браузере и [отправить вам пройденный путь с комментариями](../../docs/guide.md#reviewing-feedback-from-several-branches). Устанавливать приложение и создавать учётную запись не нужно.

<details>
<summary>Подготовьте The Last Signal для тестового прохождения без интернета</summary>

1. Откройте **File → Delivery → Build**. Выберите начальную сцену и укажите, какую часть истории включить в файл. Для этого примера включите **Include action and directions**, чтобы читатели увидели страницу из журнала и узнали, что происходит на лестнице.
2. Добавьте переводы, если они есть, и выберите **Download HTML**. Откройте файл без подключения к интернету и попробуйте оба пути.

</details>

[Проверьте файл перед отправкой](../../docs/guide.md#sending-an-offline-playtest). Читатели могут изучить все включённые в него ветви, в том числе заблокированные варианты выбора, а также исходный текст и выбранные переводы. Аудиофайлы остаются отдельно.

**Игры.** [Импортируйте статические ссылки из Twine](../../docs/guide.md#bringing-a-branching-story-from-twine) или создайте собственные развилки. Plotema не выполняет скрипты и макросы Twine. См. документацию по [среде исполнения историй](../../crates/runtime/README.md) и руководства по [Unreal Engine](../../integrations/unreal/README.md), [Unity](../../integrations/unity/README.md) и [диалогам в Godot, которые реагируют на события игры](../../integrations/godot/README.md).

## Скачать Plotema

Найдите версию **0.1.0 RC1** в разделе [GitHub Releases](https://github.com/tomasmarekk/plotema/releases). Если пакетов ещё нет, можно [запустить Plotema из исходного кода](#запуск-из-исходного-кода). В приложении обозначение RC1 отображается в разделе **Settings**.

| Система | Пакет приложения |
| --- | --- |
| Windows x64 | Установщик `-windows-x64-setup.exe` или приложение без установки `-windows-x64.exe` |
| macOS | `.dmg` для процессоров Apple silicon (`arm64`) или Intel (`x64`) |
| Linux x64 | `.deb` или `.AppImage` |

Сборки для Windows не подписаны. Версия без установки требует WebView2 и по умолчанию использует ваше обычное рабочее пространство. Сборки для macOS имеют подпись ad hoc и не прошли нотариальную проверку Apple. Операционная система может заблокировать запуск этих сборок. Сравните контрольную сумму SHA-256 файла с соответствующей записью в `SHA256SUMS`.

### Запуск из исходного кода

<details>
<summary>Сборка и запуск настольного редактора</summary>

Установите стабильную версию Rust через rustup, а также Node.js 24 LTS (24.7 или новее), npm, tar и [необходимые компоненты Tauri 2](https://v2.tauri.app/start/prerequisites/). Выполните эти команды в корневом каталоге репозитория.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

В разделе [о разработке настольного приложения](../../docs/guide.md#desktop-development) описаны варианты сборки, а в разделе [об архитектуре и проверках](../../docs/guide.md#architecture-and-checks) — тесты.

</details>

### Управление Plotema через SDK и MCP

[SDK для Node.js и сервер MCP](../../sdk/README.md) позволяют редактировать сценарии, проверять сюжетные ветки и управлять настольным редактором. После установки зависимостей выполните `npm run sdk:build`. В клиенте MCP начните с `plotema_projects` и `plotema_scenes`. Для записи изменений добавьте `--write`.

### Помогите улучшить Plotema

[Сообщите о проблеме](https://github.com/tomasmarekk/plotema/issues). Укажите операционную систему, версию Plotema, последовательность действий, ожидаемый и фактический результат. Пример на основе *The Last Signal* позволит сохранить рукопись в тайне.

Plotema распространяется на условиях лицензии [GNU Affero General Public License, только версия 3](../../LICENSE) (`AGPL-3.0-only`).
