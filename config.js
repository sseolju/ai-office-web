// AI 비서실 대시보드 — 공개 값만 여기에 둡니다.
// 절대 넣지 말 것: RELAY_SHARED_KEY, GITHUB_TOKEN, 세션 키 등 비밀값.
// 이 파일은 GitHub Pages에 그대로 공개됩니다.
window.AI_OFFICE_CONFIG = {
  // ① Google OAuth 클라이언트 ID (Render의 GOOGLE_CLIENT_ID와 같은 값)
  GOOGLE_CLIENT_ID: "YOUR_GOOGLE_CLIENT_ID.apps.googleusercontent.com",

  // ② Render 릴레이 주소 (끝에 / 없이)
  RELAY_BASE_URL: "https://YOUR-RELAY-SERVICE.onrender.com",

  // 폴링 주기(ms) — 명세 기본값 그대로
  ORDER_POLL_MS: 25000,
  FEED_POLL_MS: 28000,
};
