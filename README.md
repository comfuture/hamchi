# 햄치

Flutter로 만든 개인 에이전트입니다. 한 대화창에서 질문에 바로 답하거나 웹에서 출처를 찾고, 직접 조작이 필요한 작업은 Cloudflare Browser Run에서 실행합니다.

| 채팅 | 클라우드 브라우저 | 음성 통화 미리보기 |
| :---: | :---: | :---: |
| <img src="docs/screenshots/chat.png" alt="iOS 햄치 채팅" width="260"> | <img src="docs/screenshots/browser.png" alt="사이트 썸네일과 작업 상태가 있는 한 줄짜리 브라우저 표시" width="260"> | <img src="docs/screenshots/call.png" alt="예시 통화 시간과 스피커 선택 상태" width="260"> |

## 시작하기

기본 Worker는 등록된 기기의 요청만 받습니다. 별도 환경을 구성할 때는 아래의 Worker 설정 후 본인 호스트를 지정하세요. 호스트명에 프로토콜이나 경로를 넣지 않습니다.

```sh
cd mobile
flutter pub get
flutter devices
flutter run --dart-define=WORKER=your-worker.example.com
```

- 대화창의 추천 작업은 바로 실행합니다. 둘러보기에서 고른 질문은 전송 전에 수정할 수 있습니다.
- 근거가 필요한 질문은 웹 검색을 사용합니다. 답변 아래 출처를 탭하면 새 클라우드 브라우저에서 열립니다. 특정 링크를 열거나 사이트 내부 검색을 요청하면 채팅에 원형 썸네일과 작업 상태가 한 줄로 표시됩니다. 이 행을 탭하면 실행 중인 Chromium을 열 수 있습니다.
- 브라우저는 화면 탭으로 클릭하고 길게 눌러 포인터를 옮깁니다. 세로로 쓸면 스크롤됩니다. 선택한 입력란에 아래 입력창의 텍스트를 보낸 다음 필요하면 Enter를 누릅니다. 세션은 최대 4분입니다.
- 전화 버튼을 누르면 새 WebRTC 대화를 시작합니다. 원형 버튼으로 음소거, 스피커, 연결된 통화용 Bluetooth 장치를 선택합니다. 빨간 버튼으로 종료합니다. 앱은 통화를 5분으로 제한하며 전사는 채팅에 남습니다. 브라우저 도구는 텍스트 채팅에서 사용합니다.
- iOS 26 이상에서는 UIKit Liquid Glass를, 이전 iOS에서는 블러 효과를 사용합니다. Android에서는 Material 위젯을 사용합니다.

## 커넥터와 Cloud Vault

사이트 로그인은 커넥터의 추가 버튼이나 브라우저의 자물쇠에서 직접 저장합니다. 로그인 화면에서 입력할 칸을 먼저 탭한 뒤, 자물쇠에서 저장한 계정과 아이디 또는 비밀번호를 선택합니다. 비밀번호는 같은 HTTPS 출처의 비밀번호 입력란에만 입력됩니다. 제출은 사용자가 직접 합니다.

API 커넥터에는 계정 조회용 GET 주소, MCP에는 HTTPS 서버 주소와 Bearer 토큰을 저장합니다. 목록에서 탭하면 해당 주소로 API 요청이나 MCP 초기화 요청을 보냅니다. 리디렉션을 따라가지 않습니다. 응답 확인만 지원하며 OAuth, MCP 도구 자동 실행과 개인 계정 작업은 지원하지 않습니다.

단순 방문, 일반 저장값, 쿠키만 담은 세션은 커넥터에 포함되지 않습니다. 로그인 세션 저장은 현재 호스트의 쿠키와 localStorage를 별도로 보관합니다. 상위 도메인 쿠키, 파티션 쿠키, IndexedDB, 복수 도메인 SSO와 기기 인증은 복원할 수 없습니다. 저장된 값은 입력한 페이지에서 읽을 수 있고 화면에 표시될 수 있습니다.

