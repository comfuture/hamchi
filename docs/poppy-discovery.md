# Poppy 기업 탐색

Worker의 `discoverCompany(domain, publicFetch)`는 [Poppy 1.0 §3](https://personalagentprotocol.org/docs/1.0/spec#discovery)에 따라 도메인 하나를 조회합니다. 회사명과 로고는 사이트가 제공한 정보입니다. 사용자에게는 리디렉션 후 문서를 제공한 도메인을 함께 표시하세요.

## 호출 조건

- 입력은 경로나 포트가 없는 도메인입니다. HTTPS 기본 포트만 지원합니다. 최초 탐색은 HTTPS 리디렉션을 5회까지 허용합니다. 최종 경로는 쿼리가 없는 `/.well-known/poppy.json`이어야 합니다. 버전별 문서와 OAuth 메타데이터 요청에서는 리디렉션을 거부합니다.
- `publicFetch`는 연결 시점에 사설망, 루프백, 링크 로컬 주소를 차단하고 수동 리디렉션과 요청 취소를 지원하는 Fetch 함수입니다. 배포된 Worker에서는 [Cloudflare의 전역 fetch](https://developers.cloudflare.com/workers/runtime-apis/fetch/)가 DNS 해석 후에도 주소를 제한합니다. 로컬 Node.js나 workerd에서는 실제 네트워크 대신 테스트의 모의 전송 함수를 주입하세요. 기본 전송 함수는 없습니다.
- 각 응답은 디코딩된 바이트 기준 256 KiB로 제한하며 전체 요청에 10초의 제한 시간을 공유합니다. 인증 정보, 쿠키, 세션 헤더는 보내지 않습니다.

## 결과 사용

- `domain`은 최종 호스트이고 `identifier`는 양방향 검증을 통과한 발급자 주소입니다. 발급자가 없으면 HTTPS 오리진을 사용합니다. 보호 리소스 메타데이터의 404 또는 유효한 메타데이터에서 발급자 목록이 없거나 비어 있는 경우에만 이 경로를 허용합니다. 문서가 발급자나 로그인 필수 대화를 요구하면 중단합니다.
- 재조회가 실패하면 기존 신원을 유지하고 새 작업을 시작하지 마세요. 성공해도 식별자가 변경되면 기존 사용자 ID, 권한, 세션을 새 식별자에 연결하지 않습니다.
- `protocol_version`은 선택한 최신 호환 1.x 문서 버전입니다. 이후 요청에 사용할 `client_version`은 1.0입니다.
- `conversations`는 Poppy 대화, `apis`는 MCP와 OpenAPI 목록입니다. `web`에는 브라우저 연결 주소와 제한이, `tasks`에는 업무 안내 주소가 들어갑니다. `auth`는 발급자, 지원 범위, 범위 설명과 힌트, 로그인 방식 정보를 담습니다. `auth.disabled`이면 발급자 신원은 유지하되 로그인을 시작하지 않습니다.
- 인식하지 못하는 선택 필드, 확장, 채널은 건너뜁니다. 호환 버전이 없으면 `unsupported version`, 인식 가능한 채널이 없으면 `unsupported channels` 오류가 발생합니다. 반환된 주소는 기업이 광고한 기능입니다. 탐색 함수는 로그인, 로고 및 도구 조회, 대화, 브라우저 실행을 하지 않습니다.

검증은 `worker/`에서 `node --test poppy-discovery.test.js`로 실행합니다. 실제 기업 계정이나 키는 필요하지 않습니다.

## 커넥터에서 사용하기

1. Worker를 업데이트하기 전에 `0005_poppy_companies.sql`까지 D1 마이그레이션을 적용합니다. 기존 커넥터와 스킬 테이블은 변경하지 않습니다.
2. 주소 차단이 적용되는 Cloudflare 배포 환경에서만 `POPPY_PUBLIC_FETCH` 값을 `enabled`로 설정합니다. 운영 환경 전용 설정을 유지하려면 `npx wrangler secret put POPPY_PUBLIC_FETCH`로 등록할 수 있습니다. 로컬 개발 환경에는 이 값을 넣지 않습니다. 설정이 없으면 외부 조회를 중단하며 저장된 목록 조회와 삭제는 가능합니다. 햄치의 클라이언트 서명 키는 탐색에 필요하지 않습니다.
3. 설치별 서명이 있는 `/connections`에서 `poppy-preview`로 조회합니다. 앱에서 저장을 누르면 `poppy-save`가 다시 조회하고 사용자가 확인한 정보와 비교합니다. 기업 식별자, 주소 또는 기능이 달라지면 다시 확인해야 합니다.
4. D1에는 입력 도메인, 기업 공개 정보 요약과 검증한 문서의 해시를 설치별로 보관합니다. 변경을 승인하면 새 참조 ID를 발급합니다. 목록의 `companies`는 실행할 수 있는 `items`와 분리됩니다. `poppy-delete`는 해당 설치의 참조만 삭제합니다.
