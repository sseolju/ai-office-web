/* AI 비서실 대시보드
 * - Google 로그인 게이트(GIS), 세션 토큰은 sessionStorage에만.
 * - 탭 1: 비서실 지시 (대상 선택 → 1회 질문, 25초 폴링, 화면에 띄우면 즉시 ack)
 * - 탭 2: 에이전트 채팅방 (28초 피드 동기화, 3인 말풍선, 정리·되돌리기는 화면에서만)
 */
(function () {
  "use strict";

  var cfg = window.AI_OFFICE_CONFIG || {};
  var ORDER_POLL_MS = cfg.ORDER_POLL_MS || 25000;
  var FEED_POLL_MS = cfg.FEED_POLL_MS || 28000;

  var SESSION_KEY = "ai_office_session";
  var MODE_KEY = "ai_office_mode";
  var TURNS_KEY = "ai_office_turns";
  var TAB_KEY = "ai_office_tab";

  var SPEAKERS = {
    "agent-room": { name: "메타 뮤즈", cls: "muse", emoji: "🎨", target: "메타 뮤즈" },
    pickle: { name: "피클 AI", cls: "pickle", emoji: "🥒", target: "피클 AI" },
    web: { name: "나", cls: "me", emoji: "🙋", target: "메타 뮤즈" },
  };

  var state = {
    session: null,
    tab: "order",
    target: "agent-room",
    mode: "single",
    turns: 4,
    feed: [],
    pending: [],
    replies: [],
    acked: new Set(),
    cleared: new Set(),
    busy: false,
    orderTimer: null,
    feedTimer: null,
  };

  function $(selector) {
    return document.querySelector(selector);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function show(id, visible) {
    var node = document.getElementById(id);
    if (node) node.hidden = !visible;
  }

  function toast(message) {
    var node = $("#toast");
    node.textContent = message;
    node.hidden = false;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () {
      node.hidden = true;
    }, 3200);
  }

  /* ------------------------------------------------------------ 설정 확인 */

  function configReady() {
    var id = String(cfg.GOOGLE_CLIENT_ID || "");
    var base = String(cfg.RELAY_BASE_URL || "");
    return (
      id &&
      base &&
      id.indexOf("YOUR_") !== 0 &&
      base.indexOf("YOUR-") === -1 &&
      /^https?:\/\//.test(base)
    );
  }

  function relayBase() {
    return String(cfg.RELAY_BASE_URL || "").replace(/\/+$/, "");
  }

  /* -------------------------------------------------------------- 세션 관리 */

  function loadSession() {
    try {
      var raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var value = JSON.parse(raw);
      if (!value || !value.token) return null;
      if (value.expiresAt && Date.now() / 1000 > value.expiresAt) {
        sessionStorage.removeItem(SESSION_KEY);
        return null;
      }
      return value;
    } catch (error) {
      return null;
    }
  }

  function saveSession(value) {
    state.session = value;
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(value));
  }

  function clearSession() {
    state.session = null;
    sessionStorage.removeItem(SESSION_KEY);
  }

  /* ------------------------------------------------------------------ API */

  function api(path, options) {
    options = options || {};
    var session = state.session;
    if (!session || !session.token) {
      return Promise.reject(new Error("unauthorized"));
    }
    var url = relayBase() + path;
    if (options.params) {
      var search = new URLSearchParams();
      Object.keys(options.params).forEach(function (key) {
        var value = options.params[key];
        if (value !== undefined && value !== null && value !== "") search.append(key, value);
      });
      var query = search.toString();
      if (query) url += "?" + query;
    }

    var headers = { Authorization: "Bearer " + session.token };
    var init = { method: options.method || "GET", headers: headers, cache: "no-store" };
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }

    // Render Free는 15분 미사용 시 잠들어 첫 응답이 늦다. 45초에서 끊고 안내한다.
    var timer = null;
    if (typeof AbortController === "function") {
      var controller = new AbortController();
      init.signal = controller.signal;
      timer = setTimeout(function () {
        controller.abort();
      }, 45000);
    }
    var done = function () {
      if (timer) clearTimeout(timer);
    };

    return fetch(url, init)
      .catch(function (error) {
        done();
        if (error && error.name === "AbortError") {
          throw new Error("릴레이가 응답하지 않아요. 무료 서버가 잠들었을 수 있어요 — 30초쯤 뒤 다시 시도해 주세요.");
        }
        throw new Error("릴레이에 연결하지 못했어요: " + (error && error.message ? error.message : error));
      })
      .then(function (response) {
        done();
        if (response.status === 401) {
          logout("세션이 만료됐어요. 다시 로그인해 주세요.");
          throw new Error("unauthorized");
        }
        return response
          .json()
          .catch(function () {
            return null;
          })
          .then(function (data) {
            if (response.status === 429) {
              var retry = response.headers.get("Retry-After") || "잠시";
              throw new Error("요청이 너무 많아요. " + retry + "초 뒤에 다시 시도할게요.");
            }
            if (!response.ok || !data || data.ok === false) {
              var detail = (data && (data.error || data.detail)) || response.status;
              throw new Error("릴레이 오류: " + detail);
            }
            return data;
          });
      });
  }

  /* -------------------------------------------------------------- 로그인 */

  var gisTries = 0;

  function initLogin() {
    if (!configReady()) {
      show("login-view", false);
      show("setup-view", true);
      return;
    }
    show("setup-view", false);
    show("login-view", true);
    var slot = $("#gsi-button");
    var google = window.google;
    if (!google || !google.accounts || !google.accounts.id) {
      gisTries += 1;
      if (gisTries === 40) {
        showLoginError("Google 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인해 주세요.");
        return;
      }
      setTimeout(initLogin, 250);
      return;
    }
    google.accounts.id.initialize({
      client_id: cfg.GOOGLE_CLIENT_ID,
      callback: onCredential,
      auto_select: false,
      cancel_on_tap_outside: true,
      ux_mode: "popup",
    });
    slot.textContent = "";
    google.accounts.id.renderButton(slot, {
      type: "standard",
      theme: "filled_black",
      size: "large",
      text: "signin_with",
      shape: "pill",
      logo_alignment: "left",
      locale: "ko",
      width: 280,
    });
  }

  function showLoginError(message) {
    var node = $("#login-error");
    node.textContent = message;
    node.hidden = !message;
  }

  function onCredential(response) {
    showLoginError("");
    if (!response || !response.credential) {
      showLoginError("로그인 응답을 받지 못했어요. 다시 시도해 주세요.");
      return;
    }
    fetch(relayBase() + "/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id_token: response.credential }),
    })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return null;
          })
          .then(function (data) {
            if (!res.ok || !data || !data.session_token) {
              var detail = (data && (data.error || data.detail)) || res.status;
              throw new Error(String(detail));
            }
            return data;
          });
      })
      .then(function (data) {
        saveSession({
          token: data.session_token,
          email: data.email,
          expiresAt: data.expires_at,
        });
        enterApp();
      })
      .catch(function (error) {
        showLoginError("로그인에 실패했어요: " + error.message);
      });
  }

  function logout(message) {
    clearSession();
    stopTimers();
    show("app-view", false);
    show("login-view", true);
    var slot = $("#gsi-button");
    if (slot) slot.textContent = "";
    gisTries = 0;
    initLogin();
    if (message) showLoginError(message);
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (error) {
        /* 무시 */
      }
    }
  }

  /* ------------------------------------------------------------ 앱 진입 */

  function enterApp() {
    show("login-view", false);
    show("setup-view", false);
    show("app-view", true);
    $("#who").textContent = state.session.email || "";
    $("#who").title = state.session.email || "";

    state.tab = sessionStorage.getItem(TAB_KEY) === "room" ? "room" : "order";
    state.mode = sessionStorage.getItem(MODE_KEY) === "meeting" ? "meeting" : "single";
    var storedTurns = parseInt(sessionStorage.getItem(TURNS_KEY) || "4", 10);
    state.turns = [4, 6, 8].indexOf(storedTurns) >= 0 ? storedTurns : 4;

    applyTab(state.tab);
    applyMode();
    syncOrder();
    syncFeed();
    startTimers();
  }

  function startTimers() {
    stopTimers();
    state.orderTimer = setInterval(function () {
      if (document.hidden) return;
      syncOrder({ quiet: true });
    }, ORDER_POLL_MS);
    state.feedTimer = setInterval(function () {
      if (document.hidden) return;
      syncFeed();
    }, FEED_POLL_MS);
  }

  function stopTimers() {
    if (state.orderTimer) clearInterval(state.orderTimer);
    if (state.feedTimer) clearInterval(state.feedTimer);
    state.orderTimer = null;
    state.feedTimer = null;
  }

  document.addEventListener("visibilitychange", function () {
    if (document.hidden || !state.session) return;
    syncOrder({ quiet: true });
    syncFeed();
  });

  /* ---------------------------------------------------------------- 탭 */

  function applyTab(tab) {
    state.tab = tab;
    sessionStorage.setItem(TAB_KEY, tab);
    var orderActive = tab === "order";
    $("#tab-btn-order").classList.toggle("is-active", orderActive);
    $("#tab-btn-order").setAttribute("aria-selected", String(orderActive));
    $("#tab-btn-room").classList.toggle("is-active", !orderActive);
    $("#tab-btn-room").setAttribute("aria-selected", String(!orderActive));
    show("tab-order", orderActive);
    show("tab-room", !orderActive);
    if (!orderActive) {
      requestAnimationFrame(scrollToBottom);
    }
  }

  /* ------------------------------------------------------ 탭 1: 비서실 지시 */

  function targetLabel(item) {
    if (item.source === "pickle") return "피클 AI";
    return "메타 뮤즈";
  }

  function targetClass(item) {
    return item.source === "pickle" ? "chip pickle" : "chip muse";
  }

  function formatTime(iso) {
    if (!iso) return "";
    var date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    var hh = String(date.getHours()).padStart(2, "0");
    var mm = String(date.getMinutes()).padStart(2, "0");
    return hh + ":" + mm;
  }

  function meetingChip(item) {
    if (!item.meeting_id || !item.turn_index || !item.max_turns) return null;
    return el("span", "turn-badge", "회의 " + item.turn_index + "/" + item.max_turns);
  }

  function syncOrder(options) {
    options = options || {};
    var pendingPromise = api("/api/muse-chat/pending", { params: { limit: 20 } });
    var repliesPromise = api("/api/muse-chat/replies", { params: { limit: 12 } });

    return Promise.all([pendingPromise, repliesPromise])
      .then(function (results) {
        state.pending = (results[0].items || []).slice().sort(byCreated);
        state.replies = (results[1].items || []).slice().sort(byCreated).reverse();
        renderOrder();
        $("#order-sync").textContent = "방금 확인";
        return ackVisible();
      })
      .catch(function (error) {
        if (error.message === "unauthorized") return;
        if (!options.quiet) toast(error.message);
        $("#order-sync").textContent = "확인 실패";
      });
  }

  function byCreated(a, b) {
    var left = a.created_at || "";
    var right = b.created_at || "";
    if (left === right) return (a.seq || 0) - (b.seq || 0);
    return left < right ? -1 : 1;
  }

  function ackVisible() {
    var shownReplies = state.replies.slice(0, 8);
    var fresh = state.pending
      .concat(shownReplies)
      .filter(function (item) {
        return item && item.id && !state.acked.has(item.id);
      })
      .map(function (item) {
        return item.id;
      });
    if (!fresh.length) return Promise.resolve();
    fresh.forEach(function (id) {
      state.acked.add(id);
    });
    return api("/api/muse-chat/ack", { method: "POST", body: { ids: fresh } }).catch(function () {
      fresh.forEach(function (id) {
        state.acked.delete(id);
      });
    });
  }

  function renderOrder() {
    var pendingList = $("#order-pending");
    var repliesList = $("#order-replies");
    pendingList.textContent = "";
    repliesList.textContent = "";

    state.pending.forEach(function (item) {
      var li = el("li", "item");
      var head = el("div", "item-head");
      head.appendChild(el("span", targetClass(item), "→ " + targetLabel(item)));
      var chip = meetingChip(item);
      if (chip) head.appendChild(chip);
      head.appendChild(el("span", "chip waiting", "답변 대기"));
      head.appendChild(el("span", "item-time", formatTime(item.created_at)));
      li.appendChild(head);
      li.appendChild(el("p", "item-q", displayText(item)));
      pendingList.appendChild(li);
    });

    state.replies.slice(0, 8).forEach(function (item) {
      var li = el("li", "item");
      var head = el("div", "item-head");
      head.appendChild(el("span", targetClass(item), "← " + targetLabel(item)));
      var chip = meetingChip(item);
      if (chip) head.appendChild(chip);
      head.appendChild(el("span", "item-time", formatTime(item.replied_at || item.created_at)));
      li.appendChild(head);
      li.appendChild(el("p", "item-q", displayText(item)));
      li.appendChild(el("p", "item-a", item.reply || ""));
      repliesList.appendChild(li);
    });

    var empty = state.pending.length === 0 && state.replies.length === 0;
    show("order-empty", empty);
  }

  function sendOrder() {
    if (state.busy) return;
    var input = $("#order-input");
    var text = input.value.trim();
    if (!text) {
      toast("보낼 내용을 적어 주세요.");
      input.focus();
      return;
    }
    state.busy = true;
    var button = $("#order-send");
    button.disabled = true;
    var body = {
      message: text,
      meeting_turns: 1,
      source: state.target === "pickle" ? "pickle" : "web",
    };
    api("/api/muse-chat/send", { method: "POST", body: body })
      .then(function () {
        input.value = "";
        $("#order-hint").textContent =
          (state.target === "pickle" ? "피클 AI" : "메타 뮤즈") + "에게 보냈어요. 답이 오면 25초 안에 여기 뜹니다.";
        return syncOrder();
      })
      .catch(function (error) {
        if (error.message !== "unauthorized") toast(error.message);
      })
      .then(function () {
        state.busy = false;
        button.disabled = false;
      });
  }

  /* -------------------------------------------------- 탭 2: 에이전트 채팅방 */

  function applyMode() {
    var meeting = state.mode === "meeting";
    $("#mode-single").classList.toggle("is-active", !meeting);
    $("#mode-single").setAttribute("aria-pressed", String(!meeting));
    $("#mode-meeting").classList.toggle("is-active", meeting);
    $("#mode-meeting").setAttribute("aria-pressed", String(meeting));
    show("turn-pills", meeting);
    var pills = document.querySelectorAll("#turn-pills .pill");
    Array.prototype.forEach.call(pills, function (pill) {
      var value = parseInt(pill.getAttribute("data-turns"), 10);
      pill.classList.toggle("is-active", value === state.turns);
    });
    var input = $("#room-input");
    if (meeting) {
      input.placeholder = state.turns + "턴 회의 주제를 적어 주세요 (예: 연말 교육 홍보물 아이디어)";
      $("#room-status").textContent = "회의를 켰어요 · " + state.turns + "턴 뒤 마지막 배지에서 멈춰요";
    } else {
      input.placeholder = "뮤즈에게 한 번 물어보기";
    }
    sessionStorage.setItem(MODE_KEY, state.mode);
    sessionStorage.setItem(TURNS_KEY, String(state.turns));
  }

  function setMode(mode) {
    state.mode = mode === "meeting" ? "meeting" : "single";
    applyMode();
    updateRoomStatus();
  }

  function stripHeader(text) {
    return String(text || "")
      .replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*(?:주제\s*[:：]\s*)?/, "")
      .trim();
  }

  function displayText(item) {
    if (!item) return "";
    if (item.meeting_id && item.topic) return item.topic;
    return stripHeader(item.message);
  }

  function syncFeed() {
    return api("/api/agent-chat/feed", { params: { limit: 200 } })
      .then(function (data) {
        state.feed = (data.items || []).slice().sort(byCreated);
        renderRoom();
        $("#room-sync").textContent = "동기화 " + formatTime(data.time || new Date().toISOString());
      })
      .catch(function (error) {
        if (error.message === "unauthorized") return;
        $("#room-sync").textContent = "연결 실패";
      });
  }

  function speakerOf(item) {
    return SPEAKERS[item.source] || SPEAKERS["agent-room"];
  }

  function messageRow(kind, speaker, name, text, extras) {
    var row = el("div", "msg " + kind);
    row.appendChild(el("span", "avatar " + speaker.cls, speaker.emoji));
    var body = el("div", "msg-body");
    body.appendChild(el("span", "msg-name", name));
    body.appendChild(el("div", "bubble", text));
    var meta = el("div", "msg-meta");
    (extras || []).forEach(function (extra) {
      if (extra) meta.appendChild(extra);
    });
    body.appendChild(meta);
    row.appendChild(body);
    return row;
  }

  function relayBadge(item) {
    var speaker = speakerOf(item);
    var label =
      item.status === "done"
        ? "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + speaker.name + " 답변"
        : "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + speaker.name + "에게 전달 중";
    return el("span", "relay-badge", label);
  }

  function renderRoom() {
    var stream = $("#room-stream");
    var nearBottom = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 90;
    stream.textContent = "";

    var visible = state.feed.filter(function (item) {
      return !state.cleared.has(item.id);
    });
    var clearedCount = state.feed.length - visible.length;
    if (clearedCount > 0 && state.feed.length) {
      stream.appendChild(el("p", "cleared-note", clearedCount + "개 접음 · 되돌리기로 복원"));
    }

    if (!state.feed.length) {
      stream.appendChild(
        el(
          "p",
          "stream-empty",
          "아직 대화가 없어요.\n아래에 1회 질문을 보내거나 🤝 자동 회의를 켜 보세요."
        )
      );
    }

    visible.forEach(function (item) {
      var meeting = Boolean(item.meeting_id) && Boolean(item.turn_index);
      if (meeting && item.turn_index >= 2) {
        stream.appendChild(relayBadge(item));
        if (item.status === "done" && item.reply) stream.appendChild(answerRow(item));
        return;
      }
      stream.appendChild(questionRow(item, meeting));
      if (item.status === "done" && item.reply) stream.appendChild(answerRow(item));
    });

    if (nearBottom) scrollToBottom();
    updateRoomStatus();
  }

  function questionRow(item, meeting) {
    var text = meeting ? displayText(item) : item.message;
    var extras = [];
    if (meeting) extras.push(el("span", "turn-badge", "회의 1/" + item.max_turns));
    extras.push(el("span", null, "→ " + targetLabel(item)));
    extras.push(el("span", null, formatTime(item.created_at)));
    if (item.status === "pending") extras.push(el("span", null, "답변 대기"));
    return messageRow("me", SPEAKERS.web, "나", text, extras);
  }

  function answerRow(item) {
    var speaker = speakerOf(item);
    var extras = [];
    if (item.meeting_id) extras.push(el("span", "turn-badge", "회의 " + item.turn_index + "/" + item.max_turns));
    extras.push(el("span", null, formatTime(item.replied_at || item.created_at)));
    return messageRow(speaker.cls, speaker, speaker.name, item.reply || "", extras);
  }

  function scrollToBottom() {
    var stream = $("#room-stream");
    if (stream) stream.scrollTop = stream.scrollHeight;
  }

  function updateRoomStatus() {
    var status = $("#room-status");
    if (!status) return;
    var mine = state.feed.filter(function (item) {
      return item.status === "pending";
    });
    if (mine.length > 0) {
      status.textContent = "다음 답변을 기다려요";
    } else if (state.mode === "meeting") {
      status.textContent = "회의 " + state.turns + "턴 설정 · 새 주제를 적어 주세요";
    } else {
      status.textContent = "모두 답변했어요";
    }
  }

  function sendRoom() {
    if (state.busy) return;
    var input = $("#room-input");
    var text = input.value.trim();
    if (!text) {
      toast("보낼 내용을 적어 주세요.");
      input.focus();
      return;
    }
    state.busy = true;
    var button = $("#room-send");
    button.disabled = true;
    var meeting = state.mode === "meeting";
    var body = { message: text, meeting_turns: meeting ? state.turns : 1 };
    if (!meeting) body.source = "web";
    $("#room-status").textContent = "보내는 중…";

    api("/api/muse-chat/send", { method: "POST", body: body })
      .then(function (data) {
        input.value = "";
        input.style.height = "auto";
        if (data && data.item) {
          var exists = state.feed.some(function (item) {
            return item.id === data.item.id;
          });
          if (!exists) state.feed.push(data.item);
          state.feed.sort(byCreated);
        }
        renderRoom();
        scrollToBottom();
        return syncFeed();
      })
      .catch(function (error) {
        if (error.message !== "unauthorized") toast(error.message);
        updateRoomStatus();
      })
      .then(function () {
        state.busy = false;
        button.disabled = false;
        updateRoomStatus();
      });
  }

  /* -------------------------------------------------------------- 이벤트 */

  function bindEvents() {
    $("#logout").addEventListener("click", function () {
      logout("");
    });

    document.querySelectorAll(".tab").forEach(function (tab) {
      tab.addEventListener("click", function () {
        applyTab(tab.getAttribute("data-tab"));
        if (tab.getAttribute("data-tab") === "order") syncOrder({ quiet: true });
        else syncFeed();
      });
    });

    document.querySelectorAll("#target-group .seg").forEach(function (seg) {
      seg.addEventListener("click", function () {
        state.target = seg.getAttribute("data-target");
        document.querySelectorAll("#target-group .seg").forEach(function (other) {
          var active = other === seg;
          other.classList.toggle("is-active", active);
          other.setAttribute("aria-pressed", String(active));
        });
        $("#order-hint").textContent =
          state.target === "pickle"
            ? "피클 AI에게 1회 지시합니다. 실행·확인 위주로 답해요."
            : "메타 뮤즈에게 1회 지시합니다. 기획·아이디어 위주로 답해요.";
      });
    });

    $("#order-send").addEventListener("click", sendOrder);
    $("#order-input").addEventListener("keydown", function (event) {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") sendOrder();
    });

    $("#mode-single").addEventListener("click", function () {
      setMode("single");
    });
    $("#mode-meeting").addEventListener("click", function () {
      setMode("meeting");
    });
    document.querySelectorAll("#turn-pills .pill").forEach(function (pill) {
      pill.addEventListener("click", function () {
        state.turns = parseInt(pill.getAttribute("data-turns"), 10) || 4;
        applyMode();
        updateRoomStatus();
      });
    });

    $("#room-send").addEventListener("click", sendRoom);
    $("#room-input").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        sendRoom();
      }
    });
    $("#room-input").addEventListener("input", function () {
      var input = $("#room-input");
      input.style.height = "auto";
      input.style.height = Math.min(input.scrollHeight, 120) + "px";
    });

    $("#room-clear").addEventListener("click", function () {
      if (!state.feed.length) return;
      state.feed.forEach(function (item) {
        state.cleared.add(item.id);
      });
      show("room-restore", true);
      renderRoom();
    });
    $("#room-restore").addEventListener("click", function () {
      state.cleared.clear();
      show("room-restore", false);
      renderRoom();
      scrollToBottom();
    });
  }

  function boot() {
    bindEvents();
    state.session = loadSession();
    if (state.session) {
      enterApp();
    } else {
      initLogin();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
