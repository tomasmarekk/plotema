![Plotema 시나리오 편집기에서 연 The Night Watch 장면과 왼쪽의 장면 목록, 오른쪽의 두 줄거리](../screenshots/writing.png)

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](../../LICENSE)

**영화, TV 드라마, 게임 시나리오를 위한 오픈 소스 집필 도구입니다.**

영화 시나리오 초안을 쓰고, 한 시즌의 줄거리를 짜고, 플레이어의 선택에 따라 달라지는 대사를 써 보세요. 대본과 스토리 맵, 대사 표는 같은 장면을 공유합니다. 대사 한 줄을 고치면 어떤 번역을 다시 검토하고 어떤 대사를 다시 녹음해야 하는지 알 수 있습니다.

Windows, macOS, Linux에서 계정 없이 오프라인으로 작업할 수 있습니다. 작가 팀을 위해 [공유 작업 공간을 직접 운영](../../docs/hosting.md)할 수도 있습니다.

**[Plotema 다운로드](#plotema-다운로드)** · [예제 살펴보기](#the-last-signal-플레이하기) · [사용자 가이드](../../docs/guide.md)

**0.1.0 RC1**은 정식 출시 전 버전입니다. 기존 데이터를 사용할 때는 앱을 실행하기 전에 [작업 공간을 백업하세요](../../docs/guide.md#workspace-backups).

언어 선택 · [English](../../README.md) · [Español](es.md) · [Русский](ru.md) · [Français](fr.md) · [简体中文](zh-CN.md) · [日本語](ja.md) · **한국어** · [Deutsch](de.md) · [Português do Brasil](pt-BR.md)

## 영화와 TV 드라마 대본 쓰기

**File → New project**에서 **Feature film**을 선택하면 3막 구성으로 시작할 수 있습니다. 회차별로 이야기를 구상하려면 **Series**를 선택하세요. 이미 첫 대사가 떠올랐다면 빈 장면부터 써 내려가세요.

- **다른 도입부 시도하기.** [장면 카드](../../docs/guide.md#trying-and-saving-a-different-order)의 순서를 바꾼 뒤, 새 구성을 적용하기 전에 기존 원고와 비교해 보세요.
- **꼭 맞는 대사 찾기.** 앞뒤 맥락 속에서 [다른 대사 후보](../../docs/guide.md#trying-alternate-lines)를 미리 읽어 보거나 [두 사람이 동시에 하는 대사](../../docs/guide.md#writing-two-voices-at-once)를 써 보세요. [대본 리딩](../../docs/guide.md#rehearsing-a-script-or-a-played-path)에서 자기 대사를 가리고 배역을 연습할 수도 있습니다.
- **촬영 준비하기.** 대사에 맞춰 [스토리보드 각 컷](../../docs/guide.md#cutting-a-storyboard)의 길이를 조절하고, [장면별 등장인물을 확인](../../docs/guide.md#tracking-a-cast-across-scenes)하고, [소품과 의상 목록을 작성](../../docs/guide.md#breaking-down-a-script-for-production)하세요.
- **수정한 페이지 배포하기.** 대본을 고친 뒤에도 쪽 번호를 유지하고 [바뀐 페이지만 내보내](../../docs/guide.md#issuing-pages-to-cast-and-crew) 배우와 제작진에게 전달하세요.

**예제에서 직접 해 보세요.** *The Last Signal*에서 **The Night Watch**를 선택하고 [Storyboard](../../docs/guide.md#cutting-a-storyboard)를 여세요. `00:07.400` 지점에서 Eli의 대사가 끝나기 전에 화면이 Mara의 반응을 보여 주는 컷으로 전환됩니다. 전환 시점을 앞당기면 장면의 느낌이 어떻게 달라지는지 살펴보세요.

소설을 쓰시나요? 장별 개요를 보면서 [장면이 바뀌어도 끊김 없이 글을 쓸 수 있습니다](../../docs/guide.md#writing-across-scenes). 희곡과 오디오 드라마용 [프로젝트 템플릿](../../docs/guide.md#starting-from-a-template)도 있습니다.

## 게임과 인터랙티브 픽션 쓰기

스토리 맵에서 장면을 연결하세요. 앞서 내린 선택에 따라 대답이 달라지도록 설정하고 직접 플레이해 결과를 확인한 뒤, [그 경로 전체를 한 편의 대본처럼 편집](../../docs/guide.md#writing-along-a-playable-path)할 수 있습니다.

![The Night Watch에서 A Familiar Voice와 The Logbook으로 갈라진 두 경로가 Footsteps Below에서 다시 만나는 스토리 맵.](../screenshots/story-map.png)

### The Last Signal 플레이하기

무전기 너머로 Mara에게 낯익은 목소리가 들립니다. 실종된 오빠의 목소리 같습니다. 무전에 응답하시겠어요, 아니면 등대의 당직 일지를 확인하시겠어요? 어느 쪽을 선택하든 같은 계단실에 도착하지만, 선택할 수 있는 대답이 달라집니다.

<details>
<summary>두 경로를 모두 플레이하고 공통 장면 고쳐 쓰기</summary>

데스크톱 앱에서 새 작업 공간을 열면 *The Last Signal*이 열립니다. 새 복사본이 필요하면 **File → Projects → Sample project**를 선택하세요.

1. **The Night Watch**에서 **Play → Check the logbook → Continue** 순서로 선택하세요. **Footsteps Below**에 이르면 **Inspect path**를 여세요. **Evidence** 값이 **Logbook**이므로 Mara가 Ida에게 일지 한 쪽을 보여 줄 수 있습니다(**Show Ida the page**).
2. **Restart → Answer the call → Continue**를 선택하세요. 같은 장면에 돌아오면 이번에는 **Evidence** 값이 **Radio call**이고 **Trust** 값은 **2**입니다. Mara는 Eli에게 등대 불에 관해 물어볼 수 있습니다(**Ask Eli about the light**).
3. **Edit path in script**를 선택하세요. “A key scrapes in the lock”을 고쳐 쓰고 두 경로를 다시 플레이해 보세요. 한 번만 고쳐도 두 경로에 모두 반영됩니다.

</details>

[경로를 스토리 테스트로 저장](../../docs/guide.md#testing-a-story-after-a-rewrite)해 두면 대본을 고친 뒤 사용 가능한 선택지나 이야기의 상태, 결말에 어떤 변화가 생겼는지 확인할 수 있습니다.

## 이야기의 앞뒤 맞추기

Mara가 외투에서 동전 두 개를 발견합니다. 플레이어는 이 동전의 의미를 알려 주는 대화를 들었을까요? [경로를 비교](../../docs/guide.md#checking-setups-and-payoffs)해 어느 경로에서 복선을 놓치게 되는지 찾아보세요.

특정 대사가 나오는 시점에 [등장인물이 무엇을 알고 있는지](../../docs/guide.md#checking-what-a-character-knows), [특정 물건을 누가 갖고 있는지](../../docs/guide.md#tracking-an-object-through-a-story) 추적할 수 있습니다. [등장인물 프로필](../../docs/guide.md#reusing-a-cast-in-another-project)과 [세계관 설정 및 장소 정보](../../docs/guide.md#reusing-a-world-across-episodes)는 여러 회차에 걸쳐 재사용할 수 있습니다.

## 대본에서 녹음실까지

*The Night Watch*에서 Eli의 첫 대사에는 **Final**과 **Recorded**가 표시되어 있습니다.

![대사 표에서 Eli의 첫 무전이 Final과 Recorded로 표시되어 있다.](../screenshots/dialogue.png)

“Can you see us?”를 “Can you still see us?”로 바꾸고 **Dialogue**를 여세요. 대사 상태가 **In review**와 **Pickup**으로 바뀝니다. 제작진은 어떤 테이크를 교체해야 하는지 알 수 있습니다.

- **배우에게는** 선택한 장면과 대사를 시작할 신호가 되는 상대역의 대사, 배우에게 전할 메모를 담은 [발췌 대본을 준비해 주세요](../../docs/guide.md#preparing-actor-sides).
- **연출자는** [녹음 일정을 짜고](../../docs/guide.md#preparing-a-recording-session) 여러 테이크를 비교하며 다시 녹음해야 할 대사를 관리할 수 있습니다.
- **번역가는** [XLIFF 파일을 주고받고](../../docs/guide.md#exchange-translations-with-a-localization-team) 원문 대사가 바뀌면 승인된 번역을 다시 검토할 수 있습니다.

## 팀과 함께 쓰기

브라우저에서 [장면별 담당자를 지정](../../docs/guide.md#assigning-scenes-to-writers)하고 특정 대사에 수정안을 제안한 뒤 [변경 사항을 함께 검토](../../docs/guide.md#reviewing-a-script)하세요. 원고 전체를 되돌리지 않고도 버전을 비교해 [이전 대사만 복원](../../docs/guide.md#tracking-versions-and-recovering-a-line)할 수 있습니다.

## 대본이나 플레이할 수 있는 이야기 공유하기

**시나리오.** **File → Page preview → Save PDF**를 선택해 [열람용 대본](../../docs/guide.md#preparing-a-screenplay)을 만드세요. Fountain과 Final Draft FDX 형식으로 [가져오기](../../docs/guide.md#reviewing-a-screenplay-before-import)와 [내보내기](../../docs/guide.md#sending-an-editable-screenplay)가 가능합니다. FDX 파일 교환은 실험 단계입니다. 상대방이 사용하는 편집기에서 결과를 확인하세요.

**오프라인 플레이 테스트.** 독자는 최신 웹 브라우저에서 HTML 파일 하나를 열어 플레이하고 [자신이 거친 경로에 의견을 덧붙여 회신](../../docs/guide.md#reviewing-feedback-from-several-branches)할 수 있습니다. 설치나 계정이 필요하지 않습니다.

<details>
<summary>The Last Signal의 오프라인 플레이 테스트용 파일 만들기</summary>

1. **File → Delivery → Build**를 열고 시작 장면과 범위를 선택하세요. 예제에서는 독자가 일지의 내용과 계단실에서의 행동 묘사를 볼 수 있도록 **Include action and directions**를 켜세요.
2. 번역이 있으면 추가한 뒤 **Download HTML**을 선택하세요. 오프라인으로 파일을 열고 두 경로를 모두 플레이해 보세요.

</details>

[공유하기 전에 파일을 확인하세요](../../docs/guide.md#sending-an-offline-playtest). 독자는 잠긴 선택지를 비롯해 파일에 포함된 모든 분기와 원문, 선택한 번역을 살펴볼 수 있습니다. 오디오 파일은 별도로 유지됩니다.

**게임.** [Twine에서 정적 링크를 가져오거나](../../docs/guide.md#bringing-a-branching-story-from-twine) 직접 분기를 만드세요. Plotema는 Twine 스크립트나 매크로를 실행하지 않습니다. [스토리 런타임](../../crates/runtime/README.md) 문서와 [Unreal Engine](../../integrations/unreal/README.md), [Unity](../../integrations/unity/README.md), [Godot에서 이벤트에 따라 달라지는 대사](../../integrations/godot/README.md) 가이드를 참고하세요.

## Plotema 다운로드

[GitHub Releases](https://github.com/tomasmarekk/plotema/releases)에서 **0.1.0 RC1**을 찾아보세요. 아직 패키지가 올라오지 않았다면 [소스 코드로 실행](#소스-코드로-실행하기)할 수 있습니다. 앱의 **Settings**에서 RC1 표시를 확인할 수 있습니다.

| 시스템 | 데스크톱 패키지 |
| --- | --- |
| Windows x64 | `-windows-x64-setup.exe` 설치 파일 또는 `-windows-x64.exe` 독립 실행형 앱 |
| macOS | Apple Silicon(`arm64`)용 또는 Intel(`x64`)용 `.dmg` 파일 |
| Linux x64 | `.deb` 또는 `.AppImage` |

Windows 빌드는 서명되지 않았습니다. 독립 실행형 앱은 WebView2가 필요하며 기본적으로 평소 사용하던 작업 공간을 엽니다. macOS 빌드는 임시 서명(ad hoc)을 사용하며 Apple의 공증을 받지 않았습니다. 운영 체제에서 이러한 빌드의 실행을 차단할 수 있습니다. 내려받은 파일의 SHA-256 해시값을 `SHA256SUMS`의 해당 항목과 비교하세요.

### 소스 코드로 실행하기

<details>
<summary>데스크톱 편집기 빌드 및 실행하기</summary>

rustup으로 Rust 안정 버전을 설치하고 Node.js 24 LTS(24.7 이상), npm, tar와 [Tauri 2 필수 구성 요소](https://v2.tauri.app/start/prerequisites/)를 설치하세요. 저장소 최상위 디렉터리에서 다음 명령을 실행하세요.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

빌드 옵션은 [데스크톱 개발](../../docs/guide.md#desktop-development)을, 테스트 방법은 [아키텍처와 검사](../../docs/guide.md#architecture-and-checks)를 참고하세요.

</details>

### SDK와 MCP로 Plotema 제어하기

[Node.js SDK와 MCP 서버](../../sdk/README.md)로 시나리오를 편집하고 분기 경로를 테스트하며 데스크톱 편집기를 제어할 수 있습니다. 의존성을 설치한 후 `npm run sdk:build`를 실행하세요. MCP 클라이언트에서는 `plotema_projects`와 `plotema_scenes`로 시작하세요. 변경을 허용하려면 `--write`를 추가하세요.

### Plotema 개선에 참여하기

[문제를 신고](https://github.com/tomasmarekk/plotema/issues)할 때 운영 체제, Plotema 버전, 재현 절차, 예상한 결과와 실제로 일어난 일을 알려 주세요. *The Last Signal*을 예로 들면 원고를 공개하지 않고도 문제를 설명할 수 있습니다.

Plotema에는 [GNU Affero General Public License 버전 3만](../../LICENSE) 적용됩니다(`AGPL-3.0-only`).
