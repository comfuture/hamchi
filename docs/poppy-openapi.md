# 기업 OpenAPI 조회

기업 이름으로 검색해 **기업 OpenAPI 조회**를 선택합니다. 예를 들어 아래 설정에서 `@poppy:shop.example:openapi 가격 사과 2`는 사과 두 개의 가격을 묻습니다. 지원하지 않는 요청은 안내하고 종료합니다. MCP나 다른 커넥터로 다시 보내지 않습니다.

## 조회 등록

[기업 작업](poppy-jobs.md)을 설정한 뒤 Worker의 `POPPY_OPENAPI_READS`에 다음 형태의 JSON 문자열을 등록합니다. 비워 두면 이 채널은 동작하지 않습니다. 주소와 필드, 권한은 실제 기업에 맞게 검토해야 합니다.

```json
{
  "shop.example": {
    "identifier": "https://login.example/tenant",
    "url": "https://docs.example/description.json",
    "operations": [
      {
        "operationId": "get_price",
        "method": "GET",
        "server": "https://api.example/catalog",
        "path": "/items/{sku}",
        "request": "가격 {sku} {count}",
        "parameters": {
          "sku": { "in": "path", "type": "string" },
          "count": { "in": "query", "type": "integer" }
        },
        "fields": { "price": "가격" }
      }
    ]
  }
}
```

- 기업 식별자와 공지된 설명 문서 주소가 일치해야 합니다. [Poppy 1.0 §7](https://personalagentprotocol.org/docs/1.0/spec#apis)에 따라 설명 문서에는 세션 증명이나 인증 정보를 보내지 않습니다. 리디렉션을 따르지 않습니다.
- 하나의 문구에 하나의 조회만 일치해야 합니다. 매개변수는 이번 요청의 한 단어에서만 가져오며 문자, 숫자, 밑줄과 하이픈을 128자까지 허용합니다. 모델이나 문서에서 제안한 URL, 요청 본문, 헤더를 사용하지 않습니다.
- [계정 권한](poppy-account-reads.md)을 사용할 때는 `POPPY_ACCOUNT_READS`에 **서버 URL**과 조회 권한을 등록합니다. 먼저 로그인 없이 조회합니다. 기업이 권한을 요구하면 기존 작업 확인 화면에서 재개합니다. 승인 후 문서, 등록한 작업, 대상 URL이 바뀌면 중단합니다.
- [§4.5](https://personalagentprotocol.org/docs/1.0/spec#access-tokens)의 보호 리소스 문서가 서버를 별도 리소스로 식별하면 해당 서버용 토큰을 발급합니다. 문서가 없거나 기업의 기본 리소스이면 기본 토큰을 사용합니다. 리소스 또는 발급자가 명시적으로 불일치하면 중단합니다. 같은 호스트의 다른 서비스와 토큰을 공유하지 않습니다.

## 지원 범위

| 항목 | 지원하는 형식 |
| --- | --- |
| 설명 문서 | OpenAPI 3.0.x 및 3.1.x JSON 객체. 최상위 고정 HTTPS 서버 하나. 참조, 변수, 서버 재정의, YAML 미지원 |
| 작업 | 사전 검토한 GET과 조회용 작업 이름. 기업당 최대 32개. 요청 본문, 콜백, 경로가 모호한 작업 미지원 |
| 입력 | 경로 및 쿼리 매개변수 최대 12개. 문자열, 정수, 불리언과 열거형, 길이 및 정수 범위. 헤더, 쿠키, 배열, 정규식 미지원 |
| 인증 | 공개 조회 또는 HTTP Bearer 스키마. 실제 토큰과 DPoP 처리는 Poppy 전송 계층에서 수행 |
| 결과 | HTTP 200 JSON 객체. 검토한 최상위 문자열, 숫자 및 불리언 필드 최대 24개. 인증 정보와 링크를 걸러내고 최대 6,000자 표시 |
| 처리 한도 | 설명 문서와 응답 각각 256 KiB. 중첩 24단계, 속성과 배열 항목 합계 10,000개 이내 |

`worker/`에서 `node --test poppy-openapi.test.js`로 문서와 매개변수 검사, 리디렉션 차단, 서명 및 계정 조회를 확인합니다. `mobile/`의 `flutter test test/poppy_pilot_test.dart`는 [모의 기업](poppy-pilot.md)에서 공개 조회 결과 한 건을 확인합니다.
