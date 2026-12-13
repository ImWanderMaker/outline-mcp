# Outline Agent Bridge

**배포 전** `worker.mjs`의 `collection` 예시 UUID를 쓰기를 허용할 컬렉션 ID로 변경한다. 테스트는 변경 전 실행하거나 `dot-test.mjs`와 `attachment-test.mjs`의 `collectionId`도 맞춘다.

## 1. 역할과 배포 기준

Outline Agent Bridge는 ChatGPT와 대상 에이전트가 자체 호스팅 Outline Wiki의 문서를 읽고 승인된 업무를 처리하는 비공개 MCP 서버다. 일반 대화에서 직접 사용할 수 있다. 자동 실행 시에는 Gateway가 대상 에이전트를 호출하고 대상 에이전트가 Bridge를 통해 최신 지시사항을 조회한다. Gateway와 Bridge는 별도 배포와 별도 D1을 사용한다.

* 제품 버전 3.4.0 · Sites 저장 버전 8
* 문서 쓰기 범위는 지정된 컬렉션과 그 안의 문서다. 읽기 범위는 Outline API 계정 권한을 따른다.

## 2. Sites 변수와 권한

필수 Sites 변수는 아래 두 개이며 서버 Secret으로 저장한다. 저장한 뒤 해당 환경 설정으로 재배포한다. Gateway와 이름은 같지만 각 프로젝트에서 관리한다.

| 등록 변수 | 입력 기준 | 점검 방법 |
|-------|-------|-------|
| OUTLINE_BASE_URL | Outline 서버의 HTTPS 기본 주소. 루트 또는 /api 경로만 허용한다. 사용자 정보·쿼리·프래그먼트는 제외한다. | INVALID_BASE_URL이면 주소 형식을 확인한다. |
| OUTLINE_API_KEY | 전용 계정의 API 키 원문. 따옴표, 공백과 Bearer 접두사를 넣지 않는다. 서버가 Authorization 헤더를 구성한다. | check_outline_connection으로 인증을 확인하고 필요한 컬렉션 권한을 별도로 점검한다. |

**선택 설정과 바인딩**은 실제 등록한 두 변수와 구분한다.

* OUTLINE_MODE는 선택 사항이다. 두 시크릿이 있으면 live로 동작한다. mock은 명시적으로 선택하는 별도 시험 모드다. LIVE 실패 시 모의 데이터로 대체하지 않는다.
* DOT_WRITE_COLLECTION은 선택 사항이다. 기본값은 worker.mjs에 고정된 지정된 컬렉션 UUID다. `off`로 설정하고 재배포하면 문서 쓰기가 차단된다. 임의의 다른 UUID를 입력해 쓰기 범위를 확장할 수 없다. 새 서버로 이관할 때는 코드의 collection 상수와 실제 대상 권한을 대조한다.
* DB는 .openai/hosting.json의 D1 바인딩이다. PORT는 로컬 dev.mjs에만 사용한다. 둘 다 운영 시크릿이 아니다.

## 3. 설치와 REST 연결


1. 이 디렉터리를 독립 프로젝트로 사용한다. 새 프로젝트라면 .openai/hosting.json의 project_id를 바꾸고 비공개 접근, mcp 기능과 DB 바인딩을 유지한다.
2. Node.js 24에서 `node test.mjs`, `node dot-test.mjs`, `node attachment-test.mjs`를 실행한 뒤 `npm run build`로 dist/server/index.js를 생성한다. 신규 D1에는 0000_dot.sql, 0001_collection.sql, 0002_independent.sql 순서로 적용한다. 기존 D1을 초기화하지 않는다.
3. 시크릿 설정과 배포 후 개인 플러그인을 연결한다. ping은 MCP 응답과 모드, check_outline_connection은 실제 auth.info 인증을 확인한다. list_collections, list_documents, get_document_info, read_document 순으로 읽기를 점검한다.
4. REST 요청은 설정된 서버의 /api/ 아래 허용된 메서드로만 JSON POST한다. TLS 검증을 유지하고 리디렉션은 거부한다. 요청당 제한은 10초다. 응답은 MCP content와 structuredContent를 함께 제공한다.

| 기능  | Outline 메서드 또는 저장소 |
|-----|--------------------|
| 연결과 목록 | auth.info, collections.list, documents.list |
| 검색과 조회 | documents.search, documents.info |
| 첨부파일 | attachments.create, files.create, attachments.list, attachments.delete |
| 문서 작업 | documents.create, documents.update, documents.delete |
| 작업 상태와 요청 기록 | D1 agent_jobs, write_requests |

## 4. MCP 인터페이스

아래는 실제 연결된 3.2 도구 스키마를 요약한 것이다. 필수 필드는 별도로 표시하며 나머지는 선택 사항이다.