## Worker 운영과 기기 등록

Worker 한 개에 Workers AI, Browser Run, SQLite Durable Object를 바인딩합니다. 기본 AI Gateway에서 OpenAI 호출이 가능해야 하며 서비스 비용이 발생할 수 있습니다. 신규 환경에서는 `worker/wrangler.jsonc`의 Worker 이름을 본인 환경에 맞게 바꾸세요.

```sh
cd worker
npm ci
npx wrangler whoami
npm test
npx wrangler deploy
npx wrangler secret list
```

새 Worker에서만 32바이트 이상 난수로 만든 `VAULT_KEY`를 Worker secret으로 등록합니다. 기존 키를 교체하면 이전 데이터 복호화가 불가능합니다. 앱에 공급자 키나 Vault 키를 넣지 않습니다.

1. 햄치 프로필에서 **기기 공개키 복사**를 누릅니다. 관리자가 직접 신뢰하는 기기에서 받은 키만 등록하세요.
2. 관리자는 `worker/.devices.local.json`에 공개키를 키로, 사용자별 64자리 소문자 16진수 식별자를 값으로 두는 JSON 객체를 관리합니다. 새 사용자마다 `openssl rand -hex 32`로 새 값을 만듭니다. 기존 설치를 이관할 때만 기존 Vault 식별자를 유지하세요. 같은 식별자를 공유하면 같은 Vault를 열게 됩니다.
3. `worker/`에서 `npx wrangler secret put DEVICE_ALLOWLIST < .devices.local.json`을 실행합니다. 이 명령은 전체 목록을 교체합니다. 기존 등록을 유지하려면 최신 관리본에 항목을 추가하세요. 분실 기기는 목록에서 제거한 뒤 다시 반영합니다. 관리본은 저장소 밖에도 안전하게 백업하세요.

개인키는 iOS 실기기의 Secure Enclave, 시뮬레이터의 Keychain, Android Keystore에서 사용합니다. HTTP와 브라우저 WebSocket 연결 요청마다 기기 키로 호스트, 메서드, 경로, 본문 해시, 시간, 일회용 난수, 공개키를 서명합니다. 서버는 등록된 공개키와 60초 이내의 시각을 검증하고, 사용자별 Durable Object에서 난수 재사용을 차단합니다. 등록 목록이 없으면 접근이 거부됩니다. 이 방식은 기기 키 소유를 확인하며 앱 바이너리 무결성이나 사용자 계정을 검증하지 않습니다. 앱 재설치 시 다시 등록해야 할 수 있습니다.

## 데이터와 한도

서버는 사용자별 HKDF 키와 임의 IV로 AES-GCM 암호화한 데이터를 보관합니다. 서버에서 복호화할 수 있습니다. 앱을 삭제해도 클라우드 데이터는 남습니다. 같은 설치를 공유하면 같은 사용자로 처리됩니다.

최근 메시지 80개는 기기 환경설정에 저장합니다. 텍스트 대화는 최근 10개 메시지를 AI Gateway를 통해 OpenAI에 전달합니다. 웹 검색은 모델이 정리한 검색 질문을, 자동 브라우저는 새 세션에서 읽은 공개 본문 일부를 사용합니다. 저장한 인증 정보나 수동 브라우저 화면은 모델에 제공하지 않습니다. 음성 시작 시 Worker가 OpenAI Realtime의 30초짜리 임시 키를 요청하며 오디오는 앱에서 OpenAI로 직접 전송됩니다.

전체 기기가 공유하는 UTC 일일 한도는 채팅 요청 150회, 음성 키 8회, 브라우저 35회, Vault API 400회, 커넥터 120회입니다. 브라우저 결과 요약에는 채팅 요청이 한 번 더 필요합니다.

## 검증

```sh
(cd mobile && flutter analyze && flutter test)
(cd worker && npm test)
```
