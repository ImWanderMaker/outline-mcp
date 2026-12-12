# Outline Event Gateway

**배포 전** `worker.mjs`의 `home`을 본인 Gateway의 HTTPS 주소로 변경한다.

Outline Event Gateway는 지정된 Outline 문서의 변경을 감지하여 구독한 AI 에이전트에 MCP Events 신호를 전달하는 범용 이벤트 중계 서버다. 현재 구현은 배포당 대상 문서 하나와 소유자당 활성 구독 하나를 지원한다.

## 1. 역할과 배포 기준

Outline 1.13.0에서 대상 지시사항 문서가 바뀌면 Gateway가 최신 본문을 직접 확인한다. 실제 변경이면 대상 에이전트가 구독한 MCP 이벤트를 보낸다. 대상 에이전트는 별도 Bridge를 통해 원문을 다시 읽는다. 실행 범위는 대상 에이전트의 구독 지침과 사용자 승인으로 정한다. Gateway에는 문서 쓰기 기능이 없다.

* 외부 수신을 위해 사이트를 공개한다. 관리 화면과 구독 관리는 소유자만 사용한다. MCP는 Sites 인증을 거친다.
* 서버의 MCP 버전 문자열은 1.0.0이다. Sites 저장 버전과 별도로 관리한다.

## 2. 변경 감지와 전송


1. Outline은 `POST /webhooks/outline`으로 JSON을 보낸다. 요청 한도는 512 KiB다. 서명 시각과 수신 시각의 차이가 5분을 넘으면 거절한다. 원문 바이트와 타임스탬프로 HMAC-SHA256 서명을 검증한다.
2. 대상 문서 ID만 처리한다. 이벤트 ID의 해시로 재전송을 걸러내며 오래된 변경은 제외한다. `documents.update`와 그 delayed·debounced 변형은 처리 대상이다. `revisions.create`는 참고 기록만 남긴다.
3. 마지막 유효 변경 수신 후 30초를 기다린다. 새 변경이 오면 앞선 대기를 대체한다. 내부 서명 요청으로 타이머를 이어 가며 관리 화면의 상태 조회도 기한이 지난 미처리 작업을 복구할 수 있다.
4. `POST /api/documents.info`로 LIVE 본문을 조회한다. HTTPS와 Bearer 인증을 사용하며 리디렉션은 따르지 않는다. 제한 시간은 6초다. 서버의 수정 시각이 더 최신이면 필요한 만큼 추가 대기한다.
5. 본문의 모든 공백 문자를 제거한 뒤 UTF-8 SHA-256을 비교한다. 공백만 바뀌거나 본문이 비어 있으면 발송하지 않는다. 코드 들여쓰기만 달라진 경우도 감지하지 못한다. 조회 실패는 변경으로 인정하지 않는다.
6. `live_changed`로 확정될 때 해당 변경 수신 전에 검증된 유효 구독이 있어야 전송을 예약한다. 구독 전 변경은 자동 재생하지 않는다. 최근 판정 해시는 전송 성공과 별도로 갱신되므로 누락 시 원문과 대상 에이전트 수신 기록을 먼저 대조한다.

## 3. Sites 설정과 키 관리

Sites의 해당 프로젝트 환경 변수에서 아래 9개를 모두 Secret으로 저장하고 재배포한다. 값은 이 문서와 소스에 넣지 않는다.

| 변수  | 등록 기준과 용도 |
|-----|-----------|
| OUTLINE_BASE_URL | Outline의 HTTPS 기본 주소. 사용자 정보·쿼리·프래그먼트 없이 루트 또는 /api 경로를 사용한다. |
| OUTLINE_API_KEY | 대상 문서의 documents.info 조회가 가능한 전용 읽기 키. Bearer 접두사는 서버가 붙인다. |
| OUTLINE_SIGNING_SECRET | Outline 웹훅 설정에서 발급한 서명 키. 웹훅을 다시 만들거나 키가 바뀌면 양쪽을 일치시킨다. |
| OWNER_EMAIL | Sites에서 인증한 소유자 계정 이메일. 관리자 화면과 이벤트 구독 권한을 확인한다. |
| TARGET_DOCUMENT_ID | 대상 지시사항 원본 문서의 UUID. 제목이나 단축 URL을 넣지 않는다. |
| BASELINE_AT | 초기 기준 문서의 updatedAt을 시간대가 포함된 ISO 8601로 기록한다. 이전 이벤트를 걸러낸다. |
| BASELINE_SHA256 | 같은 시점의 본문에서 공백을 모두 없앤 뒤 계산한 SHA-256 소문자 16진수 64자리. live_state 초기값이다. |
| GATEWAY_TIMER_KEY | 내부 타이머 서명용 독립 난수. 신규 설치 시 32바이트 난수를 16진수로 생성해 저장한다. |
| EVENT_STORAGE | 콜백 URL과 서명 비밀을 AES-GCM으로 암호화하는 키. 32바이트 난수를 표준 Base64로 저장한다. 변경하면 기존 구독 정보 복호화가 불가능하므로 구독 재등록을 계획한다. |

