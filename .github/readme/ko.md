# Plotema

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](../../LICENSE)

[English](../../README.md) · [Español](es.md) · [Русский](ru.md) · [Français](fr.md) · [简体中文](zh-CN.md) · [日本語](ja.md) · **한국어** · [Deutsch](de.md) · [Português do Brasil](pt-BR.md)

Plotema는 시나리오와 소설, 선택에 따라 전개가 달라지는 이야기를 쓰는 오픈 소스 데스크톱 편집기입니다. 장면을 쓴 뒤 어떤 선택을 거쳐 그 장면에 이르는지 직접 플레이해 보세요. 지나온 경로 전체를 한 편의 대본처럼 이어서 읽을 수 있습니다.

계정 없이 오프라인으로 작업할 수 있습니다. 프로젝트를 함께 진행하려면 [직접 운영하는 서버에 작업 공간을 만들고](../../docs/hosting.md) 작가와 검토자를 초대하세요.

**[다운로드](https://github.com/tomasmarekk/plotema/releases)** · [사용자 가이드](../../docs/guide.md) · [백업 및 복원](../../docs/guide.md#workspace-backups) · [스토리 런타임](../../crates/runtime/README.md)

![시나리오 편집기에서 연 The Night Watch 장면. Mara의 대사와 이 장면에서 만나는 스토리라인이 보인다.](../screenshots/writing.png)

## 같은 장면이 선택에 따라 어떻게 달라지는지 살펴보기

Plotema를 처음 실행하면 예제 작품 *The Last Signal*이 열립니다. 등대를 홀로 지키던 Mara에게 무전기 너머로 낯익은 목소리가 들립니다. 등대 불을 꺼 달라는 오빠의 목소리입니다.

1. **The Night Watch**에서 **Play → Check the logbook → Continue** 순서로 선택하세요. **Footsteps Below**에 이르면 Mara가 Ida에게 일지 한 쪽을 보여 줄 수 있습니다(**Show Ida the page**).
2. 처음으로 돌아가 **Answer the call → Continue**를 선택하세요. 같은 계단참에서 이번에는 Mara가 Eli에게 등대 불에 관해 물어볼 수 있습니다(**Ask Eli about the light**).
3. **Inspect path**를 열어 보세요. 첫 번째 경로에서 Mara는 당직 일지 한 쪽을 얻습니다. 두 번째 경로에서는 무전을 받고 **Trust** 점수가 2점 올라갑니다. **Edit path in script**를 선택하면 앞뒤 맥락을 살피면서 대화를 읽고 고쳐 쓸 수 있습니다.

두 경로는 하나의 *Footsteps Below* 장면으로 이어집니다. 열쇠가 자물쇠 안에서 긁히는 소리를 묘사한 문장을 한 번만 고쳐도 두 경로에 모두 반영됩니다.

![The Night Watch에서 갈라진 두 경로가 Footsteps Below에서 다시 만나는 스토리 맵](../screenshots/story-map.png)

자신만의 이야기를 쓰려면 **File → New project**를 여세요. **File → Projects → Sample project**를 선택하면 예제 프로젝트의 새 복사본이 생깁니다.

## 초안부터 녹음까지

| 하고 싶은 일 | 이렇게 해 보세요 |
| --- | --- |
| 비밀이 드러나는 시점 앞당기기 | [장면 카드](../../docs/guide.md#planning-on-scene-cards)의 순서를 바꾼 뒤, [각 인물이 장면에 등장할 때 무엇을 알고 있는지](../../docs/guide.md#checking-what-a-character-knows) 확인하세요. |
| 한 장을 끊김 없이 읽기 | [여러 장면에 걸쳐 이어서 쓰세요](../../docs/guide.md#writing-across-scenes). 장면 구조는 그대로 남아 장면 간 이동과 내보내기에 활용할 수 있습니다. |
| 고쳐 쓴 내용 확인하기 | [경로를 스토리 테스트로 저장](../../docs/guide.md#testing-a-story-after-a-rewrite)하고 다시 플레이해 처음으로 달라진 선택지를 찾아보세요. |
| 공동 작업자에게 대본 보내기 | [시나리오를 정리해](../../docs/guide.md#preparing-a-screenplay) PDF나 Fountain 형식으로 내보내세요. FDX 가져오기와 내보내기는 실험 단계입니다. 상대방이 사용하는 편집기에서 결과를 확인하세요. |
| 번역 업데이트하기 | [XLIFF 파일](../../docs/guide.md#translating-a-project)로 번역을 주고받으세요. 원문 대사가 바뀌면 승인된 번역도 다시 검토 대상이 됩니다. |
| 한 테이크 더 녹음하기 | 배우 한 명을 위한 [발췌 대본을 준비하세요](../../docs/guide.md#preparing-actor-sides). 이미 녹음한 대사를 고치면 [재녹음](../../docs/guide.md#preparing-a-recording-session)이 필요한 대사로 표시됩니다. |

![Eli의 대사와 녹음 상태를 보여 주는 대사 표. 오른쪽에는 선택한 대사의 연기 지시가 표시된다.](../screenshots/dialogue.png)

## 독자가 직접 플레이할 수 있게 이야기 공유하기

**File → Delivery → Build**를 열고 시작 장면과 언어를 지정한 다음 **Download HTML**을 선택하세요. 내려받은 파일을 독자에게 보내면 Plotema를 설치하지 않아도 최신 웹 브라우저에서 오프라인으로 열 수 있습니다.

서술문을 포함하려면 **Include action and directions**에 체크하세요. 공유하기 전에 해당 문단에 개인 메모가 남아 있지 않은지 확인하세요. [오프라인 플레이 테스트 진행 방법](../../docs/guide.md#sending-an-offline-playtest)

**Locations** 보기에서는 스토리 맵과는 다른 관점에서 이야기를 살펴볼 수 있습니다. Mara가 지금 등대를 떠난다면 다음 무전이 올 때쯤 어디에 있을까요?

![North Point 연안 해도에 각 장면의 위치와 장소를 잇는 경로가 표시된 화면](../screenshots/locations.png)

게임을 개발한다면 [런타임 형식과 플레이어](../../crates/runtime/README.md)부터 살펴보세요. [Godot](../../integrations/godot/README.md), [Unity](../../integrations/unity/README.md), [Unreal Engine](../../integrations/unreal/README.md) 가이드에서 연동 방법과 예제, 현재 제약 사항을 확인할 수 있습니다.

## Plotema 다운로드

**0.1.0 RC1은 정식 출시 전 버전입니다.** 기존 프로젝트를 열기 전에 [작업 공간을 백업하세요](../../docs/guide.md#workspace-backups). [릴리스 페이지](https://github.com/tomasmarekk/plotema/releases)에서 사용 중인 컴퓨터에 맞는 패키지를 찾으세요.

| 시스템 | 데스크톱 패키지 |
| --- | --- |
| Windows x64 | `-setup.exe` 설치 파일 또는 단독 실행이 가능한 `.exe` 파일 |
| macOS | Apple Silicon(`arm64`)용 또는 Intel(`x64`)용 `.dmg` 파일 |
| Linux x64 | `.deb` 또는 `.AppImage` |

Windows 빌드는 서명되지 않았습니다. macOS 빌드는 임시 서명(ad hoc)을 사용하며 Apple의 공증을 받지 않았습니다. 운영 체제에서 실행을 차단할 수 있습니다. `SHA256SUMS`로 내려받은 파일의 무결성을 확인하세요.

### 소스 코드로 실행하기

Rust 안정 버전, Node.js 24 LTS(24.7 이상), npm, tar와 [사용 중인 플랫폼에서 Tauri 2에 필요한 도구](https://v2.tauri.app/start/prerequisites/)를 설치하세요. 저장소 최상위 디렉터리에서 다음 명령을 실행하세요.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

빌드 옵션은 [데스크톱 개발](../../docs/guide.md#desktop-development)을, 테스트 방법은 [아키텍처와 검사](../../docs/guide.md#architecture-and-checks)를 참고하세요.

## Plotema 개선에 참여하기

문제가 발생하면 운영 체제, Plotema 버전, 재현 절차, 예상한 결과를 적어 [이슈를 등록해 주세요](https://github.com/tomasmarekk/plotema/issues). *The Last Signal*을 이용한 짧은 예제를 첨부하면 원고를 공개하지 않고도 다른 사람이 문제를 재현할 수 있습니다.

Plotema는 [GNU Affero General Public License v3.0](../../LICENSE)에 따라 배포됩니다.
