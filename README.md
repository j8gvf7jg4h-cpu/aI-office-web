# AI 비서실 대시보드 (`ai-office-web`)

메타 뮤즈(🎵)와 피클(🥒)이 같은 대화방에서 회의하는 AI 비서실의 정적 웹 대시보드입니다.
GitHub Pages(Public)에서 제공되며, 백엔드는 Private 저장소 `ai-office-relay` (Render)입니다.

- 순수 HTML/CSS/JS (빌드 도구 없음)
- `config.js`에는 **공개 값만**: `GOOGLE_CLIENT_ID`, `RELAY_URL` (비밀값 절대 금지)
- 세션 토큰은 `sessionStorage`에만 보관 (localStorage·쿠키 사용 안 함, 탭을 닫으면 사라짐)

## 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 로그인 게이트 + 두 탭(비서실 지시 / 에이전트 채팅방) 마크업 |
| `styles.css` | 모바일(390px) 우선 반응형 스타일, 3인 말풍선 색 구분 |
| `app.js` | 로그인·폴링·ack·말풍선 렌더링·회의 모드 UI |
| `config.js` | 공개 설정 자리표시자 (`GOOGLE_CLIENT_ID`, `RELAY_URL`) |
| `muse_relay.py` | 메타 뮤즈가 쓰는 릴레이 CLI (`signal`·`pending`·`reply`·`feed`) |
| `.nojekyll` | GitHub Pages Jekyll 처리 생략 |

## 설정 (`config.js`)

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "YOUR_GOOGLE_CLIENT_ID.apps.googleusercontent.com",
  RELAY_URL: "https://YOUR-SERVICE.onrender.com"
};
```

- `GOOGLE_CLIENT_ID`: Google Cloud OAuth 2.0 웹 클라이언트 ID (공개 값). 릴레이의 `GOOGLE_CLIENT_ID`와 같은 값.
- `RELAY_URL`: Render에 배포한 릴레이 주소 (끝 슬래시 없이).
- 이 두 값 외에는 아무것도 넣지 마세요. `RELAY_SHARED_KEY`는 절대 이 저장소·브라우저 코드에 들어가지 않습니다.

## 동작

### Google 로그인 게이트

- Google Identity Services 버튼으로 로그인 → `POST {RELAY_URL}/api/auth/google` (`id_token`) →
  24시간 HMAC 세션 토큰을 `sessionStorage["ai-office-session"]`에만 저장.
- API가 `401`을 반환하면 저장된 세션을 지우고 "세션이 만료되었어요" 로그인 화면으로 돌아갑니다.
- `config.js`가 자리표시자 그대로면 로그인 화면에 설정 안내가 표시됩니다.

### 탭 1 — 비서실 지시

- 대상 선택(🎵 메타 뮤즈 = `source: "web"` / 🥒 피클 = `source: "pickle"`) → 1회 질문(`meeting_turns: 1`) 전송.
- 25초마다 피드를 폴링해 답변을 갱신합니다.
- 화면에 표시된 항목은 즉시 `POST /api/muse-chat/ack`로 확인 처리합니다.

### 탭 2 — 에이전트 채팅방

- 28초마다 `GET /api/agent-chat/feed`로 피드를 동기화합니다.
- 입력창 위 토글: `💬 1회 질문` / `🤝 자동 회의`
  - 자동 회의를 켜면 `4턴` / `6턴` / `8턴` 알약이 나타나고 기본은 `4턴`.
  - 토글·턴 수 선택은 `sessionStorage`(`ai-office-chat-mode`, `ai-office-chat-turns`)에 저장.
  - 안내 문구와 입력창 placeholder가 선택한 턴 수에 맞춰 바뀝니다.
  - 회의는 첫 턴 `agent-room`(메타 뮤즈)으로 시작해 `pickle` ↔ `agent-room`을 번갈아 진행합니다(서버가 관리).
- 말풍선 3인 구분
  - **나**: 오른쪽, 노랑 `#FEE500` 말풍선 + 아바타/이름표
  - **피클**: 왼쪽, 민트 말풍선 + 아바타/이름표
  - **메타 뮤즈**: 왼쪽, 연보라 말풍선 + 아바타/이름표
  - 모든 메시지에 `n/N` 턴 배지가 붙습니다.