DB는 Sites D1 바인딩이다. inbox는 수신 이력, reads는 조회 시도와 잠금, live_state는 직전 판정 해시, wakeups는 타이머 시험, subs는 구독, audit는 구독 동작 시각, signals는 발송 결과를 보관한다. 원문은 저장하지 않는다. 새 요청 수신 시 7일을 넘긴 종료 기록을 정리한다. 대상 문서를 바꿀 때는 기존 상태가 이어지므로 별도 DB 또는 검토된 상태 이전 절차가 필요하다.

## 4. 설치와 구독


1. 이 디렉터리를 독립 프로젝트로 사용한다. 새 환경에서는 .openai/hosting.json의 project_id와 worker.mjs의 home을 새 프로젝트와 실제 공개 주소에 맞춘다. DB와 mcp 기능을 유지한다.
2. Node.js 24에서 `node test.mjs`, `npm run build`를 실행한다. Sites 배포 시 drizzle의 0000부터 0003까지 순서대로 적용한다. 이미 적용된 마이그레이션을 수동으로 반복하지 않는다.
3. Outline 웹훅 URL은 `https://gateway.example.invalid/webhooks/outline`이다. documents.update를 선택한다. revisions.create는 선택 사항이다.
4. 대상 에이전트 대화에서 Outline Event Gateway를 연결한다. `gateway_status`로 기존 구독을 먼저 확인한다. 구독이 없을 때만 `outline.instructions_changed`를 필터 없이 한 번 구독한다. 실행 지침 변경은 기존 구독을 수정한다.
5. MCP는 events/list, events/subscribe, events/unsubscribe를 제공한다. OpenAI 또는 ChatGPT 도메인의 HTTPS 콜백만 허용한다. 서명된 verification 요청의 challenge가 일치해야 구독이 성립한다. 한 소유자당 활성 구독은 하나이며 유효기간은 최대 24시간이다. refreshBefore와 갱신 여부를 점검한다.

## 5. 수신 확인과 장애 대응

이벤트의 data는 `{"changed":true}`이다. eventId, name, timestamp, cursor와 함께 전송한다. webhook-id, webhook-timestamp, 원본 본문을 점으로 이어 HMAC-SHA256으로 서명한다. 일시적 통신 실패, 408, 429, 5xx는 같은 ID로 최대 3회 시도한다. 410은 해당 구독을 제거한다. 대상 에이전트도 eventId와 업무 해시로 중복을 확인한다.

| 관찰 결과 | 확인할 항목 |
|-------|--------|
| 수신 없음 또는 401 | Outline 전송 이력, 공개 URL, 서명 키, 서버 시각과 대상 ID |
| reference 또는 superseded | 참고 이벤트 또는 더 최신 변경으로 대체된 기록. 최신 documents.update를 확인한다. |
| config 또는 live_error | 읽기 키, HTTPS 주소, 문서 권한, reads 결과를 확인한다. 401·403·404는 즉시 중단한다. |
| live_same 또는 live_empty | 공백을 제외한 본문과 기존 기준선을 비교한다. |
| live_changed인데 전송 없음 | 구독 검증 시각·만료·signals 이력을 대조한다. 발송 완료를 추정하지 않는다. |
| HTTP 200인데 응답 없음 | OpenAI의 수락과 대상 에이전트의 업무 완료를 구분한다. 대상 에이전트 대화에서 동일 eventId와 LIVE 표식을 확인한다. |

## 6. 검증 범위

참조 배포에서 두 차례 각각 한 번씩 HTTP 200 응답을 받았고, 수신한 에이전트가 LIVE 본문을 읽었음을 확인했다. 별도의 상태 조회 없이 문서 수정부터 수신까지 31.531초가 걸린 사례가 있다. 무인 쓰기와 장기 구독 갱신은 이 검증에 포함되지 않았다.
