/*
 * AI 비서실 대시보드 공개 설정 (PUBLIC values only — 비밀값 절대 금지).
 *
 * 1) GOOGLE_CLIENT_ID: Google Cloud OAuth 2.0 웹 클라이언트 ID (공개 값).
 *    Render 릴레이의 GOOGLE_CLIENT_ID 환경변수와 같은 값이어야 합니다.
 * 2) RELAY_URL: Render에 배포된 ai-office-relay 주소 (끝에 슬래시 없이).
 *
 * 이 파일에는 API 키·비밀번호·RELAY_SHARED_KEY 같은 비밀값을 넣지 마세요.
 * 모든 브라우저 사용자가 그대로 볼 수 있는 파일입니다.
 */
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "YOUR_GOOGLE_CLIENT_ID.apps.googleusercontent.com",
  RELAY_URL: "https://YOUR-SERVICE.onrender.com"
};
