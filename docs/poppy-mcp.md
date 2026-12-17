# 로그인 없는 Poppy MCP 조회

[기업 작업](poppy-jobs.md)의 세션 키와 공개 네트워크 설정이 필요합니다. 배포 전에 기업이 공개한 MCP 주소, 도구 동작, 인자 및 반환값을 직접 검토하세요. 계정 정보나 주문 등 개인 데이터가 필요하거나 상태를 바꾸는 도구는 등록하지 않습니다.

Worker의 `POPPY_MCP_READS`에 다음 형태의 JSON 문자열을 설정합니다. 키는 최종 도메인이며, `identifier`는 발견한 발급자 또는 기업 원점입니다. 아래 주소는 예시입니다.

```json
{
  "shop.example": {
    "identifier": "https://shop.example",
    "url": "https://api.example/mcp",
    "tools": [
      {
        "name": "search_products",
        "description": "공개 상품을 이름으로 검색",
        "parameters": { "query": "string" }
      }
    ]
  }
}
```

- 채팅에서 `@`로 기업 조회를 선택하고 ‘사과 가격 조회’처럼 질문합니다. 추천은 저장된 도메인과 호스트를 기준으로 하며, 실행할 때 다시 탐색해 검토한 전체 주소와 일치하는지 확인합니다. 쿼리 문자열이 있는 주소는 지원하지 않습니다.
- 모델에는 이번 요청과 검토한 도구 목록만 줍니다. 요청에서 복사한 문자열, 정수, 불리언만 지원합니다. 서버가 알린 필수 항목, 타입, 열거형, 길이와 숫자 범위를 검사합니다. 중첩 인자나 지원하지 않는 제약이 있는 인자는 보내지 않습니다.
- [Poppy 1.0 §7](https://personalagentprotocol.org/docs/1.0/spec#apis)에 따라 Streamable HTTP에서 MCP 2025-06-18과 2025-11-25를 협상합니다. 도구 목록은 최대 네 페이지입니다. 같은 이름이 여러 개이거나 읽기 전용 표시가 없거나 파괴적 작업으로 표시된 경우 호출하지 않습니다.
- 작업당 Poppy 세션을 유지하고 각 MCP 호출에서 초기화부터 종료까지 요청마다 새로 서명합니다. 로그인이 필요하면 중단하고 [검토된 서비스에서만](poppy-account-reads.md) 승인을 요청합니다. 추가 기능과 임의 주소 변경은 거절합니다. 결과를 정리해 작업 카드에 반환하며 도구 응답으로 다른 동작을 시작하지 않습니다.
- 설정을 제거하면 새 조회가 중단됩니다. 기존 직접 등록 MCP 및 API 커넥터의 설정은 유지됩니다.

Worker에서 `node --test poppy-mcp.test.js`, 모바일에서 `flutter test test/poppy_lookup_test.dart`로 각각 검증합니다.
