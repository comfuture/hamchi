# 햄치

Flutter로 만든 개인 에이전트입니다. 한 대화창에서 질문에 바로 답하거나 웹에서 출처를 찾고, 직접 조작이 필요한 작업은 Cloudflare Browser Run에서 실행합니다.

| 채팅 | 클라우드 브라우저 | 음성 통화 미리보기 |
| :---: | :---: | :---: |
| <img src="docs/screenshots/chat.png" alt="iOS 햄치 채팅" width="260"> | <img src="docs/screenshots/browser.png" alt="사이트 썸네일과 작업 상태가 있는 한 줄짜리 브라우저 표시" width="260"> | <img src="docs/screenshots/call.png" alt="예시 통화 시간과 스피커 선택 상태" width="260"> |

| 에이전트 설정 | 작업 기록 | 인스턴트 셸 |
| :---: | :---: | :---: |
| <img src="docs/screenshots/settings.png" alt="예시 지침과 메모리가 있는 설정" width="260"> | <img src="docs/screenshots/task.png" alt="페이지를 읽고 셸로 검산하는 작업의 실제 기록" width="260"> | <img src="docs/screenshots/shell-keyboard.png" alt="iOS 키보드 위의 셸 단축키" width="260"> |

## 시작하기

Google Play에서 받은 Android 앱은 첫 실행 때 기기를 자동 등록합니다. iOS, 디버그 앱과 직접 설치한 APK는 아래의 수동 등록 절차를 따릅니다. 별도 환경을 구성할 때는 아래의 Worker 설정 후 본인 호스트를 지정하세요. 호스트명에 프로토콜이나 경로를 넣지 않습니다.

```sh
cd mobile
flutter pub get
flutter devices
flutter run --dart-define=WORKER=your-worker.example.com
```