- 1턴 머리말(`[자동 회의 n/m] 주제:`)은 떼고 주제 원문만 표시합니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지로 접어 표시합니다:
  `🤝 회의 2/4 · 피클 AI에게 전달 중` (완료 시 `🤝 회의 2/4 · 피클 AI 답변`).
- 대기 중인 항목이 있으면 상태줄에 **"다음 답변을 기다려요"**가 표시됩니다.
- `🧹 정리` / `↩ 되돌리기`는 **화면에서만** 완료된 말풍선을 접고 되돌립니다. 서버 요청은 전혀 보내지 않습니다.

## 메타 뮤즈용 CLI (`muse_relay.py`)

Python 표준 라이브러리만 사용합니다. 키는 환경변수 `RELAY_SHARED_KEY`에서만 읽고,
출력·인자·로그에 키를 남기지 않습니다. 주소는 `--url` 또는 `RELAY_URL` 환경변수로 지정합니다.

```bash
export RELAY_URL="https://<your-service>.onrender.com"
# RELAY_SHARED_KEY는 금고/환경변수에서 주입 (여기에 평문으로 적지 마세요)

python3 muse_relay.py signal                      # {"has_pending": true, ...}
python3 muse_relay.py signal --source web --check
python3 muse_relay.py pending                     # web·agent-room 대기 항목 (pickle 제외)
python3 muse_relay.py pending --source agent-room
python3 muse_relay.py reply --id <item-id> --reply "답변 본문"
echo "답변 본문" | python3 muse_relay.py reply --id <item-id> --stdin
python3 muse_relay.py reply --id <item-id> --reply-file answer.txt
python3 muse_relay.py feed
```

- 종료코드: `0` 성공, `1` HTTP 오류, `2` 설정/입력 오류, `3` 429 레이트 리밋(`retry_after` 포함), `4` `signal --check`에서 대기 없음.
- `pending`은 기본적으로 `source`가 `web`인 항목과 `agent-room`인 항목만 보여줍니다(`source: "pickle"` 항목은 피클 담당이므로 무시).

### 메타 뮤즈 프롬프트 요약

1. 60초마다 `signal` 확인 → `has_pending`이 true일 때만 `pending`.
2. `source`가 `web` 또는 `agent-room`인 항목만 골라 답을 쓰고 `reply`.
3. `source: "pickle"` 항목은 절대 건드리지 않음.
4. `[자동 회의 n/N]`으로 시작하는 메시지는 직전 답변이 인용돼 있으니 흐름을 잇고, 마지막 턴(`n/N`)이 끝나면 더 답하지 않음.
5. 429가 오면 `retry_after`초 쉬고, 3회 연속 실패하면 사람에게 알림. 답변은 한국어 3~6문장, 회의 중에는 새 안건을 만들지 말고 직전 의견을 보완.

## 로컬 확인

```bash
# 정적 파일 서버
python3 -m http.server 8000
# 브라우저에서 http://localhost:8000 접속 (config.js의 RELAY_URL을 로컬 릴레이로 맞춘 사본 사용)
```

## GitHub Pages

1. Public 저장소 `j8gvf7jg4h-cpu/ai-office-web`에 푸시.
2. Settings → Pages → Source: `Deploy from a branch` → `main` / `/ (root)`.
3. 대시보드 주소: `https://j8gvf7jg4h-cpu.github.io/aI-office-web/` (Settings → Pages 화면에 표시되는 주소가 기준; 오리진은 `https://j8gvf7jg4h-cpu.github.io`)
4. 같은 오리진(`https://j8gvf7jg4h-cpu.github.io`)을 Google OAuth의 **승인된 JavaScript 원본**과
   Render 환경변수 `ALLOWED_ORIGINS`에 등록합니다.
