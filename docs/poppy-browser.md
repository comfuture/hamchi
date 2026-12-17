# 기업 웹 조회

기업 이름으로 검색해 **기업 웹 조회**를 선택합니다. 예를 들어 `@poppy:shop.example:web 배송 조회`는 사전에 검토한 배송 현황 페이지를 한 번 읽습니다. 햄치에서 직접 연 탭이나 저장한 로그인 정보, 기업 계정을 연결할 때 연 브라우저는 사용하지 않습니다.

계정이 필요한 경우 작업 기록에서 권한을 확인합니다. 기업의 `web.unscoped`가 켜져 있으면 웹사이트에서 계정 전체 권한을 허용하게 됩니다. 연결 후에도 **연결된 계정으로 계속**을 눌러야 조회합니다. 햄치는 지정한 페이지를 읽는 데만 사용합니다.

## 시험 설정

[기업 작업](poppy-jobs.md)과 Browser Run 바인딩이 있는 환경에서 Worker의 `POPPY_BROWSER_READS`에 다음 형태의 JSON 문자열을 설정합니다. 기본값은 비활성입니다. 계정 조회에는 [직접 로그인](poppy-direct.md) 설정도 필요합니다.

```json
{
  "shop.example": {
    "identifier": "https://login.example/tenant",
    "request": "배송 조회",
    "url": "https://shop.example/status",
    "join": "https://shop.example/join",
    "scopes": ["poppy:browser-sign-in", "orders:read"]
  }
}
```

- 기업별로 식별자, 요청 문구, 쿼리 없는 HTTPS 페이지 하나를 검토합니다. `web.disabled`인 기업은 사용할 수 없습니다. 기업이 공지한 `browser_session_endpoint`와 `join`이 일치해야 합니다.
- 로그인 없이 연결하려면 `scopes`를 생략합니다. 연결 주소가 없는 기업은 `join`도 생략하고 로그인 없는 방문만 허용합니다. 계정으로 연결할 때는 `poppy:browser-sign-in`이 필수이며 나머지 권한은 `changes: none`만 허용합니다.
- [Poppy 1.0 §6](https://personalagentprotocol.org/docs/1.0/spec#web-browsing)에 따라 매번 새 브라우저 컨텍스트에서 연결 폼을 불러옵니다. Worker가 같은 작업의 세션으로 코드를 승인한 후 브라우저가 폼을 제출합니다. 브라우저에는 세션 JWT나 OAuth 토큰을 주지 않습니다. HTTP 클라이언트의 [직접 페이지 요청](poppy-session.md)은 별개입니다.
- 지원하는 폼은 캐시 금지 HTML 한 페이지, 보안 쿠키 한 개와 숨겨진 `code` 값 한 개로 구성됩니다. 코드는 영숫자와 `-`, `_`로 된 16~512자입니다. 제출 후 302 또는 303으로 기업 루트나 조회 페이지로 한 번만 이동할 수 있습니다. 스크립트, 하위 리소스와 다른 이동은 차단합니다. 자바스크립트가 필요한 페이지는 지원하지 않습니다.
- 작업 종료나 오류 시 컨텍스트와 브라우저를 닫습니다. 이동 전과 결과 반환 전에 작업, 계정과 세션을 재확인합니다. 실패하면 저장된 로그인으로 다시 시도하지 않습니다. 화면 캡처 없이 본문 텍스트에서 인증 정보와 링크를 제거하고 최대 2,700자를 표시합니다.

## 검증

로컬 Chrome 실행 파일을 `CHROME_PATH`로 지정하고 `puppeteer-core@24`의 진입점 경로를 `PUPPETEER_CORE`로 설정합니다. `worker/`에서 `npm test`를 실행하면 로컬 HTTPS 모의 기업과 Chromium으로 폼 변조, 만료, 세션과 계정 교체, 연결 해제, 수동 탭 분리를 확인합니다. TLS 시험 인증서는 OpenSSL로 생성해 테스트 종료 후 삭제합니다. `mobile/`에서는 `flutter test test/browser_activity_test.dart test/jobs_test.dart test/poppy_auth_test.dart test/mentions_test.dart`로 확인합니다.
