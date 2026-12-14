const cfg = window.AI_OFFICE_CONFIG || {};
const RELAY_URL = (cfg.RELAY_URL || "").replace(/\/$/, "");
const GOOGLE_CLIENT_ID = cfg.GOOGLE_CLIENT_ID || "";

const SESSION_TOKEN_KEY = "ai_office_session_token";
const SESSION_EMAIL_KEY = "ai_office_user_email";
const SESSION_MODE_KEY = "ai_office_mode";
const SESSION_TURNS_KEY = "ai_office_turns";
const SESSION_HIDDEN_BEFORE_KEY = "ai_office_hidden_before";

let directiveTarget = "pickle";
let directiveTimer = null;
let roomTimer = null;

// Elements
const loginScreen = document.getElementById("login-screen");
const appScreen = document.getElementById("app-screen");
const loginError = document.getElementById("login-error");
const userEmailBadge = document.getElementById("user-email-badge");

function getToken() {
  return sessionStorage.getItem(SESSION_TOKEN_KEY);
}

function showLogin(msg = "") {
  sessionStorage.removeItem(SESSION_TOKEN_KEY);
  sessionStorage.removeItem(SESSION_EMAIL_KEY);
  clearInterval(directiveTimer);
  clearInterval(roomTimer);
  appScreen.classList.add("hidden");
  loginScreen.classList.remove("hidden");
  if (msg) {
    loginError.textContent = msg;
    loginError.classList.remove("hidden");
  } else {
    loginError.classList.add("hidden");
  }
}

function showApp() {
  loginScreen.classList.add("hidden");
  appScreen.classList.remove("hidden");
  userEmailBadge.textContent = sessionStorage.getItem(SESSION_EMAIL_KEY) || "";
  initComposerState();
  startPolling();
}

async function apiFetch(path, options = {}) {
  const token = getToken();
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {})
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  const res = await fetch(`${RELAY_URL}${path}`, { ...options, headers });
  if (res.status === 401) {
    showLogin("세션이 만료되었습니다. 다시 로그인해 주세요.");
    throw new Error("Unauthorized");
  }
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(errText || `HTTP ${res.status}`);
  }
  return res.json();
}

// Google Sign-In Callback
window.handleGoogleCredentialResponse = async function (response) {
  try {
    const res = await fetch(`${RELAY_URL}/api/auth/google`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: response.credential })
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || "로그인 권한이 없습니다.");
    }
    sessionStorage.setItem(SESSION_TOKEN_KEY, data.token);
    sessionStorage.setItem(SESSION_EMAIL_KEY, data.email);
    showApp();
  } catch (err) {
    showLogin(err.message);
  }
};

function initGoogleButton() {
  const gLoad = document.getElementById("g_id_onload");
  gLoad.setAttribute("data-client_id", GOOGLE_CLIENT_ID);
  if (window.google && window.google.accounts) {
    window.google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: window.handleGoogleCredentialResponse
    });
    window.google.accounts.id.renderButton(
      document.getElementById("google-btn-container"),
      { theme: "outline", size: "large", width: 260 }
    );
  } else {
    setTimeout(initGoogleButton, 300);
  }
}

// Tabs
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
  });
});

document.getElementById("logout-btn").addEventListener("click", () => showLogin());

// Tab 1: Directive
document.querySelectorAll("#directive-target-group .pill").forEach((pill) => {
  pill.addEventListener("click", () => {
    document.querySelectorAll("#directive-target-group .pill").forEach((p) => p.classList.remove("active"));
    pill.classList.add("active");
    directiveTarget = pill.dataset.target;
  });
});

document.getElementById("directive-send-btn").addEventListener("click", async () => {
  const input = document.getElementById("directive-input");
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  try {
    await apiFetch("/api/muse-chat/send", {
      method: "POST",
      body: JSON.stringify({ message: text, target: directiveTarget, meeting_turns: 1 })
    });
    await loadDirectives();
  } catch (e) {
    console.error(e);
  }
});

document.getElementById("directive-refresh-btn").addEventListener("click", loadDirectives);

