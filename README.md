# Outline MCP

자체 호스팅한 Outline Wiki를 AI 에이전트와 연결하는 두 개의 ChatGPT Sites 프로젝트입니다. 문서 조회와 관리만 필요하면 Bridge만 배포할 수 있습니다.

| 프로젝트 | 담당 기능 | 접근 설정 |
|---|---|---|
| [Outline Agent Bridge](bridge/) | REST API를 통한 조회, 승인된 문서 작업, [첨부파일 관리](bridge/#attachments), 업무 상태와 잠금 관리 | 비공개 |
| [Outline Event Gateway](gateway/) | 서명된 웹훅 검증, 30초 대기, 최신 본문 비교와 MCP Events 전송 | 외부 웹훅 수신 허용, 관리와 구독은 소유자 전용 |

## 시작하기

1. Node.js 24에서 아래 테스트를 실행합니다. 실제 Outline 계정은 필요하지 않습니다.
2. 필요한 디렉터리를 각각 별도의 Sites 프로젝트로 배포합니다. 각 `.openai/hosting.json`의 프로젝트 ID와 각 README에 명시된 예시 설정을 교체합니다. D1 데이터베이스와 서버 시크릿은 프로젝트별로 관리합니다.
3. Bridge에서 `ping`과 `check_outline_connection`을 확인하고 지정한 문서를 읽습니다.
4. 자동 호출이 필요하면 Gateway에 Outline 웹훅을 연결하고 에이전트 대화에서 `outline.instructions_changed`를 한 번 구독합니다.

```sh
(cd bridge && node test.mjs && node dot-test.mjs && node attachment-test.mjs && npm run build)
(cd gateway && node test.mjs && npm run build)
```

## 권한과 운영 범위

Gateway는 배포당 문서 하나를 감시하고 소유자당 활성 구독 하나를 지원합니다. 이벤트에는 변경 신호만 담깁니다. 에이전트는 Bridge로 본문을 다시 읽고 사전에 승인된 범위에서만 작업해야 합니다. 이벤트 수신이나 문서 내용 자체가 쓰기 권한을 부여하지 않습니다.

실제 API 키, 콜백 서명 키, 업무 토큰 및 데이터베이스 백업을 저장소에 커밋하지 마세요. Bridge는 쓰기 대상 컬렉션을 코드에서 제한합니다. 처음 연결할 때는 `DOT_WRITE_COLLECTION=off`로 쓰기를 차단하고 읽기부터 점검할 수 있습니다.
