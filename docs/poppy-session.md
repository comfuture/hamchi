# Poppy 세션 전송

[기업 탐색](poppy-discovery.md)과 [햄치 클라이언트 신원](poppy-identity.md)을 이용하는 Worker 내부 전송 함수입니다. [Poppy 1.0 §5](https://personalagentprotocol.org/docs/1.0/spec#sessions)에 따라 요청마다 새 증명을 만듭니다. 외부에서 임의 URL을 전달해 서명받는 경로는 없습니다. 채팅의 기업 선택과 업무 제한은 [기업 작업](poppy-jobs.md)에서 확인합니다.

## 작업에서 사용하기

Workflow 단계 안에서 소유자의 Vault와 서버가 발급한 작업 ID로 함수를 만듭니다. 실행 전에 현재 소유자, 작업 상태와 저장한 기업 연결을 재검증해야 합니다. `company`에는 서버의 `discoverCompany` 결과만 사용합니다. `publicFetch`에는 탐색과 동일하게 실제 연결 시점에 내부 주소를 차단하는 전송 함수가 필요합니다.

```js
const send = poppyTransport(env, vault, jobId, company, publicFetch);
if (company.tasks) {
  const response = await send("tasks", company.tasks);
  // 이 단계 안에서 크기와 형식을 검증한 후 필요한 필드만 사용합니다.
}
```

- `tasks`는 광고된 주소의 GET, `mcp`는 등록된 서버의 GET, POST, DELETE, `conversation`은 [§8.2](https://personalagentprotocol.org/docs/1.0/spec#conversation-requests)의 경로와 메서드만 허용합니다. `browser-authorize`는 브라우저 연결 주소 아래의 `/authorize` POST 전용입니다. POST 본문은 재전송 가능한 문자열로 전달합니다.
- `page`는 기업 호스트의 비로그인 HTTPS GET입니다. 같은 호스트의 페이지로 이동하면 다시 서명하며 다른 호스트로 이동할 때는 인증 정보 없이 요청합니다. 일반 채널 리디렉션은 거부합니다. 브라우저 탐색, OpenAPI 문서 조회, OAuth와 기업 탐색은 이 함수로 실행하지 않습니다.
- 작업 안내와 웹 페이지에는 토큰을 받지 않습니다. 나머지 지원 채널에서 Bearer 토큰을 사용하는 경우 호출자가 먼저 권한을 확인하고 `access: { identifier, resource, token }`을 전달합니다. 기업 식별자와 대상 서비스가 모두 일치해야 합니다. OAuth 토큰 발급과 갱신, DPoP, OpenAPI 작업과 확장 기능은 별도 구현이 필요합니다.
- 반환한 원본 응답에는 기업이 되돌려 보낸 민감한 내용이 포함될 수 있습니다. 어댑터 안에서 이를 검증하고 제거하세요. 서명 함수, 요청과 응답 원문, 증명, 토큰, 내부 식별자를 Workflow 체크포인트, 로그, 모델 또는 앱으로 보내지 않습니다.

## 수명과 복구

설치별 Vault는 기업 식별자마다 임의 사용자 ID를 생성하고 작업마다 별도의 세션 ID를 유지합니다. 장기 서명 키와 위임 키를 교체해도 ID는 유지됩니다. 재설치 후 다른 Vault로 등록하면 사용자와 세션은 모두 새로 시작합니다. 같은 Vault를 복원하면 기존 사용자 ID를 유지합니다. 기존 작업의 기업 식별자나 검증된 채널 구성이 달라지면 요청을 중단합니다.

세션이 종료되면 한 번만 새 세션으로 재시도합니다. 버전 오류가 나면 캐시 없이 다시 탐색합니다. 기업과 경로 구성이 그대로이고 선택된 호환 문서 버전이 바뀌었을 때만 새 세션으로 한 번 재시도합니다. 햄치가 구현한 버전 헤더는 1.0입니다. 서명 검증 오류는 자동 재시도하지 않습니다. 429 응답을 받으면 기업별 재시도 가능 시각을 Vault에 저장하고 `retryAt`으로 전달합니다. 호출자는 이 시각(Unix 밀리초) 이후에만 재시도할 수 있습니다.

[§5.3 Web Bot Auth](https://personalagentprotocol.org/docs/1.0/spec#operator-signatures)는 권장 사항입니다. 현재는 위임 서명을 검증하는 기업을 대상으로 하며 별도 운영자 HTTP 서명은 제공하지 않습니다. 이를 요구하는 기업은 추가 연동이 필요합니다.

검증은 `worker/`에서 `node --test poppy-session.test.js poppy-identity.test.js poppy-discovery.test.js`로 실행합니다.