async function loadDirectives() {
  try {
    const items = await apiFetch("/api/agent-chat/feed");
    const singleItems = items.filter((it) => !it.meeting_id || it.max_turns <= 1);
    const listEl = document.getElementById("directive-list");
    listEl.innerHTML = "";

    const unackedIds = [];
    singleItems.slice().reverse().forEach((it) => {
      if (it.status === "done" && !it.acked) {
        unackedIds.push(it.id);
      }
      const card = document.createElement("div");
      card.className = "directive-card";
      const targetLabel = it.source === "pickle" ? "🥒 피클 AI" : "🔮 메타 뮤즈";
      const statusLabel = it.status === "done" ? "완료" : "대기 중";
      card.innerHTML = `
        <div class="directive-meta">
          <span>${targetLabel} · ${statusLabel}</span>
          <span>${new Date(it.created_at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}</span>
        </div>
        <div class="directive-q"></div>
        ${it.reply ? '<div class="directive-a"></div>' : ""}
      `;
      card.querySelector(".directive-q").textContent = it.message;
      if (it.reply) {
        card.querySelector(".directive-a").textContent = it.reply;
      }
      listEl.appendChild(card);
    });

    if (unackedIds.length > 0) {
      await apiFetch("/api/muse-chat/ack", {
        method: "POST",
        body: JSON.stringify({ ids: unackedIds })
      });
    }
  } catch (e) {
    console.error(e);
  }
}

// Tab 2: Chatroom
function initComposerState() {
  const mode = sessionStorage.getItem(SESSION_MODE_KEY) || "single";
  const turns = sessionStorage.getItem(SESSION_TURNS_KEY) || "4";
  setModeUI(mode, parseInt(turns, 10));
}

function setModeUI(mode, turns) {
  sessionStorage.setItem(SESSION_MODE_KEY, mode);
  sessionStorage.setItem(SESSION_TURNS_KEY, String(turns));

  document.querySelectorAll("#mode-toggle-group .pill").forEach((p) => {
    p.classList.toggle("active", p.dataset.mode === mode);
  });

  const turnsGroup = document.getElementById("turns-pill-group");
  const hint = document.getElementById("composer-hint");
  const input = document.getElementById("room-input");

  if (mode === "meeting") {
    turnsGroup.classList.remove("hidden");
    document.querySelectorAll(".turn-pill").forEach((tp) => {
      tp.classList.toggle("active", parseInt(tp.dataset.turns, 10) === turns);
    });
    hint.textContent = `뮤즈와 피클이 번갈아 ${turns}턴 자동 회의를 진행합니다.`;
    input.placeholder = `자동 회의(${turns}턴) 주제를 입력하세요...`;
  } else {
    turnsGroup.classList.add("hidden");
    hint.textContent = "피클 AI에게 1회 질문을 보냅니다.";
    input.placeholder = "피클 AI에게 보낼 1회 질문을 입력하세요...";
  }
}

document.querySelectorAll("#mode-toggle-group .pill").forEach((pill) => {
  pill.addEventListener("click", () => {
    const turns = parseInt(sessionStorage.getItem(SESSION_TURNS_KEY) || "4", 10);
    setModeUI(pill.dataset.mode, turns);
  });
});

document.querySelectorAll(".turn-pill").forEach((tp) => {
  tp.addEventListener("click", () => {
    setModeUI("meeting", parseInt(tp.dataset.turns, 10));
  });
});

document.getElementById("room-send-btn").addEventListener("click", async () => {
  const input = document.getElementById("room-input");
  const text = input.value.trim();
  if (!text) return;
  input.value = "";

  const mode = sessionStorage.getItem(SESSION_MODE_KEY) || "single";
  const turns = mode === "meeting" ? parseInt(sessionStorage.getItem(SESSION_TURNS_KEY) || "4", 10) : 1;

  try {
    await apiFetch("/api/muse-chat/send", {
      method: "POST",
      body: JSON.stringify({ message: text, target: "pickle", meeting_turns: turns })
    });
    await loadRoomFeed();
  } catch (e) {
    console.error(e);
  }
});

// Screen-only Clear & Restore
document.getElementById("room-clear-view-btn").addEventListener("click", () => {
  sessionStorage.setItem(SESSION_HIDDEN_BEFORE_KEY, new Date().toISOString());
  document.getElementById("room-restore-view-btn").classList.remove("hidden");
  loadRoomFeed();
});