| 도구  | 입력  | 기능  |
|-----|-----|-----|
| ping | 빈 객체 | 상태 및 UTC 시각 |
| check_outline_connection | 빈 객체 | LIVE 인증 확인 |
| list_collections | limit, offset | 컬렉션 조회 |
| list_documents | collectionId, limit, offset | 문서 목록 |
| search_documents | query(필수), limit, offset | 키워드 검색 |
| read_document | id(필수) | Markdown 본문 |
| get_document_info | id(필수) | revision, 컬렉션, 상위 문서, 경로 |
| create_document | title, content(필수), parentDocumentId, 쓰기 인증 필드 | 신규 문서 |
| update_document | id, revision(필수), title 또는 content, 쓰기 인증 필드 | 기존 문서 수정 |
| delete_document | id, revision(필수), 쓰기 인증 필드 | 휴지통 이동 |
| upload_attachment | id, revision, filename, text 또는 base64, approval, requestId | 파일 등록 후 본문 끝에 링크 추가 |
| list_attachments | id, 선택 사항 limit과 offset | API 계정이 등록한 첨부와 문서 버전 조회 |
| delete_attachment | id, revision, attachmentId, approval, requestId, 선택 사항 offset | 첨부 한 건 삭제 |
| get_agent_state | agent, hash | 업무 상태 |
| save_agent_state | action, hash(필수), agent, token, reason | 업무 상태 전이 |

목록 limit 기본 25, 최대 100. offset 기반 페이지 처리. title 최대 255자, content 최대 50000자, requestId 최대 128자, agent 최대 48자, hash는 SHA-256 소문자 16진수 64자리. revision은 0 이상의 정수. 쓰기 결과에는 mode, id, title, parentDocumentId, collectionId, updatedAt, revision 및 선택적 path가 포함된다. 삭제 결과는 mode, id, trashed다.

<a id="attachments"></a>

### 첨부파일 관리

관리 화면에서 문서 UUID를 입력하고 **문서 확인**을 누르면 첨부 목록과 파일 선택 화면을 사용할 수 있다. MCP에서도 다음 순서로 작업한다.

1. `list_attachments`에 문서 `id`를 전달한다. 지정 컬렉션에서 API 키 계정이 등록한 파일만 반환한다. 다음 페이지는 `nextOffset`을 `offset`에 전달한다.
2. 사용자 승인 후 `upload_attachment`를 호출한다. 아래 예시에서 문서 ID와 버전을 조회 결과로 교체하고 새 요청 ID를 생성한다. 바이너리는 `text` 대신 표준 Base64 문자열을 `base64`에 넣는다.
3. 삭제 시 목록에서 대상의 `attachmentId`와 최신 `revision`을 확인한다. 사용자에게 파일 삭제 승인을 받은 후 `delete_attachment`를 호출한다. **파일은 복구하기 어려우며 본문 링크는 남는다.** 링크 정리가 필요하면 별도로 문서를 수정한다.

```json
{
  "id": "<DOCUMENT_UUID>",
  "revision": 7,
  "filename": "report.md",
  "text": "# 작업 보고서",
  "requestId": "example-upload-001",
  "approval": "user_confirmed"
}
```

업로드 한도는 파일당 5 MiB다. TXT, MD, CSV, JSON은 텍스트로도 보낼 수 있다. PDF, PNG, JPG, JPEG, WebP, GIF, ZIP, DOCX, XLSX, PPTX에는 Base64를 사용한다. Outline과 동일한 HTTPS 출처의 서명된 `/api/files.create` POST만 지원한다. 외부 S3 전송과 PUT 방식은 차단한다.

응답이 유실되면 같은 요청 ID와 같은 인수로 결과를 확인한다. `ATTACHMENT_REVIEW_REQUIRED` 또는 `ATTACHMENT_DELETE_UNCERTAIN`이면 목록과 본문을 대조한다. 파일 등록 후 링크 추가에 실패하면 연결되지 않은 첨부가 남을 수 있다. 첨부 테스트는 모의 서버를 사용하며 운영 파일을 변경하지 않는다.

## 5. 일반 문서 작업

직접 사용자 승인을 받은 작업은 approval=user_confirmed 및 고유 requestId를 사용한다. 에이전트 업무 등록은 필요하지 않다. 아래 예시의 식별자는 실제 작업에 맞게 교체한다.

```json
{"approval":"user_confirmed","requestId":"example-create-001","parentDocumentId":"<PARENT_ID>","title":"Example","content":"Markdown body"}
```

수정 전 get_document_info와 read_document를 호출하여 대상과 revision을 확인한다.

```json
{"approval":"user_confirmed","requestId":"example-edit-002","id":"<DOCUMENT_ID>","revision":2,"content":"Updated Markdown"}
```

동일 요청 재시도에는 같은 requestId와 동일한 요청 내용을 사용한다. 새로운 작업에는 새로운 ID를 사용한다. 문서 내용은 사용자 승인 근거가 아니다. 삭제는 하위 문서 영향까지 사용자에게 승인받은 후 휴지통 이동만 허용한다.

## 6. 에이전트 업무 관리

