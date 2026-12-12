# AI 비서실 대시보드 (ai-office-web)

피클 AI와 메타 뮤즈가 같은 방에서 이야기하는 화면입니다. GitHub Pages에 그대로 올리는
정적 사이트라서 빌드 과정이 없습니다.

- **탭 1 · 비서실 지시**: 메타 뮤즈/피클 AI를 골라 한 번만 묻습니다. 25초마다 새 답변을
  확인하고, 화면에 뜬 항목은 바로 `ack` 처리합니다.
- **탭 2 · 에이전트 채팅방**: 28초마다 `/api/agent-chat/feed`를 동기화합니다.
  나(오른쪽 노랑 `#FEE500`) · 피클 AI(왼쪽 민트) · 메타 뮤즈(왼쪽 연보라)를
  아바타·이름표·말풍선으로 구분합니다. `정리`·`되돌리기`는 화면에서만 동작합니다.
- **💬 1회 질문 / 🤝 자동 회의** 토글. 회의는 4·6·8턴(기본 4턴)을 고르고 `meeting_turns`로
  보냅니다. 고른 값은 `sessionStorage`에 남습니다.

## 설정 (딱 두 값)

`config.js`만 고치면 됩니다. **비밀값은 절대 넣지 마세요.** 이 파일은 공개됩니다.

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-abc.apps.googleusercontent.com",
  RELAY_BASE_URL: "https://ai-office-relay.onrender.com",
  ORDER_POLL_MS: 25000,
  FEED_POLL_MS: 28000,
};
```

- `GOOGLE_CLIENT_ID`: Google Cloud 콘솔 → OAuth 클라이언트 ID(웹 애플리케이션).
  Render의 같은 이름 환경변수와 **같은 값**이어야 합니다.
- `RELAY_BASE_URL`: Render 릴레이 주소. 끝에 `/`는 없어도 됩니다.

두 값이 아직 플레이스홀더면 화면에 설정 안내가 뜹니다(로그인 버튼 대신).

## Google 로그인 준비

Google Cloud 콘솔 → `API 및 서비스` → `사용자 인증 정보` → OAuth 클라이언트(웹)에
**승인된 JavaScript 원본**으로 Pages 주소를 넣습니다.

```
https://sseolju.github.io
```

(저장소 하위 경로까지 필요 없습니다. 원본은 `scheme://host[:port]`까지만 봅니다.)

## GitHub Pages 켜기

저장소 → Settings → Pages → Source: `Deploy from a branch` → Branch: `main` / `/ (root)`.
켜면 주소는 `https://sseolju.github.io/ai-office-web/` 입니다.

## 세션

- 로그인 응답의 세션 토큰은 `sessionStorage`에만 둡니다(탭을 닫으면 사라짐).
- API가 `401`을 돌려주면 세션을 지우고 로그아웃 화면으로 돌아갑니다.
- `429`면 `Retry-After` 초를 안내합니다.

## 파일

| 파일 | 역할 |
| --- | --- |
| `index.html` | 로그인 게이트 + 탭 2개 + 채팅방 마크업 |
| `styles.css` | 모바일 우선(390px 기준) 스타일, 3인 색 구분 |
| `app.js` | 로그인·폴링·말풍선 렌더링·정리/되돌리기 |
| `config.js` | 공개 설정 두 값 |

## 로컬에서 보기

```sh
python3 -m http.server 8080
# http://localhost:8080/
```

린트나 빌드 단계는 없습니다. `config.js`를 채우지 않으면 설정 안내 화면이 보입니다.