document.getElementById("room-restore-view-btn").addEventListener("click", () => {
  sessionStorage.removeItem(SESSION_HIDDEN_BEFORE_KEY);
  document.getElementById("room-restore-view-btn").classList.add("hidden");
  loadRoomFeed();
});

function stripMeetingPrefix(text) {
  return text.replace(/^\[자동 회의\s+\d+\/\d+\]\s*[^\n]*\n+/, "");
}

function appendMessageBubble(container, role, name, text, badgeText = "") {
  const row = document.createElement("div");
  row.className = `msg-row ${role === "user" ? "user" : "ai"}`;

  const avatar = document.createElement("div");
  avatar.className = `avatar ${role}`;
  avatar.textContent = role === "user" ? "나" : role === "pickle" ? "피" : "뮤";

  const body = document.createElement("div");
  body.className = "msg-body";

  const sender = document.createElement("div");
  sender.className = "sender-line";
  const nameSpan = document.createElement("span");
  nameSpan.textContent = name;
  sender.appendChild(nameSpan);

  if (badgeText) {
    const b = document.createElement("span");
    b.className = "turn-badge";
    b.textContent = badgeText;
    sender.appendChild(b);
  }

  const bubble = document.createElement("div");
  bubble.className = `bubble ${role}`;
  bubble.textContent = text;

  body.appendChild(sender);
  body.appendChild(bubble);
  row.appendChild(avatar);
  row.appendChild(body);
  container.appendChild(row);
}

async function loadRoomFeed() {
  try {
    const items = await apiFetch("/api/agent-chat/feed");
    const hiddenBefore = sessionStorage.getItem(SESSION_HIDDEN_BEFORE_KEY);
    if (hiddenBefore) {
      document.getElementById("room-restore-view-btn").classList.remove("hidden");
    }

    const visibleItems = hiddenBefore
      ? items.filter((it) => it.created_at > hiddenBefore)
      : items;

    const feedEl = document.getElementById("chat-feed");
    feedEl.innerHTML = "";

    let hasPending = false;
    visibleItems.forEach((it) => {
      if (it.status === "pending") hasPending = true;

      const isMeeting = it.meeting_id && it.max_turns > 1;
      const badge = isMeeting ? `회의 ${it.turn_index}/${it.max_turns}` : "";

      if (!isMeeting || it.turn_index === 1) {
        // Turn 1 or single message: show user bubble without "[자동 회의 n/m] 주제" header
        const cleanText = isMeeting ? stripMeetingPrefix(it.message) : it.message;
        appendMessageBubble(feedEl, "user", "나", cleanText, badge);
      } else {
        // Turn 2+: compact center relay badge
        const relayBadge = document.createElement("div");
        relayBadge.className = "relay-badge";
        const targetName = it.source === "pickle" ? "피클 AI" : "메타 뮤즈";
        relayBadge.textContent = `🤝 회의 ${it.turn_index}/${it.max_turns} · ${targetName}에게 전달 중`;
        feedEl.appendChild(relayBadge);
      }

      if (it.status === "done" && it.reply) {
        const aiRole = it.source === "pickle" ? "pickle" : "muse";
        const aiName = aiRole === "pickle" ? "피클 AI" : "메타 뮤즈";
        appendMessageBubble(feedEl, aiRole, aiName, it.reply, badge);
      }
    });

    const statusEl = document.getElementById("room-status");
    statusEl.textContent = hasPending ? "다음 답변을 기다려요" : "28초마다 피드 동기화 중";
    feedEl.scrollTop = feedEl.scrollHeight;
  } catch (e) {
    console.error(e);
  }
}

function startPolling() {
  loadDirectives();
  loadRoomFeed();
  clearInterval(directiveTimer);
  clearInterval(roomTimer);
  directiveTimer = setInterval(loadDirectives, 25000);
  roomTimer = setInterval(loadRoomFeed, 28000);
}

// Init on load
window.addEventListener("DOMContentLoaded", () => {
  initGoogleButton();
  if (getToken()) {
    showApp();
  }
});
