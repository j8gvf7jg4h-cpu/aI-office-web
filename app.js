/* AI 비서실 대시보드 — 프론트엔드 로직 (의존성 없음, 비밀값 없음) */
(function () {
  'use strict';

  var CONFIG = window.AI_OFFICE_CONFIG || {};
  var SESSION_KEY = 'ai-office-session';
  var MODE_KEY = 'ai-office-chat-mode';
  var TURNS_KEY = 'ai-office-chat-turns';
  var INSTRUCTION_POLL_MS = 25000; // 비서실 지시: 25초 폴링
  var CHAT_POLL_MS = 28000;        // 에이전트 채팅방: 28초마다 피드 동기화

  var AGENTS = {
    me: { key: 'me', name: '나', avatar: '🙂', side: 'right' },
    pickle: { key: 'pickle', name: '피클', avatar: '🥒', side: 'left' },
    muse: { key: 'muse', name: '메타 뮤즈', avatar: '🎵', side: 'left' }
  };

  var state = {
    session: null,
    tab: 'instructions',
    feed: [],
    ackedIds: {},
    hiddenIds: {},
    lastChatSignature: '',
    instructionTarget: 'muse',
    chatMode: 'single',
    chatTurns: 4,
    timers: { instructions: null, chat: null },
    googleInitialized: false,
    busy: { instruction: false, chat: false },
    refreshing: false,
    refreshQueued: false,
    lastSyncAt: null
  };

  function $(id) { return document.getElementById(id); }

  function relayBase() {
    return String(CONFIG.RELAY_URL || '').trim().replace(/\/+$/, '');
  }

  function isPlaceholder(value) {
    return !value || /YOUR_/i.test(value);
  }

  // ── API ────────────────────────────────────────────────────────
  function ApiError(status, detail, retryAfter) {
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail || '';
    this.retryAfter = retryAfter || null;
  }
  ApiError.prototype = Object.create(Error.prototype);

  function errorMessage(error) {
    if (!(error instanceof ApiError)) {
      return '네트워크 오류가 났어요. 잠시 후 다시 시도해 주세요.';
    }
    if (error.status === 429) {
      var wait = error.retryAfter ? ' (' + error.retryAfter + '초 후)' : '';
      return '요청이 너무 많아요. 잠시 후 다시 시도해 주세요' + wait + '.';
    }
    if (error.status === 0) return '네트워크에 연결하지 못했어요.';
    if (error.status === 422) return '입력 내용을 확인해 주세요.';
    if (error.status === 404) return '항목을 찾을 수 없어요.';
    return '요청을 처리하지 못했어요 (' + error.status + ').';
  }

  function apiFetch(path, options) {
    options = options || {};
    var base = relayBase();
    if (isPlaceholder(base)) {
      return Promise.reject(new ApiError(0, 'relay_not_configured'));
    }
    var token = state.session && state.session.token;
    var headers = Object.assign({ 'Accept': 'application/json' }, options.headers || {});
    if (token) headers['Authorization'] = 'Bearer ' + token;
    var fetchOptions = { method: options.method || 'GET', headers: headers };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      fetchOptions.body = JSON.stringify(options.body);
    }
    return fetch(base + path, fetchOptions).then(function (response) {
      if (response.status === 401) {
        handleSessionExpired('세션이 만료되었어요. 다시 로그인해 주세요.');
        throw new ApiError(401, 'unauthorized');
      }
      if (!response.ok) {
        return response.json().catch(function () { return {}; }).then(function (data) {
          throw new ApiError(
            response.status,
            data && data.detail,
            response.headers.get('Retry-After')
          );
        });
      }
      var type = response.headers.get('content-type') || '';
      if (type.indexOf('application/json') === -1) return null;
      return response.json();
    }, function () {
      throw new ApiError(0, 'network_error');
    });
  }

  // ── 세션 (sessionStorage에만 저장; localStorage/cookie 사용 안 함) ──
  function loadSession() {
    try {
      var raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var data = JSON.parse(raw);
      if (!data || typeof data.token !== 'string' || !data.token) return null;
      return data;
    } catch (error) {
      return null;
    }
  }

  function saveSession(session) {
    state.session = session;
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch (error) { /* ignore */ }
  }

  function clearSession() {
    state.session = null;
    try { sessionStorage.removeItem(SESSION_KEY); } catch (error) { /* ignore */ }
  }

  // ── 로그인 화면 / Google Identity Services ─────────────────────
  function showLoginError(message) {
    var el = $('login-error');
    if (message) {
      el.textContent = message;
      el.hidden = false;
    } else {
      el.textContent = '';
      el.hidden = true;
    }
  }

  function updateConfigWarning() {
    var clientId = String(CONFIG.GOOGLE_CLIENT_ID || '').trim();
    var bad = isPlaceholder(clientId) || isPlaceholder(relayBase());
    $('login-config-warning').hidden = !bad;
  }

  function showLoginView(message) {
    stopTimers();
    $('app-view').hidden = true;
    $('login-view').hidden = false;
    showLoginError(message || '');
    updateConfigWarning();
    initGoogleButton();
  }

  function initGoogleButton() {
    var clientId = String(CONFIG.GOOGLE_CLIENT_ID || '').trim();
    if (isPlaceholder(clientId)) return;
    if (!window.google || !window.google.accounts || !window.google.accounts.id) return;
    var container = $('google-signin');
    if (!state.googleInitialized) {
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: handleGoogleCredential,
        ux_mode: 'popup',
        auto_select: false
      });
      state.googleInitialized = true;
    }
    container.textContent = '';
    try {
      window.google.accounts.id.renderButton(container, {
        theme: 'outline',
        size: 'large',
        text: 'signin_with',
        shape: 'pill',
        locale: 'ko'
      });
    } catch (error) { /* Google 스크립트가 없으면 버튼 없이 안내만 표시 */ }
  }

  window.__aiOfficeOnGoogleLoad = function () {
    initGoogleButton();
  };

  function handleGoogleCredential(response) {
    var credential = response && response.credential;
    if (!credential) {
      showLoginError('Google 로그인 응답이 비어 있어요. 다시 시도해 주세요.');
      return;
    }
    var base = relayBase();
    if (isPlaceholder(base)) {
      showLoginError('config.js에 RELAY_URL을 설정해 주세요.');
      return;
    }
    showLoginError('');
    fetch(base + '/api/auth/google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ id_token: credential })
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (!response.ok) {
          if (response.status === 403) {
            throw new Error('허용된 계정이 아니에요. 등록된 Google 계정으로 로그인해 주세요.');
          }
          if (response.status === 503) {
            throw new Error('릴레이 서버 설정이 아직 끝나지 않았어요. 잠시 후 다시 시도해 주세요.');
          }
          throw new Error('로그인에 실패했어요. 다시 시도해 주세요.');
        }
        if (!data || !data.token) throw new Error('로그인 응답에 세션 토큰이 없어요.');
        saveSession({ token: data.token, email: data.email || '', name: data.name || '' });
        enterApp();
      });
    }).catch(function (error) {
      showLoginError(error && error.message ? error.message : '네트워크 오류로 로그인하지 못했어요.');
    });
  }

  // ── 앱 진입 / 로그아웃 ─────────────────────────────────────────
  function enterApp() {
    $('login-view').hidden = true;
    $('app-view').hidden = false;
    $('user-email').textContent = state.session.email || '';
    restoreChatPreferences();
    applyChatModeUi();
    switchTab('instructions', { silent: true });
    startTimers();
    refreshFeed();
  }

  function restoreChatPreferences() {
    var savedMode = null;
    var savedTurns = 4;
    try {
      savedMode = sessionStorage.getItem(MODE_KEY);
      var parsed = Number(sessionStorage.getItem(TURNS_KEY));
      if (parsed === 4 || parsed === 6 || parsed === 8) savedTurns = parsed;
    } catch (error) { /* ignore */ }
    state.chatMode = savedMode === 'meeting' ? 'meeting' : 'single';
    state.chatTurns = savedTurns;
  }

  function stopTimers() {
    if (state.timers.instructions) clearInterval(state.timers.instructions);
    if (state.timers.chat) clearInterval(state.timers.chat);
    state.timers.instructions = null;
    state.timers.chat = null;
  }

  function startTimers() {
    stopTimers();
    // 비서실 지시 탭: 25초 폴링 (탭이 활성일 때)
    state.timers.instructions = setInterval(function () {
      if (!state.session || state.tab !== 'instructions') return;
      refreshFeed();
    }, INSTRUCTION_POLL_MS);
    // 에이전트 채팅방 탭: 28초마다 피드 동기화 (탭이 활성일 때)
    state.timers.chat = setInterval(function () {
      if (!state.session || state.tab !== 'chat') return;
      refreshFeed();
    }, CHAT_POLL_MS);
  }

  function resetAppState() {
    stopTimers();
    state.feed = [];
    state.ackedIds = {};
    state.hiddenIds = {};
    state.lastChatSignature = '';
    state.lastSyncAt = null;
    state.refreshing = false;
    state.refreshQueued = false;
    state.busy.instruction = false;
    state.busy.chat = false;
    $('chat-log').textContent = '';
    $('instruction-list').textContent = '';
    $('instruction-status').textContent = '';
    $('instruction-status').className = 'inline-status';
    $('chat-status').textContent = '';
    $('chat-status').className = 'inline-status';
    $('chat-sync-note').textContent = '28초마다 자동 동기화';
  }

  function logout() {
    clearSession();
    resetAppState();
    showLoginView('');
  }

  function handleSessionExpired(message) {
    if (!state.session) return;
    clearSession();
    resetAppState();
    showLoginView(message);
  }

  // ── 피드 동기화 / ack ──────────────────────────────────────────
  function refreshFeed() {
    if (!state.session) return Promise.resolve();
    if (state.refreshing) {
      state.refreshQueued = true;
      return Promise.resolve();
    }
    state.refreshing = true;
    return apiFetch('/api/agent-chat/feed').then(function (data) {
      state.feed = Array.isArray(data && data.items) ? data.items : [];
      state.lastSyncAt = new Date();
      renderAll();
      ackDisplayed();
    }).catch(function (error) {
      if (error instanceof ApiError && error.status === 401) return;
      var note = $('chat-sync-note');
      note.textContent = '동기화 실패 — ' + errorMessage(error);
    }).then(function () {
      state.refreshing = false;
      if (state.refreshQueued) {
        state.refreshQueued = false;
        return refreshFeed();
      }
      return undefined;
    });
  }

  function ackDisplayed() {
    if (!state.session) return;
    var ids = [];
    state.feed.forEach(function (item) {
      if (item.acked === true) return;
      if (state.ackedIds[item.id]) return;
      if (state.tab === 'instructions') {
        // 지시 탭에 보이는 1회 질문만
        if (Number(item.max_turns) === 1) ids.push(item.id);
      } else {
        // 채팅방에 보이는 항목(정리로 숨긴 것 제외)
        if (!state.hiddenIds[item.id]) ids.push(item.id);
      }
    });
    if (!ids.length) return;
    ids.forEach(function (id) { state.ackedIds[id] = true; });
    apiFetch('/api/muse-chat/ack', { method: 'POST', body: { ids: ids } }).then(function () {
      state.feed.forEach(function (item) {
        if (ids.indexOf(item.id) !== -1) item.acked = true;
      });
    }).catch(function () {
      ids.forEach(function (id) { delete state.ackedIds[id]; });
    });
  }

  // ── 탭 ─────────────────────────────────────────────────────────
  function switchTab(tab, options) {
    if (tab !== 'chat' && tab !== 'instructions') tab = 'instructions';
    state.tab = tab;
    document.querySelectorAll('.tab').forEach(function (button) {
      var active = button.dataset.tab === tab;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    $('panel-instructions').hidden = tab !== 'instructions';
    $('panel-chat').hidden = tab !== 'chat';
    renderAll();
    ackDisplayed();
    if (!options || !options.silent) refreshFeed();
  }

  // ── 렌더링 ─────────────────────────────────────────────────────
  function renderAll() {
    renderInstructions();
    renderChat();
  }

  function formatTime(iso) {
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    try {
      return date.toLocaleTimeString('ko-KR', { hour12: false, hour: '2-digit', minute: '2-digit' });
    } catch (error) {
      return '';
    }
  }

  function formatClock(date) {
    try {
      return date.toLocaleTimeString('ko-KR', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch (error) {
      return '';
    }
  }

  function agentForSource(source) {
    return source === 'pickle' ? AGENTS.pickle : AGENTS.muse;
  }

  function stripMeetingHeader(text) {
    return String(text == null ? '' : text).replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*주제:\s*/, '');
  }

  function targetLabel(source) {
    return source === 'pickle' ? '🥒 피클' : '🎵 메타 뮤즈';
  }

  function renderInstructions() {
    var list = $('instruction-list');
    if (!list) return;
    var items = state.feed.filter(function (item) {
      return Number(item.max_turns) === 1;
    }).slice().sort(function (a, b) {
      return String(b.created_at).localeCompare(String(a.created_at));
    });
    list.textContent = '';
    if (!items.length) {
      var empty = document.createElement('li');
      empty.className = 'empty-state';
      empty.textContent = '아직 보낸 지시가 없어요. 대상을 고르고 1회 질문을 보내 보세요.';
      list.appendChild(empty);
      return;
    }
    items.forEach(function (item) {
      list.appendChild(buildInstructionCard(item));
    });
  }

  function buildInstructionCard(item) {
    var card = document.createElement('li');
    card.className = 'instruction-card';
    card.dataset.id = item.id;

    var head = document.createElement('div');
    head.className = 'instruction-head';
    var target = document.createElement('span');
    var isPickle = item.source === 'pickle';
    target.className = 'target-badge ' + (isPickle ? 'pickle' : 'muse');
    target.textContent = targetLabel(item.source);
    var status = document.createElement('span');
    var done = item.status === 'done';
    status.className = 'state-badge ' + (done ? 'done' : 'pending');
    status.textContent = done ? '답변 완료' : '답변 대기 중';
    head.appendChild(target);
    head.appendChild(status);
    card.appendChild(head);

    var question = document.createElement('div');
    question.className = 'instruction-question';
    question.textContent = String(item.topic || item.message || '');
    card.appendChild(question);

    var reply = document.createElement('div');
    reply.className = 'instruction-reply' + (done ? '' : ' is-pending');
    reply.textContent = done ? String(item.reply || '') : '에이전트가 확인하면 답변이 도착해요.';
    card.appendChild(reply);

    var time = document.createElement('div');
    time.className = 'instruction-time';
    time.textContent = formatTime(item.created_at) + (done && item.replied_at ? ' · 답변 ' + formatTime(item.replied_at) : '');
    card.appendChild(time);
    return card;
  }

  function updateChatStatus() {
    var status = $('chat-status');
    if (!status) return;
    var hasPending = state.feed.some(function (item) { return item.status === 'pending'; });
    if (hasPending) {
      status.textContent = '다음 답변을 기다려요';
      status.className = 'inline-status is-waiting';
    } else {
      status.textContent = '28초마다 새 메시지를 확인해요';
      status.className = 'inline-status';
    }
  }

  function renderChat() {
    var log = $('chat-log');
    if (!log) return;
    var items = state.feed.filter(function (item) { return !state.hiddenIds[item.id]; });
    var signature = items.map(function (item) {
      return item.id + ':' + item.status + ':' + (item.acked ? '1' : '0');
    }).join('|') + '#' + Object.keys(state.hiddenIds).length;

    var nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    var changed = signature !== state.lastChatSignature;

    if (!changed && log.childElementCount) {
      // 내용 변화 없음 — DOM 재생성 생략 (깜빡임 방지)
      updateChatStatus();
      updateChatToolbar(items);
      return;
    }
    state.lastChatSignature = signature;
    log.textContent = '';
    if (!items.length) {
      var empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = '아직 대화가 없어요.\n아래에서 1회 질문을 보내거나 🤝 자동 회의를 켜고 주제를 입력해 보세요.';
      log.appendChild(empty);
    } else {
      items.forEach(function (item) { renderFeedItem(log, item); });
    }
    updateChatStatus();
    updateChatToolbar(items);
    if (nearBottom || changed) {
      log.scrollTop = log.scrollHeight;
    }
  }

  function updateChatToolbar(visibleItems) {
    var visibleDone = state.feed.some(function (item) {
      return !state.hiddenIds[item.id] && item.status === 'done';
    });
    $('chat-tidy').disabled = !visibleDone;
    $('chat-undo').disabled = Object.keys(state.hiddenIds).length === 0;
    if (state.lastSyncAt) {
      $('chat-sync-note').textContent = '28초마다 자동 동기화 · 마지막 ' + formatClock(state.lastSyncAt);
    }
  }

  function renderFeedItem(log, item) {
    var maxTurns = Number(item.max_turns) || 1;
    var turnIndex = Number(item.turn_index) || 1;
    var agent = agentForSource(item.source);
    var badgeText = turnIndex + '/' + maxTurns;

    if (maxTurns > 1 && turnIndex >= 2) {
      // 2턴 이후 중계문: 노란 말풍선 대신 가운데 한 줄 배지로 접기
      var relayRow = document.createElement('div');
      relayRow.className = 'relay-row';
      var relayBadge = document.createElement('span');
      relayBadge.className = 'relay-badge' + (item.status === 'pending' ? ' is-pending' : '');
      relayBadge.textContent = item.status === 'pending'
        ? '🤝 회의 ' + turnIndex + '/' + maxTurns + ' · ' + agent.name + ' AI에게 전달 중'
        : '🤝 회의 ' + turnIndex + '/' + maxTurns + ' · ' + agent.name + ' AI 답변';
      relayRow.appendChild(relayBadge);
      log.appendChild(relayRow);
      appendReplyBubble(log, item, agent, badgeText);
      return;
    }

    // 1턴(머리말 제거, 주제 원문만) 또는 1회 질문
    var myText = maxTurns > 1 ? stripMeetingHeader(item.message) : String(item.message || '');
    appendMessageRow(log, AGENTS.me, myText, badgeText, false);
    appendReplyBubble(log, item, agent, badgeText);
  }

  function appendReplyBubble(log, item, agent, badgeText) {
    if (item.status === 'done' && item.reply) {
      appendMessageRow(log, agent, String(item.reply), badgeText, false);
    } else {
      appendMessageRow(log, agent, '', badgeText, true);
    }
  }

  function appendMessageRow(log, agent, text, badgeText, pending) {
    var row = document.createElement('div');
    row.className = 'msg-row ' + agent.key + ' ' + (agent.side === 'right' ? 'right' : 'left');
    row.dataset.agent = agent.key;

    var avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = agent.avatar;

    var main = document.createElement('div');
    main.className = 'msg-main';

    var meta = document.createElement('div');
    meta.className = 'msg-meta';
    var name = document.createElement('span');
    name.className = 'msg-name';
    name.textContent = agent.name;
    meta.appendChild(name);
    if (badgeText) {
      var turnBadge = document.createElement('span');
      turnBadge.className = 'turn-badge';
      turnBadge.textContent = badgeText;
      meta.appendChild(turnBadge);
    }

    var bubble = document.createElement('div');
    bubble.className = 'bubble' + (pending ? ' is-pending' : '');
    if (pending) {
      bubble.setAttribute('aria-label', agent.name + ' 답변을 기다리는 중');
      var dots = document.createElement('span');
      dots.className = 'dots';
      dots.setAttribute('aria-hidden', 'true');
      for (var i = 0; i < 3; i += 1) dots.appendChild(document.createElement('i'));
      bubble.appendChild(dots);
      bubble.appendChild(document.createTextNode(' 답변을 기다리는 중'));
    } else {
      bubble.textContent = text;
    }

    main.appendChild(meta);
    main.appendChild(bubble);
    row.appendChild(avatar);
    row.appendChild(main);
    log.appendChild(row);
  }

  // ── 채팅방 옵션 (1회 질문 / 자동 회의, 4·6·8턴) ────────────────
  function applyChatModeUi() {
    var meeting = state.chatMode === 'meeting';
    document.querySelectorAll('.mode-button').forEach(function (button) {
      var active = button.dataset.mode === state.chatMode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    $('turns-pills').hidden = !meeting;
    document.querySelectorAll('.turn-pill').forEach(function (button) {
      var active = Number(button.dataset.turns) === state.chatTurns;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    var hint = $('chat-hint');
    var input = $('chat-input');
    if (meeting) {
      hint.textContent = '🤝 자동 회의 · 메타 뮤즈와 피클이 ' + state.chatTurns
        + '턴 동안 번갈아 대화해요. 마지막 턴이 끝나면 멈춰요.';
      input.placeholder = state.chatTurns + '턴 회의 주제를 입력하세요';
    } else {
      hint.textContent = '💬 1회 질문 · 메타 뮤즈가 한 번 답해요.';
      input.placeholder = '메타 뮤즈에게 1회 질문을 입력하세요';
    }
  }

  function setChatMode(mode) {
    state.chatMode = mode === 'meeting' ? 'meeting' : 'single';
    try {
      sessionStorage.setItem(MODE_KEY, state.chatMode);
      if (state.chatMode === 'meeting') {
        sessionStorage.setItem(TURNS_KEY, String(state.chatTurns));
      }
    } catch (error) { /* ignore */ }
    applyChatModeUi();
  }

  function setChatTurns(turns) {
    if (turns !== 4 && turns !== 6 && turns !== 8) return;
    state.chatTurns = turns;
    try { sessionStorage.setItem(TURNS_KEY, String(turns)); } catch (error) { /* ignore */ }
    applyChatModeUi();
  }

  function updateInstructionPlaceholder() {
    var input = $('instruction-input');
    if (!input) return;
    input.placeholder = state.instructionTarget === 'pickle'
      ? '피클에게 1회 질문을 입력하세요'
      : '메타 뮤즈에게 1회 질문을 입력하세요';
  }

  // ── 보내기 ─────────────────────────────────────────────────────
  function setInlineStatus(element, text, kind) {
    element.textContent = text;
    element.className = 'inline-status' + (kind ? ' is-' + kind : '');
  }

  function sendInstruction(event) {
    event.preventDefault();
    if (state.busy.instruction || !state.session) return;
    var input = $('instruction-input');
    var text = input.value.trim();
    var status = $('instruction-status');
    if (!text) {
      setInlineStatus(status, '질문을 입력해 주세요.', 'error');
      input.focus();
      return;
    }
    state.busy.instruction = true;
    $('instruction-send').disabled = true;
    setInlineStatus(status, '전달하는 중…', '');
    var source = state.instructionTarget === 'pickle' ? 'pickle' : 'web';
    apiFetch('/api/muse-chat/send', {
      method: 'POST',
      body: { message: text, source: source, meeting_turns: 1 }
    }).then(function () {
      input.value = '';
      setInlineStatus(status, '전달했어요. 답변은 25초마다 확인해요.', '');
      return refreshFeed();
    }).catch(function (error) {
      if (error instanceof ApiError && error.status === 401) return;
      setInlineStatus(status, errorMessage(error), 'error');
    }).then(function () {
      state.busy.instruction = false;
      $('instruction-send').disabled = false;
    });
  }

  function sendChat(event) {
    event.preventDefault();
    if (state.busy.chat || !state.session) return;
    var input = $('chat-input');
    var text = input.value.trim();
    var status = $('chat-status');
    if (!text) {
      status.textContent = '주제나 질문을 입력해 주세요.';
      status.className = 'inline-status is-error';
      input.focus();
      return;
    }
    var meeting = state.chatMode === 'meeting';
    state.busy.chat = true;
    $('chat-send').disabled = true;
    apiFetch('/api/muse-chat/send', {
      method: 'POST',
      body: {
        message: text,
        source: 'agent-room',
        meeting_turns: meeting ? state.chatTurns : 1
      }
    }).then(function () {
      input.value = '';
      return refreshFeed();
    }).catch(function (error) {
      if (error instanceof ApiError && error.status === 401) return;
      status.textContent = errorMessage(error);
      status.className = 'inline-status is-error';
    }).then(function () {
      state.busy.chat = false;
      $('chat-send').disabled = false;
    });
  }

  // ── 정리 · 되돌리기 (화면에서만; 서버 요청 없음) ───────────────
  function tidyChat() {
    state.feed.forEach(function (item) {
      if (item.status === 'done') state.hiddenIds[item.id] = true;
    });
    renderChat();
  }

  function undoTidy() {
    state.hiddenIds = {};
    renderChat();
  }

  // ── 이벤트 연결 ────────────────────────────────────────────────
  function bindEnterToSend(textarea, form) {
    textarea.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
    });
  }

  function bindEvents() {
    document.querySelectorAll('.tab').forEach(function (button) {
      button.addEventListener('click', function () {
        switchTab(button.dataset.tab);
      });
    });

    $('instruction-form').addEventListener('submit', sendInstruction);
    $('chat-form').addEventListener('submit', sendChat);

    document.querySelectorAll('input[name="instruction-target"]').forEach(function (radio) {
      radio.addEventListener('change', function () {
        if (!radio.checked) return;
        state.instructionTarget = radio.value === 'pickle' ? 'pickle' : 'muse';
        updateInstructionPlaceholder();
      });
    });

    document.querySelectorAll('.mode-button').forEach(function (button) {
      button.addEventListener('click', function () {
        setChatMode(button.dataset.mode);
      });
    });

    document.querySelectorAll('.turn-pill').forEach(function (button) {
      button.addEventListener('click', function () {
        setChatTurns(Number(button.dataset.turns));
      });
    });

    $('chat-tidy').addEventListener('click', tidyChat);
    $('chat-undo').addEventListener('click', undoTidy);
    $('logout-button').addEventListener('click', logout);

    bindEnterToSend($('instruction-input'), $('instruction-form'));
    bindEnterToSend($('chat-input'), $('chat-form'));

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && state.session) refreshFeed();
    });
  }

  function boot() {
    bindEvents();
    updateInstructionPlaceholder();
    state.session = loadSession();
    if (state.session) {
      enterApp();
    } else {
      showLoginView('');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