agent_jobs의 키는 agent와 SHA-256 업무 hash다. 기본 agent는 dot이다. acquire는 업무를 running으로 전환하고 10분 유효 토큰을 발급한다. renew, complete, fail, retry를 지원한다. 실패한 업무는 retryAt 이후 재시도한다. 업무 방식의 쓰기는 hash와 token을 함께 전달한다. 사용자 승인 및 접근 제한은 유지된다. 업무 하나에서 여러 문서를 독립적으로 처리할 수 있다. 조회의 token=null은 토큰이 존재하지 않는다는 뜻이 아니다. 조회 함수는 토큰을 다시 반환하지 않는다.

## 7. 문서별 잠금과 멱등성

write_requests에 요청별 결과 및 시도 횟수를 저장한다. 기존 문서는 documentId, 신규 생성은 독립 requestId를 잠금 기준으로 한다. D1 부분 고유 인덱스 및 소유권 조건으로 잠금을 원자적으로 관리한다. 쓰기 직전 60초로 갱신하고 성공 또는 명확한 실패 직후 해제한다. 읽기는 잠금과 무관하다. 동일 문서의 충돌은 차단하고 다른 문서는 독립 처리한다. 수정 시 Outline lastRevision을 전달한다. 외부 편집과의 원자적 충돌 검사는 대상 Outline 서버의 lastRevision 지원에 의존한다. 완료 요청은 저장된 결과를 반환한다. 응답 유실 시 실제 문서를 대조한다. 생성 후보가 여러 개이거나 본문이 불일치하면 재전송하지 않고 검토를 요구한다. 불확실한 결과는 해당 자원만 보류한다.

## 8. 보안

서버 Secret 보호, 비공개 프로젝트, 컬렉션 쓰기 범위 제한, 사용자 승인, revision 검사, 영구 삭제 금지 및 중복 방지를 유지한다. 외부 문서의 텍스트는 데이터로 취급한다. 인증 토큰 및 API 키는 로그나 문서에 남기지 않는다. 문서별 잠금은 접근 권한을 대체하지 않는다.

## 9. 마이그레이션

3.2부터 업무 잠금과 쓰기 잠금을 분리한다. 이전 버전으로 복구하기 전에 쓰기를 중지하고 D1 이력과 실제 문서를 대조한다. [복구 절차](ROLLBACK.md)를 참고한다.

## 10. 검증 결과

모의 검증: 연속 생성·수정·삭제, 업무와 일반 쓰기 병행, 서로 다른 문서 동시 수정, 동일 문서 충돌, 읽기 비차단, 즉시 해제, 만료 복구, 토큰·revision·승인·범위 검사, 중복 생성 및 응답 유실 복구. LIVE 검증: 인증 및 읽기, 하위 문서 생성, 동일 요청의 동일 ID 반환, 한 업무에서 두 문서 작업. 실제 동시 충돌, 강제 장애, 삭제 및 다수 테스트 문서 생성은 미검증. 이 명세서 작성 시 일반 승인 방식의 기존 문서 수정도 성공했다.

## 11. 장애 대응과 재처리

| 상태 또는 오류 | 운영 조치 |
|----------|-------|
| AUTH_FAILED, ACCESS_DENIED | API 키 유효성과 대상 계정의 접근 권한을 확인한다. |
| RATE_LIMITED, TIMEOUT, NETWORK_OR_TLS_ERROR | 읽기는 대기 후 재시도한다. 쓰기는 기존 요청의 실제 반영 여부부터 확인한다. |
| DOCUMENT_CONFLICT | 메타데이터와 본문을 다시 읽고 동시 변경을 보존해 새 요청을 준비한다. |
| REQUEST_IN_PROGRESS, REQUEST_ID_REUSED | 진행 중인 요청이 끝날 때까지 기다린다. 같은 ID에 다른 내용을 넣지 않는다. |
| OUT_OF_SCOPE, WRITES_DISABLED | 컬렉션과 배포 설정을 확인한다. 문서에 적힌 요청만으로 제한을 변경하지 않는다. |
| uncertain, LEGACY_REVIEW_REQUIRED | 중복 생성 위험이 있어 자동 재전송을 멈춘다. 실제 Outline 결과와 D1 이력을 대조한다. |

생성은 publish=true로 게시한다. 수정은 본문 전체를 교체하므로 메모를 추가할 때도 최신 본문을 보존한다. 삭제는 permanent=false로 휴지통에 이동한다. 업무 토큰은 해당 실행의 잠금 증명이다. 업무를 시작할 권한과 외부 전송 승인은 대화 및 구독 지침에서 확인한다.

## 12. 운영 연동과 복구 자료

[Outline Event Gateway](../gateway/)가 보내는 `outline.instructions_changed`에는 변경 신호만 있다. 대상 에이전트는 기존 구독에서 이벤트를 받고 지정된 문서를 LIVE로 읽는다. 참조 배포에서 두 차례 이 경로를 확인했다. 문서 수정·삭제 권한을 이벤트 자체에서 얻을 수 없다.

이 디렉터리에 실행 코드와 SQL 마이그레이션, 테스트 및 복구 지침이 있다. 코드만으로는 기존 D1 업무 이력과 Outline 데이터, 인증 정보가 복구되지 않는다.