- 대화창의 추천 작업은 바로 실행합니다. 둘러보기에서 고른 질문은 전송 전에 수정할 수 있습니다.
- 근거가 필요한 질문은 웹 검색을 사용합니다. 답변 아래 출처를 탭하면 클라우드 브라우저에서 열립니다. 특정 링크를 열거나 사이트 내부 검색을 요청하면 채팅에 원형 썸네일과 작업 상태가 한 줄로 표시됩니다. 이 행을 탭하면 실행 중인 Chromium을 열 수 있습니다.
- 브라우저는 화면 탭으로 클릭하고 길게 눌러 포인터를 옮깁니다. 세로로 쓸면 스크롤됩니다. 선택한 입력란에 아래 입력창의 텍스트를 보낸 다음 필요하면 Enter를 누릅니다. 채팅, 통화, 도구 메뉴가 같은 탭을 사용합니다. 네이버를 연 뒤 “여기서 뉴스를 검색해 주세요”라고 요청하면 열린 탭에서 이어갑니다.
- 상단의 + 버튼으로 새 탭을 열고 탭의 × 버튼으로 닫습니다. 탭마다 별도 Chromium 세션을 사용해 쿠키를 공유하지 않습니다. 같은 사이트가 이미 열려 있으면 해당 탭을 우선 사용합니다. 보호된 탭에서 다른 사이트로 이동하는 요청은 별도 탭에서 엽니다. 사용자 조작과 에이전트 명령 없이 15분이 지나면 종료됩니다. 네트워크 연결이 끊기거나 앱을 종료하면 더 일찍 닫힐 수 있습니다.
- 전화 버튼을 누르면 연결음이 울립니다. WebRTC 세션이 열리면 짧은 알림음 뒤에 햄치가 먼저 용건을 묻습니다. 사용자가 먼저 말하면 인사를 생략합니다. 원형 버튼으로 음소거, 스피커, 연결된 통화용 Bluetooth 장치를 선택합니다. 빨간 버튼으로 종료합니다. 통화는 5분까지 이어집니다. 채팅의 통화 기록을 누르거나 설정 → 통화기록에서 과거 통화를 선택하면 화자별 전사를 볼 수 있습니다. 오디오는 앱에 녹음하지 않습니다. 전사는 기기의 보안 저장소에, 통화 목록은 앱 환경설정에 따로 보관합니다.
- GPT-Live가 대화를 들으면서 동시에 말합니다. 의미 있는 요청에만 반응하도록 지시하며, 통화 기록에서 짧은 추임새만 있는 발화는 제외합니다. 실제 끼어들기 시점은 모델의 판단에 따라 달라집니다.
- “브라우저에서 네이버를 열어 주세요”, “셸을 열어 주세요”, “여행 예산을 계산하고 검산해 주세요”처럼 음성으로 요청할 수 있습니다. 통화 상단에서 같은 브라우저, 셸, 작업을 열고 돌아올 수 있습니다. 통화를 종료해도 브라우저 탭, 셸, 독립 작업이 앱에 남습니다. 음성으로 맡긴 명령 실행은 독립 작업의 격리된 셸에서 처리합니다.
- 설정 → 통화 음성에서 다음 통화의 목소리를 고릅니다. 기본 ‘햇살 스타일’은 [GPT-Live의 한국어 여성 음성 Noeul](https://developers.openai.com/api/docs/guides/live-conversations#voice-options)에 밝은 말투를 지정한 프리셋입니다. 지원이 끝난 음성을 선택했던 경우에도 이 프리셋으로 시작합니다. 시뮬레이터에서 소리가 안 들리면 I/O → Audio Output을 확인하세요.
- iOS 26 이상에서는 UIKit Liquid Glass를, 이전 iOS에서는 블러 효과를 사용합니다. Android에서는 Material 위젯을 사용합니다.

## 메모리와 지침

설정에서 에이전트 지침과 메모리 요약을 편집합니다. 지침은 다음 메시지와 새 통화에 적용합니다. 요약을 수정하면 이전 주제 기록은 열람용으로 남겨 두고 새 요약을 우선합니다. 대화 내용은 화면에 그대로 남습니다.

대화가 이어지는 동안에는 모델이 보고한 현재 요청과 응답의 토큰 합계가 **258,000토큰**에 도달하면 압축합니다. 요청별 사용량은 누적하지 않습니다. 마지막 답변 후 5분간 대화가 없으면 토큰 수가 적어도 압축합니다. 앱이 중단되면 다음 실행 또는 다음 입력 전에 다시 확인합니다. 화면에 표시하는 최근 80개 항목과 모델에 전달하는 원문을 따로 보관합니다. 요약 저장에 성공해야 해당 원문을 모델 입력에서 빼고 관련 메모리를 다시 넣습니다.

설치별 앱 환경설정 키는 `agent_memory.v1.<설치 식별자>`입니다. 요약, 주제별 결정과 남은 질문, 진행 위치를 저장합니다. 최근 7일과 현재 질의에 맞는 주제를 우선해 최대 3개를 골라 요약과 함께 다음 대화에 제공합니다. 채팅에서 완료된 작업은 사용자가 요청한 주제와 조건만 요약합니다. 통화, 작업 로그, 브라우저 및 검색 결과 원문은 요약 대상에서 제외합니다. [Gyeol의 에피소드·주제·최근 기록 설계](https://github.com/inureyes/gyeol/blob/4122ab54d1ccb4fb544c156866b50f3aa9270e0c/MEMORY_SYSTEM.md)를 모바일 채팅에 맞게 구현했습니다. 별도 훅은 없습니다. [참고 프로젝트 라이선스](docs/licenses/memory-architecture.txt)

## 인스턴트 셸과 백그라운드 작업

수동 셸과 자동 작업에서 Python 3.14.11, uv 0.11.19, curl 8.23.0을 바로 사용할 수 있습니다. 게스트는 72MiB 메모리와 압축 스왑을 사용합니다. 간단한 계산은 Python으로 직접 실행합니다.

```sh
python3 -c 'from statistics import median; print(median([11, 7, 8, 13, 4]))'
uv run --no-project --with python-dateutil python -c 'from dateutil.parser import isoparse; print(isoparse("2026-12-16").date())'
```

uv는 요청 시 PyPI에서 호환되는 wheel을 다운로드합니다. 소스 빌드와 별도 Python 다운로드는 기본적으로 꺼져 있습니다. 자동 명령 실행은 45초로 제한됩니다. 큰 패키지보다 표준 라이브러리와 작은 패키지가 적합합니다.

공개 IPv4 주소의 TCP 80·443 포트로 접속할 수 있습니다. 게스트당 동시 연결은 최대 4개입니다. 사설망과 예약 주소는 차단합니다. [Cloudflare의 TCP 소켓 제한](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/#considerations)으로 일부 사이트에는 직접 연결할 수 없습니다. 셸에 입력한 명령과 설치한 패키지는 외부로 데이터를 보낼 수 있으므로 비밀값을 입력하지 마세요.

- 도구 → 인스턴트 셸에서 Alpine Linux 터미널을 엽니다. 설치마다 두 탭이 임시 파일을 공유합니다. 채팅으로 돌아와도 연결이 유지됩니다. 5분 동안 입력이 없거나 20분이 지나면 연결이 종료됩니다. 마지막 셸이 닫히면 임시 파일도 사라집니다. 키보드 버튼으로 한 줄 명령을 입력할 수도 있습니다.
- 햄치가 작업에 필요한 단계를 판단합니다. 여러 자료의 대조, 조회 뒤 계산, 반복 검증은 [Cloudflare Workflows](https://developers.cloudflare.com/workflows/)에서 진행합니다. 채팅에서 작업 행을 누르거나 도구 → 작업 기록을 열면 단계별 목적과 진행 메시지, 도구 입력과 결과, 최종 답변이 보입니다. 실행 중에는 중단할 수 있습니다. 앱이 닫혀도 서버에서 계속 진행합니다.
- 작업은 공개 페이지 읽기, 웹 검색, 일회용 Alpine 셸을 사용합니다. 셸 명령 간 파일은 유지되지 않습니다. 수동 셸 사용 중에는 자동 셸이 최대 165초까지 기다립니다. 자동화는 브라우저 로그인과 사용자 셸의 파일에 접근하지 않습니다. 작업당 도구는 최대 24회, 검색은 그중 최대 8회입니다. 서로 독립적인 검색은 최대 4건씩 병렬 실행하며 각 검색을 한 번으로 계산합니다. 도구 결과는 건당 최대 4,000자입니다. 모델의 단계 설명은 사용자에게 보여 주기 위한 요약입니다.
- [computerplease](https://github.com/comfuture/computerplease/tree/10ae70012b22a7c70d766938927dec10548b3c9f)의 커널 운용과 타이머 처리를 참고했습니다. [라이선스](docs/licenses/computerplease.txt). 배포 빌드에서 고정된 unkernel 릴리스의 기본 Alpine 이미지를 내려받아 SHA-256을 확인합니다. 별도 SSH 서버는 필요 없습니다.

작업 중에도 같은 채팅에서 대화할 수 있습니다. 작업이 끝나면 카드 아래의 안내가 최종 답변으로 바뀝니다. 화면 너비와 글자 크기에 맞춰 2~4열 이내로 표를 요청합니다. 넓은 표와 코드 블록은 가로로 스크롤할 수 있습니다. 답변의 HTTPS 링크와 출처는 휴대폰의 기본 브라우저에서 열립니다. 외부 이미지는 자동으로 불러오지 않습니다. 앱을 다시 열면 아직 받지 못한 답변만 해당 설치의 작업 기록에서 가져옵니다.

### Android 작업 알림 구성

Android에서 첫 백그라운드 작업을 시작할 때 알림 권한을 요청합니다. 처음에 거부했더라도 **설정 → 알림 → 작업 알림**에서 다시 켤 수 있습니다. Android 알림 설정이 열리면 알림을 허용하고 햄치로 돌아오세요. 앱에서 스위치를 끄면 해당 설치의 수신 등록이 삭제되고 직접 다시 켤 때까지 유지됩니다. 앱은 실행하거나 화면으로 돌아올 때 권한과 Firebase 설치 ID를 확인합니다. Worker는 기기 서명을 검증하고 설치별 Vault에 설치 ID를 암호화해 저장합니다.

앱이 백그라운드에 있을 때 작업이 완료되거나 실패하면 ‘작업 결과’ 채널에서 높은 중요도로 배너와 소리를 요청합니다. 방해 금지, 무음 및 시스템 팝업 설정에 따라 표시와 소리가 제한됩니다. 기존 채널을 직접 조정했거나 Android 10 이하에서 업그레이드한 경우 기존 ‘작업 완료’ 채널을 유지합니다. 알림에는 작업 내용을 담지 않습니다. 알림을 누르면 원래 채팅에서 해당 작업 결과로 이동합니다. 대화에서 오래된 작업이 사라졌다면 작업 기록에서 확인할 수 있습니다.

- Firebase에서 Android 패키지 `kim.changkyun.hamchi`를 등록합니다. 개발 앱을 함께 설치하는 경우 `kim.changkyun.hamchi.debug`도 등록한 후 두 패키지가 포함된 `google-services.json`을 `mobile/android/app/`에 둡니다.
- [FCM HTTP v1](https://firebase.google.com/docs/cloud-messaging/send/v1-api)을 활성화하고 `cloudmessaging.messages.create` 권한이 있는 전용 서비스 계정의 JSON을 `worker`에서 `npx wrangler secret put FCM_SERVICE_ACCOUNT`의 표준 입력으로 등록합니다. 발송용 키는 앱과 저장소에 넣지 않습니다.
- 설정이 없으면 푸시 없이 실행됩니다. iOS의 원격 알림은 아직 연결하지 않았습니다.

## 커넥터와 Cloud Vault

| 테스트용 로그인 카드 | 클라우드 브라우저 탭 |
| --- | --- |
| <img src="docs/screenshots/vault-entry.png" width="260" alt="일반 채팅 전송이 잠긴 상태의 보안 입력 카드"> | <img src="docs/screenshots/browser-tabs.png" width="260" alt="네이버 검색 결과와 별도의 보호된 탭"> |

HTTPS 페이지에서 로그인, 비밀번호, API 키 또는 토큰 입력란을 감지하면 채팅에 보안 입력 카드가 나타납니다. 카드의 사이트 주소와 동작을 직접 확인한 뒤 저장하거나, 같은 출처에 저장한 항목을 선택하세요. 브라우저 안에서는 ‘금고로 안전하게 입력’을 누르면 됩니다. 입력을 취소하거나 탭을 바꾸면 카드에 작성하던 값은 사라집니다.

- 보안 입력 중에는 일반 채팅 전송을 잠급니다. 입력값은 해당 브라우저 연결을 통해 설치별 금고에 암호화해 보관하며 대화, 요약, 음성 모델, 작업 로그에 기록하지 않습니다. 사이트 로그인은 커넥터에도 표시합니다. 사이트에 입력하면 해당 사이트가 값을 처리할 수 있으므로 신뢰하는 주소인지 확인하세요.
- 승인 시점에 문서와 입력란, 제출 주소를 다시 확인합니다. 같은 출처의 POST 폼에 명확한 로그인 또는 인증 버튼이 하나인 경우에만 요청을 제출합니다. 그 밖의 지원하는 입력란은 값을 채우고 사용자가 직접 이어갑니다. 성공 여부와 추가 인증은 브라우저에서 확인하세요. GET 폼, 다른 출처로 제출하는 폼, iframe 내부, 일회용 인증 코드 및 새 비밀번호에는 자동 저장을 제안하지 않습니다.
- 보호된 탭은 채팅 및 통화의 화면 미리보기와 모델용 본문 읽기를 중단합니다. 로그인 후에도 탭에서 직접 탐색할 수 있습니다. 브라우저의 자물쇠 버튼으로 금고 항목을 관리하거나 로그인 세션을 별도로 저장할 수 있습니다.

API 커넥터에는 계정 조회용 GET 주소, MCP에는 HTTPS 서버 주소와 Bearer 토큰을 저장합니다. 목록에서 탭하면 해당 주소로 API 요청이나 MCP 초기화 요청을 보냅니다. 리디렉션을 따라가지 않습니다. 응답 확인만 지원하며 OAuth, MCP 도구 자동 실행과 개인 계정 작업은 지원하지 않습니다.

단순 방문, 일반 저장값, 쿠키만 담은 세션은 커넥터에 포함되지 않습니다. 로그인 세션 저장은 현재 호스트의 쿠키와 localStorage를 별도로 보관합니다. 상위 도메인 쿠키, 파티션 쿠키, IndexedDB, 복수 도메인 SSO와 기기 인증은 복원할 수 없습니다. 저장된 값은 입력한 페이지에서 읽을 수 있고 화면에 표시될 수 있습니다.

## Worker 운영과 기기 등록

Worker 한 개에 Workers AI, Browser Run, SQLite Durable Objects, Workflows, 정적 에셋을 바인딩합니다. Node.js 24 환경에서 검증했습니다. 최초 빌드에는 linux/arm64 컨테이너를 실행할 수 있는 Docker가 필요합니다. `worker/build-python.sh`가 별도 읽기 전용 디스크를 만들고 `prepare-shell.mjs`가 이미지와 각 조각의 SHA-256을 `python-image.json`과 비교합니다. 이미 검증된 에셋이 있으면 Docker 빌드를 생략합니다. 설치별 셸 Durable Object는 도구 디스크만 SQLite에 캐시하고 마지막 시작 후 7일이 지나면 캐시 테이블을 삭제합니다. AI Gateway `default`의 Provider Keys에 OpenAI 키를 `default` 별칭으로 등록하세요. 모든 OpenAI 호출은 이 키를 지정하고 `cf-aig-no-wholesale: true`로 Unified Billing 전환을 차단합니다. 채팅, 검색 요약, 메모리, 장기 작업 및 통화 중 도구 판단은 `gpt-6.1-terra`, 음성은 `gpt-live-1.1`을 사용합니다. 신규 환경에서는 `worker/wrangler.jsonc`의 Worker 이름을 본인 환경에 맞게 바꾸세요.

공개 검색에는 [DeepSeek 독립 검색 API](https://api-docs.deepseek.com/guides/search/)를 사용합니다. AI Gateway `default`의 Provider Keys에 DeepSeek 키를 `hamchi` 별칭으로 등록하세요. Worker가 저장된 키로 `v1/tools/search`를 호출합니다. 검색어와 언어 조건만 전달하고 채팅 이력과 사용자 설정을 보내지 않습니다. DeepSeek 호출은 자체 계정 잔액을 사용하며 오류나 빈 결과에 다른 유료 검색을 반복하지 않습니다.

- 채팅과 통화의 `public_search` 도구 및 장기 작업의 `search` 단계는 매번 자료 언어 `lang`을 지정합니다. 답변 언어와 별개로 한국어는 `ko`, 일본어는 `ja`, 한영 자료는 `ko,en`처럼 두 글자 언어 코드를 최대 세 개까지 지정합니다. `any`를 고르면 언어를 제한하지 않습니다. Worker가 검색어에 언어 연산자를 한 번만 붙입니다.
- 영어 단독(`en`) 검색 중 한글 없는 검색어는 [Cloudflare Web Search의 Ceramic](https://developers.cloudflare.com/web-search/providers/)으로 보냅니다. 이 경로는 영어 검색어로 자료를 찾으며 언어 필터를 보장하지 않습니다. 예전 앱과 진행 중인 작업이 `lang`을 생략하면 한글 포함 여부에 따라 한국어 또는 영어로 처리합니다.
- Ceramic은 제공자 키가 없으면 AI Gateway의 선불 잔액을 사용합니다. 이 잔액이 부족한 경우(`402 web_search_payment_required`)에만 기존 OpenAI BYOK 웹 검색을 한 번 시도하며 추가 요금이 발생할 수 있습니다.
- URL이 중복되지 않는 HTTPS 자료를 최대 5개까지 사용하며 발췌는 각각 480자로 제한합니다. 채팅과 통화는 Terra가 참고한 출처를 표시하고, 장기 작업은 다음 계획 단계에서 자료를 직접 읽습니다.

```sh
cd worker
npm ci
npx wrangler whoami
npm test
npx wrangler deploy
npx wrangler secret list
```

새 Worker에서만 32바이트 이상 난수로 만든 `VAULT_KEY`를 Worker secret으로 등록합니다. 기존 키를 교체하면 이전 데이터 복호화가 불가능합니다. 앱에 공급자 키나 Vault 키를 넣지 않습니다.

### Google Play 자동 등록

0.1.1(버전 코드 2)부터 Play에서 설치하거나 업데이트한 앱은 처음 열 때 기기 공개키를 등록합니다. 통신이 끊기면 다음 요청에서 재시도합니다. Play 스토어에 테스터 계정으로 로그인하고 기기가 Play 인증 상태인지 확인하세요. 등록 요청이 동시에 발생해도 한 번만 처리합니다.

서명된 `/enroll` 요청으로 일회용 값을 받고 Worker 호스트, 기기 공개키, 일회용 값을 함께 해시해 [Play Integrity 표준 요청](https://developer.android.com/google/play/integrity/standard)의 `requestHash`로 보냅니다. Worker가 Google에서 토큰을 해독해 패키지, Play 앱 서명 인증서, 버전, 시각, 요청 해시와 [무결성 판정](https://developer.android.com/google/play/integrity/verdicts)을 확인합니다. `PLAY_RECOGNIZED`, `LICENSED`, `MEETS_DEVICE_INTEGRITY`가 모두 필요합니다. 등록 성공 여부는 설치 키별 Durable Object에 남기며 Google 토큰은 저장하지 않습니다.

- 다른 환경에서는 Google Cloud 프로젝트에서 Play Integrity API를 켜고 Play Console에서 연결합니다. 앱의 `setCloudProjectNumber`와 Worker의 `integrity.js`에 있는 패키지 이름 및 Play **앱 서명** SHA-256 지문을 해당 앱에 맞추세요. 서명 키를 변경할 때도 새 지문을 확인하세요.
- 연결된 프로젝트의 전용 서비스 계정 JSON은 Worker 디렉터리에서 `npx wrangler secret put PLAY_INTEGRITY_SERVICE_ACCOUNT < /secure/path/decoder.json`으로 등록하세요. 개인키는 앱이나 저장소에 포함하지 않습니다.
- Play 판정은 신규 등록에만 사용합니다. 이후에는 등록된 키의 요청 서명을 확인합니다. 테스터 목록에서 제외해도 이미 등록된 키가 자동 해제되지는 않습니다. 특정 키의 접근을 막으려면 아래 수동 목록에서 해당 공개키의 값을 JSON `null`로 두고 반영하세요. 같은 계정이라도 재설치하거나 기기를 바꾸면 새로운 저장 공간이 생깁니다.

### 수동 등록

1. 햄치 프로필에서 **기기 공개키 복사**를 누릅니다. 관리자가 직접 신뢰하는 기기에서 받은 키만 등록하세요.
2. 관리자는 `worker/.devices.local.json`에 공개키를 키로, 사용자별 64자리 소문자 16진수 식별자를 값으로 두는 JSON 객체를 관리합니다. 새 사용자마다 `openssl rand -hex 32`로 새 값을 만듭니다. 기존 설치를 이관할 때만 기존 Vault 식별자를 유지하세요. 같은 식별자를 공유하면 같은 Vault를 열게 됩니다.
3. `worker/`에서 `npx wrangler secret put DEVICE_ALLOWLIST < .devices.local.json`을 실행합니다. 이 명령은 전체 목록을 교체합니다. 기존 등록을 유지하려면 최신 관리본에 항목을 추가하세요. 분실 기기는 목록에서 제거한 뒤 다시 반영합니다. 관리본은 저장소 밖에도 안전하게 백업하세요.

개인키는 iOS 실기기의 Secure Enclave, 시뮬레이터의 Keychain, Android Keystore에서 사용합니다. HTTP와 브라우저 WebSocket 연결 요청마다 기기 키로 호스트, 메서드, 경로, 본문 해시, 시간, 일회용 난수, 공개키를 서명합니다. 서버는 등록된 공개키와 60초 이내의 시각을 검증하고, 사용자별 Durable Object에서 난수 재사용을 차단합니다. Play 검증이나 수동 등록을 마친 키만 서비스에 접근할 수 있습니다. 수동 등록 시에는 앱 무결성을 검증하지 않습니다.

## 데이터와 한도

서버는 사용자별 HKDF 키와 임의 IV로 AES-GCM 암호화한 데이터를 보관합니다. 서버에서 복호화할 수 있습니다. 앱을 삭제해도 클라우드 데이터는 남습니다. 같은 설치를 공유하면 같은 사용자로 처리됩니다.

최근 메시지 80개는 기기 환경설정에 저장합니다. 일반 채팅은 최근 메시지 최대 16개와 필요한 요약, 사용자 지침을 AI Gateway를 통해 OpenAI에 전달합니다. 메모리 요약과 지침은 기기 환경설정에 평문으로 저장되며 요약할 때 필요한 대화가 모델에 전달됩니다. 비밀번호 등 민감한 값은 Cloud Vault에 보관하세요. 장기 작업 기록은 설치별 Durable Object에 암호화해 보관하며 작업 진행에 필요한 기록은 다시 모델에 제공합니다. 웹 검색은 모델이 정리한 검색 질문을, 자동 브라우저는 보호되지 않은 탭의 공개 본문 일부를 사용합니다. 저장한 인증 정보나 수동 브라우저 화면은 모델에 제공하지 않습니다. 통화 시작 시 앱이 서명한 WebRTC 연결 제안을 Worker가 OpenAI Live에 전달하고 SDP 응답만 앱에 돌려줍니다. 음성은 앱에서 OpenAI로 직접 전송됩니다. 이전 임시 키 방식의 앱은 통화 전에 업데이트해야 합니다.

전체 기기가 공유하는 UTC 일일 한도는 채팅 요청 150회, 음성 키 20회, 브라우저 35회, Vault API 400회, 커넥터 120회, 메모리 정리 48회, 셸 60회, 작업 API 12,000회입니다. 새 장기 작업은 설치별 하루 10회입니다. 브라우저 결과 요약에는 채팅 요청이 한 번 더 필요합니다.

## 검증

```sh
(cd mobile && flutter analyze && flutter test)
(cd worker && npm test && npm run prepare:shell && npm run check:shell)
```
