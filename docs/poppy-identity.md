# 햄치의 Poppy 클라이언트 신원

[Poppy 1.0 §4.1](https://personalagentprotocol.org/docs/1.0/spec#agent-identity)에 따라 햄치가 개인 에이전트로 사용하는 주소와 공개 키를 제공합니다. 본인이 관리하는 개인 도메인이나 하위 도메인을 쓸 수 있습니다. 운영 시에는 기업 서버가 공개 HTTPS로 두 주소를 리디렉션 없이 읽을 수 있어야 합니다. 해당 기업이 햄치를 허용하는지는 별도로 확인해야 합니다.

| Worker 설정 | 내용 |
| --- | --- |
| `POPPY_ORIGIN` | 소문자 호스트를 사용한 HTTPS 오리진. 경로와 끝 슬래시 없이 예를 들어 `https://hamchi.example.net`으로 설정합니다. 생략하면 두 주소가 모두 404를 반환합니다. |
| `POPPY_JWKS` | ES256 공개 키를 담은 JSON 문자열 `{"keys":[…]}`. Worker가 P-256 공개 좌표로 각 `kid`를 계산합니다. |
| `POPPY_SIGNING_JWK` | 공개 목록에 대응하는 활성 P-256 개인 JWK 한 개를 JSON 문자열로 저장하는 Worker secret입니다. 기기 등록 키나 Vault 키와 분리합니다. |

- `GET /poppy/agent.json` 주소 전체가 `client_id`입니다. `private_key_jwt`를 선언하며 [직접 로그인](poppy-direct.md)을 활성화하면 같은 원점의 콜백을 등록합니다.
- `GET /poppy/jwks.json`은 같은 오리진에서 공개 키만 제공합니다. 요청 헤더에 따라 다른 호스트의 문서를 생성하지 않습니다.
- 공개 서명 API는 없습니다. [세션 전송](poppy-session.md)과 계정 인증은 서로 다른 키와 서명을 사용합니다.

## 로컬 확인

`worker/`에서 Node.js 24로 실행합니다. 테스트가 매번 임시 키를 만들고 실제 Worker 라우터 응답으로 서명을 검증합니다. 계정이나 도메인이 필요하지 않습니다.

```sh
node --test poppy-identity.test.js
```

직접 HTTPS 응답을 확인하려면 아래처럼 개발용 키를 생성합니다. 기존 `.dev.vars`가 있다면 덮어쓰지 않고 중단합니다. 이 예시의 루프백 주소와 개발 키는 로컬에서만 사용합니다.

```sh
node --input-type=module <<'JS'
import { generateKeyPairSync } from "node:crypto";
import { writeFileSync } from "node:fs";
const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
const jwks = {keys:[pair.publicKey.export({format:"jwk"})]};
writeFileSync(".dev.vars", [
  "POPPY_ORIGIN=https://127.0.0.1:8973",
  "POPPY_JWKS='" + JSON.stringify(jwks) + "'",
  "POPPY_SIGNING_JWK='" + JSON.stringify(pair.privateKey.export({format:"jwk"})) + "'",
].join("\n"), {flag:"wx",mode:0o600});
JS
npx wrangler dev --local --local-protocol https --port 8973
```

## 운영 및 교체

1. 운영 전용 P-256 키 쌍을 별도로 생성합니다. 배포 환경에 오리진과 공개 키 목록만 일반 변수로 설정합니다. 개인 JWK는 저장소 밖의 접근 제한 파일에서 `npx wrangler secret put POPPY_SIGNING_JWK < /path/to/private.jwk`로 등록합니다. 앱, 로그, 일반 변수와 Git에는 개인 키를 넣지 않습니다.
2. [§5.2](https://personalagentprotocol.org/docs/1.0/spec#delegated-keys)의 위임 키는 Worker 내부의 `sessionSigner(env, {aud, sub})` 호출마다 새로 생성합니다. 검증된 기업 식별자와 해당 기업 전용 사용자 ID를 전달합니다. 반환된 함수는 같은 쌍의 요청에만 사용하고 체크포인트에 보관하지 않습니다. 위임은 6시간 유효하며 만료까지 5분 이하가 남으면 다음 서명 전에 갱신합니다.
3. 교체 시 새 공개 키와 기존 공개 키를 함께 게시하고 두 키가 보이는지 확인합니다. 기업 측 키 캐시가 갱신된 뒤 활성 개인 키를 교체합니다. 이전 키로 발급한 마지막 위임의 만료까지 최소 6시간과 시계 오차 여유를 두고 이전 공개 키를 제거합니다.
4. 유출 시에는 즉시 발급을 중단하고 손상된 공개 키와 개인 키를 제거합니다. 전체 중단은 `POPPY_ORIGIN`을 제거한 설정으로 배포합니다. 이미 검증한 위임을 기업이 만료까지 캐시할 수 있으므로 상대 기업에도 차단을 요청합니다.
