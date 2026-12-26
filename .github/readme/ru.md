# Plotema

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](../../LICENSE)

[English](../../README.md) · [Español](es.md) · **Русский** · [Français](fr.md) · [简体中文](zh-CN.md) · [日本語](ja.md) · [한국어](ko.md) · [Deutsch](de.md) · [Português do Brasil](pt-BR.md)

Plotema — настольный редактор с открытым исходным кодом для сценариев, романов и историй с разветвлённым сюжетом. Напишите сцену, пройдите через развилки сюжета, которые к ней ведут, а затем прочитайте всю цепочку сцен как единый сценарий.

Работайте без интернета и учётной записи. Для совместной работы [разверните рабочее пространство на своём сервере](../../docs/hosting.md) и пригласите авторов и рецензентов.

**[Скачать](https://github.com/tomasmarekk/plotema/releases)** · [Руководство пользователя](../../docs/guide.md) · [Резервное копирование и восстановление](../../docs/guide.md#workspace-backups) · [Среда исполнения историй](../../crates/runtime/README.md)

![Сцена The Night Watch в редакторе сценария. Видны реплики героини Mara и сюжетные линии, которые сходятся в этой сцене](../screenshots/writing.png)

## Попробуйте два варианта одной сцены

При первом запуске Plotema открывает *The Last Signal*. Mara одна на маяке. Вдруг по рации раздаётся знакомый голос. Брат просит её погасить огонь маяка.

1. В сцене **The Night Watch** выберите **Play → Check the logbook → Continue**. В сцене **Footsteps Below** героине доступен вариант **Show Ida the page**.
2. Вернитесь к началу и выберите **Answer the call → Continue**. На той же лестничной площадке теперь доступен вариант **Ask Eli about the light**.
3. Откройте **Inspect path**. В первом случае у героини появляется страница из журнала. Во втором история учитывает разговор по рации и начисляет два очка **Trust**. Выберите **Edit path in script**, чтобы прочитать диалог в контексте и переписать его.

Оба пути ведут к одной и той же сцене *Footsteps Below*. Достаточно один раз изменить описание скрежета ключа в замке, и новая строка появится на обоих путях.

![На карте истории две ветви из The Night Watch сходятся в сцене Footsteps Below](../screenshots/story-map.png)

Чтобы начать собственную историю, выберите **File → New project**. Команда **File → Projects → Sample project** создаст новую копию примера.

## От черновика до записи

| Задача | Как это сделать |
| --- | --- |
| Раньше раскрыть тайну | Переставьте [карточки сцен](../../docs/guide.md#planning-on-scene-cards) и проверьте, [что знает каждый персонаж](../../docs/guide.md#checking-what-a-character-knows) к моменту появления в сцене. |
| Прочитать главу целиком | [Пишите без разрывов между сценами](../../docs/guide.md#writing-across-scenes). Деление на сцены сохранится для навигации и экспорта. |
| Проверить новую редакцию | [Сохраните путь как тест истории](../../docs/guide.md#testing-a-story-after-a-rewrite). Запустите его ещё раз, чтобы найти первый изменившийся выбор. |
| Отправить сценарий коллеге | [Подготовьте сценарий](../../docs/guide.md#preparing-a-screenplay) в формате PDF или Fountain. Обмен файлами FDX пока экспериментальный. Проверьте результат в редакторе получателя. |
| Обновить перевод | Обменивайтесь [файлами XLIFF](../../docs/guide.md#translating-a-project). Если исходная реплика изменится, утверждённые переводы вернутся на проверку. |
| Записать второй дубль | [Подготовьте отрывки сценария](../../docs/guide.md#preparing-actor-sides) для одного исполнителя. Если переписать уже записанную реплику, редактор отметит её [для перезаписи](../../docs/guide.md#preparing-a-recording-session). |

![Таблица диалогов с репликами персонажа Eli, статусом записи и режиссёрским указанием к выбранной реплике](../screenshots/dialogue.png)

## Дайте читателю пройти историю

Выберите **File → Delivery → Build**, укажите начальную сцену и язык, затем нажмите **Download HTML**. Отправьте файл читателю. Его можно открыть в современном браузере без интернета и без установки Plotema.

Для прозы включите **Include action and directions**. Перед отправкой проверьте, не осталось ли в этих абзацах личных заметок. [Как провести тестовое прохождение без интернета](../../docs/guide.md#sending-an-offline-playtest)

Вид **Locations** дополняет карту истории. Если Mara сейчас уйдёт с маяка, где она может оказаться к моменту следующего вызова по рации?

![На карте побережья North Point отмечены сцены и маршруты между локациями](../screenshots/locations.png)

Если вы разрабатываете игру, начните с [формата данных и проигрывателя историй](../../crates/runtime/README.md). В руководствах для [Godot](../../integrations/godot/README.md), [Unity](../../integrations/unity/README.md) и [Unreal Engine](../../integrations/unreal/README.md) описаны интеграция, примеры и текущие ограничения.

## Как получить Plotema

**0.1.0 RC1 — предварительная версия.** Прежде чем открывать существующий проект, [создайте резервную копию рабочего пространства](../../docs/guide.md#workspace-backups). На [странице выпусков](https://github.com/tomasmarekk/plotema/releases) выберите пакет для своего компьютера.

| Система | Пакет приложения |
| --- | --- |
| Windows x64 | Установщик `-setup.exe` или отдельный файл `.exe` |
| macOS | `.dmg` для Apple silicon (`arm64`) или Intel (`x64`) |
| Linux x64 | `.deb` или `.AppImage` |

Сборки для Windows не подписаны. Сборки для macOS имеют подпись ad hoc и не прошли нотариальную проверку Apple. Операционная система может заблокировать запуск. Проверьте скачанный файл по контрольной сумме из `SHA256SUMS`.

### Запуск из исходного кода

Установите стабильную версию Rust, Node.js 24 LTS (24.7 или новее), npm, tar и [необходимые компоненты Tauri 2](https://v2.tauri.app/start/prerequisites/) для своей платформы. Перейдите в корневой каталог репозитория и выполните команды по порядку.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

В разделе [о разработке настольного приложения](../../docs/guide.md#desktop-development) описаны варианты сборки, а в разделе [об архитектуре и проверках](../../docs/guide.md#architecture-and-checks) — тесты.

## Помогите улучшить Plotema

Если что-то не работает, [сообщите о проблеме](https://github.com/tomasmarekk/plotema/issues). Укажите операционную систему, версию Plotema, последовательность действий и ожидаемый результат. Короткий пример на основе *The Last Signal* поможет другим воспроизвести проблему, а рукопись останется у вас.

Plotema распространяется на условиях лицензии [GNU Affero General Public License v3.0](../../LICENSE).
