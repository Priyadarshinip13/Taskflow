/* TaskFlow frontend — vanilla JS single-page app */
(() => {
  "use strict";

  // ------------------------------------------------------------------ utils
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pad = (n) => String(n).padStart(2, "0");
  const isoDay = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseDay = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const fmtDay = (s) => parseDay(s).toLocaleDateString(undefined, { day: "numeric", month: "short", year: parseDay(s).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
  const daysBetween = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 86400000);
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const ICON = {
    check: '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg>',
    flame: '<svg viewBox="0 0 24 24"><path d="M12 2c2 4 7 6 7 12a7 7 0 0 1-14 0c0-3 1.5-5 3-6.5.3 2 1.3 3.3 2.5 3.8C10 8 10.5 5 12 2z"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    cal: '<svg viewBox="0 0 24 24" style="width:13px;height:13px"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  };

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      method: opts.method || "GET",
      headers: { "Content-Type": "application/json", "X-Client-Date": isoDay() },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: "same-origin",
    });
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    if (res.status === 401 && path !== "/api/login" && path !== "/api/me") { showAuth(); }
    if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
    return data;
  }

  function toast(msg, type = "") {
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = msg;
    $("#toasts").appendChild(el);
    setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 300); }, 2600);
  }

  function confetti(x, y, n = 28) {
    if (reduceMotion) return;
    const colors = ["#7c8cff", "#2dd4bf", "#f472b6", "#fbbf24", "#34d399"];
    for (let i = 0; i < n; i++) {
      const p = document.createElement("i");
      p.className = "confetti";
      p.style.background = colors[i % colors.length];
      p.style.left = x + "px"; p.style.top = y + "px";
      document.body.appendChild(p);
      const a = Math.random() * Math.PI * 2, v = 80 + Math.random() * 140;
      p.animate([
        { transform: "translate(0,0) rotate(0)", opacity: 1 },
        { transform: `translate(${Math.cos(a) * v}px, ${Math.sin(a) * v + 120}px) rotate(${Math.random() * 720}deg)`, opacity: 0 },
      ], { duration: 900 + Math.random() * 500, easing: "cubic-bezier(.2,.8,.3,1)" }).onfinish = () => p.remove();
    }
  }

  function countUp(el, to, dur = 1100) {
    if (reduceMotion || !to) { el.textContent = to; return; }
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur);
      el.textContent = Math.round(to * (1 - Math.pow(1 - k, 3)));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // ------------------------------------------------------------------ state
  const state = { user: null, tasks: [], view: "today", todoFilter: "active" };
  const lastWidth = {}; // task id -> last rendered progress, for smooth bar transitions

  // ------------------------------------------------------------------ auth
  function showAuth() {
    state.user = null;
    $("#app").classList.add("hidden");
    $("#wrapped").classList.add("hidden");
    $("#auth").classList.remove("hidden");
  }

  async function showApp(user) {
    state.user = user;
    $("#auth").classList.add("hidden");
    $("#app").classList.remove("hidden");
    $("#userName").textContent = user.name;
    $("#userEmail").textContent = user.email;
    $("#avatar").textContent = (user.name || "?").trim().charAt(0).toUpperCase();
    $("#todayLabel").textContent = new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
    await loadTasks();
    render(true);
  }

  $$(".tab").forEach((btn) => btn.addEventListener("click", () => {
    $$(".tab").forEach((b) => b.classList.toggle("active", b === btn));
    const signup = btn.dataset.tab === "signup";
    $(".tabs").classList.toggle("right", signup);
    $("#loginForm").classList.toggle("hidden", signup);
    $("#signupForm").classList.toggle("hidden", !signup);
  }));

  function bindAuthForm(form, path) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $("button[type=submit]", form);
      const errEl = $(".form-error", form);
      errEl.textContent = "";
      btn.disabled = true;
      try {
        const user = await api(path, { method: "POST", body: Object.fromEntries(new FormData(form)) });
        form.reset();
        await showApp(user);
        toast(path.includes("signup") ? `Welcome, ${user.name}!` : `Welcome back, ${user.name}`);
      } catch (err) {
        errEl.textContent = err.message;
      } finally {
        btn.disabled = false;
      }
    });
  }
  bindAuthForm($("#loginForm"), "/api/login");
  bindAuthForm($("#signupForm"), "/api/signup");

  $("#logoutBtn").addEventListener("click", async () => {
    await api("/api/logout", { method: "POST" }).catch(() => {});
    state.tasks = [];
    showAuth();
  });

  // ------------------------------------------------------------------ data
  async function loadTasks() { state.tasks = await api("/api/tasks"); }
  const byKind = (k) => state.tasks.filter((t) => t.kind === k);
  function upsert(task) {
    const i = state.tasks.findIndex((t) => t.id === task.id);
    if (i >= 0) state.tasks[i] = task; else state.tasks.unshift(task);
  }

  // ------------------------------------------------------------------ render
  const TITLES = { daily: "Daily habits", todo: "To-dos", learning: "Learning goals" };

  function greeting() {
    const h = new Date().getHours();
    const part = h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
    return `${part}, ${state.user.name.split(" ")[0]}`;
  }

  function render(animate = false) {
    const view = $("#view");
    view.classList.toggle("static", !animate);
    $("#viewTitle").textContent = state.view === "today" ? greeting() : TITLES[state.view];
    $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === state.view));
    const html = { today: viewToday, daily: viewDaily, todo: viewTodo, learning: viewLearning }[state.view]();
    view.innerHTML = html;

    // count-ups
    $$("[data-count]", view).forEach((el) => animate ? countUp(el, +el.dataset.count) : (el.textContent = el.dataset.count));
    // progress bars animate from their previous width
    requestAnimationFrame(() => requestAnimationFrame(() => {
      $$(".bar-fill[data-w]", view).forEach((el) => { el.style.width = el.dataset.w + "%"; lastWidth[el.dataset.id] = +el.dataset.w; });
      $$(".pace[data-left]", view).forEach((el) => { el.style.left = el.dataset.left + "%"; });
    }));
  }

  function viewToday() {
    const habits = byKind("daily");
    const todos = byKind("todo");
    const goals = byKind("learning");
    const today = isoDay();
    const habitsDone = habits.filter((h) => h.done_today).length;
    const openTodos = todos.filter((t) => !t.done);
    const dueToday = openTodos.filter((t) => t.due_date && t.due_date <= today).length;
    const avg = goals.length ? Math.round(goals.reduce((s, g) => s + g.progress, 0) / goals.length) : 0;
    const best = habits.reduce((m, h) => Math.max(m, h.streak), 0);
    const focusTodos = openTodos.slice(0, 6);

    return `
      <div class="stats">
        ${stat("Habits done today", habitsDone, `/${habits.length}`, "var(--green)")}
        ${stat("Due today & overdue", dueToday, "", "var(--red)")}
        ${stat("Avg. learning progress", avg, "%", "var(--primary)")}
        ${stat("Best active streak", best, best === 1 ? " day" : " days", "var(--amber)")}
      </div>
      <div class="section">
        <div class="section-head"><h2>Today's habits <span class="count">${habitsDone}/${habits.length}</span></h2><button class="link-btn" data-goto="daily">View all</button></div>
        ${habits.length ? `<div class="list">${habits.map(habitItem).join("")}</div>` : empty("No daily habits yet", "Add something you want to do every day — reading, exercise, practice.", "daily")}
      </div>
      <div class="section">
        <div class="section-head"><h2>Up next <span class="count">${openTodos.length}</span></h2><button class="link-btn" data-goto="todo">View all</button></div>
        ${focusTodos.length ? `<div class="list">${focusTodos.map(todoItem).join("")}</div>` : empty("You're all clear", "No open to-dos. Enjoy it, or add the next thing.", "todo")}
      </div>
      <div class="section">
        <div class="section-head"><h2>Learning goals <span class="count">${goals.length}</span></h2><button class="link-btn" data-goto="learning">View all</button></div>
        ${goals.length ? `<div class="goals">${goals.filter((g) => g.status !== "completed").concat(goals.filter((g) => g.status === "completed")).slice(0, 4).map((g) => goalCard(g, true)).join("")}</div>` : empty("No learning goals yet", "Set a target date and track progress with milestones.", "learning")}
      </div>`;
  }

  function viewDaily() {
    const habits = byKind("daily");
    return `<div class="section">${habits.length ? `<div class="list">${habits.map(habitItem).join("")}</div>` : empty("No daily habits yet", "Habits reset every day and build streaks as you tick them off.", "daily")}</div>`;
  }

  function viewTodo() {
    const all = byKind("todo");
    const f = state.todoFilter;
    const list = all.filter((t) => f === "all" || (f === "active" ? !t.done : t.done));
    const chip = (k, label) => `<button class="chip-btn ${f === k ? "active" : ""}" data-filter="${k}">${label}</button>`;
    return `
      <div class="section">
        <div class="section-head"><div class="filters">${chip("active", "Active")}${chip("completed", "Completed")}${chip("all", "All")}</div><span class="muted">${list.length} item${list.length === 1 ? "" : "s"}</span></div>
        ${list.length ? `<div class="list">${list.map(todoItem).join("")}</div>` : empty(f === "completed" ? "Nothing completed yet" : "No to-dos here", "Add a task with an optional due date and priority.", "todo")}
      </div>`;
  }

  function viewLearning() {
    const goals = byKind("learning");
    return `<div class="section">${goals.length ? `<div class="goals">${goals.map((g) => goalCard(g, false)).join("")}</div>` : empty("No learning goals yet", "Pick something to learn, set a target date, and break it into milestones.", "learning")}</div>`;
  }

  const stat = (label, n, suffix, accent) =>
    `<div class="stat" style="--accent:${accent}"><small>${label}</small><b><em data-count="${n}" style="font-style:normal">0</em><span>${suffix}</span></b></div>`;

  const empty = (title, text, kind) =>
    `<div class="empty"><b>${title}</b>${text}<div style="margin-top:14px"><button class="btn ghost" data-new="${kind}">+ Add</button></div></div>`;

  function habitItem(t) {
    const week = t.last7.map((on) => `<i class="${on ? "on" : ""}"></i>`).join("");
    return `
      <div class="item daily ${t.done_today ? "done" : ""}">
        <button class="check ${t.done_today ? "on" : ""}" data-toggle="${t.id}" aria-label="Toggle">${ICON.check}</button>
        <div class="item-body" data-edit="${t.id}">
          <div class="item-title">${esc(t.title)}</div>
          <div class="item-sub">
            ${t.streak ? `<span class="streak">${ICON.flame}${t.streak} day${t.streak === 1 ? "" : "s"}</span>` : `<span>Start a streak today</span>`}
            <span class="week" title="Last 7 days">${week}</span>
            ${t.notes ? `<span>${esc(t.notes)}</span>` : ""}
          </div>
        </div>
      </div>`;
  }

  function todoItem(t) {
    const today = isoDay();
    let due = "";
    if (t.due_date) {
      const d = daysBetween(today, t.due_date);
      const label = d === 0 ? "Today" : d === 1 ? "Tomorrow" : d === -1 ? "Yesterday" : fmtDay(t.due_date);
      due = `<span class="${!t.done && d < 0 ? "over" : ""}">${ICON.cal} ${label}</span>`;
    }
    return `
      <div class="item ${t.done ? "done" : ""}">
        <button class="check ${t.done ? "on" : ""}" data-toggle="${t.id}" aria-label="Toggle">${ICON.check}</button>
        <div class="item-body" data-edit="${t.id}">
          <div class="item-title">${esc(t.title)}</div>
          <div class="item-sub"><span><i class="pri ${t.priority}"></i> ${t.priority}</span>${due}${t.notes ? `<span>${esc(t.notes)}</span>` : ""}</div>
        </div>
      </div>`;
  }

  const STATUS = { on_track: "On track", behind: "Behind pace", overdue: "Overdue", completed: "Completed" };

  function goalCard(g, compact) {
    const from = lastWidth[g.id] ?? 0;
    let when = "";
    if (g.days_left != null) {
      when = g.status === "completed" ? `Target ${fmtDay(g.target_date)}`
        : g.days_left > 0 ? `${g.days_left} day${g.days_left === 1 ? "" : "s"} left · ${fmtDay(g.target_date)}`
        : g.days_left === 0 ? "Due today" : `${-g.days_left} days past ${fmtDay(g.target_date)}`;
    }
    const ms = g.milestones;
    const done = ms.filter((m) => m.done).length;
    const pace = g.time_pct != null && g.status !== "completed"
      ? `<span class="pace" data-left="${g.time_pct}" data-label="today" style="left:${g.time_pct}%"></span>` : "";

    const detail = compact ? "" : `
      ${ms.length ? `<div class="milestones">${ms.map((m) => `
        <div class="ms ${m.done ? "done" : ""}">
          <button class="check ${m.done ? "on" : ""}" data-ms-toggle="${m.id}">${ICON.check}</button>
          <span>${esc(m.title)}</span>
          <button class="icon-btn" data-ms-del="${m.id}" title="Remove">${ICON.x}</button>
        </div>`).join("")}</div>`
      : `<div class="slider-row">Progress <input type="range" min="0" max="100" step="5" value="${g.progress}" data-progress="${g.id}" /></div>`}
      <form class="ms-add" data-ms-add="${g.id}"><input name="title" placeholder="Add a milestone…" maxlength="200" /><button class="btn ghost" type="submit">Add</button></form>`;

    return `
      <div class="goal ${g.status}">
        <div class="goal-head">
          <div><h3 data-edit="${g.id}">${esc(g.title)}</h3><small>${when}</small></div>
          <span class="badge ${g.status}">${STATUS[g.status]}</span>
        </div>
        <div>
          <div class="progress-meta"><b>${g.progress}%</b><small>${ms.length ? `${done}/${ms.length} milestones` : "manual progress"}</small></div>
          <div class="bar"><div class="bar-fill" data-id="${g.id}" data-w="${g.progress}" style="width:${from}%"></div>${pace}</div>
          ${g.time_pct != null && g.status !== "completed" ? `<div class="bar-legend"><span>${fmtDay(g.start_date || g.created_at.slice(0, 10))}</span><span>${g.time_pct}% of time used</span></div>` : ""}
        </div>
        ${detail}
      </div>`;
  }

  // ------------------------------------------------------------------ interactions
  $("nav").addEventListener("click", (e) => {
    const b = e.target.closest(".nav-item");
    if (!b) return;
    state.view = b.dataset.view;
    render(true);
  });

  $("#view").addEventListener("click", async (e) => {
    const t = e.target;
    const go = t.closest("[data-goto]");
    if (go) { state.view = go.dataset.goto; render(true); return; }
    const nw = t.closest("[data-new]");
    if (nw) { openModal(null, nw.dataset.new); return; }
    const flt = t.closest("[data-filter]");
    if (flt) { state.todoFilter = flt.dataset.filter; render(false); return; }

    const tog = t.closest("[data-toggle]");
    if (tog) {
      const before = state.tasks.find((x) => x.id === +tog.dataset.toggle);
      try {
        const task = await api(`/api/tasks/${tog.dataset.toggle}/toggle`, { method: "POST" });
        upsert(task);
        const r = tog.getBoundingClientRect();
        if ((task.kind === "daily" && task.done_today) || (task.kind === "todo" && task.done)) {
          confetti(r.left + r.width / 2, r.top + r.height / 2, 14);
          const habits = byKind("daily");
          if (task.kind === "daily" && habits.every((h) => h.done_today) && before && !before.done_today) {
            setTimeout(() => { confetti(innerWidth / 2, innerHeight / 3, 60); toast("All daily habits done — great work!"); }, 250);
          }
        }
        render(false);
      } catch (err) { toast(err.message, "error"); }
      return;
    }

    const msT = t.closest("[data-ms-toggle]");
    if (msT) { await goalAction(`/api/milestones/${msT.dataset.msToggle}/toggle`, "POST", null, msT); return; }
    const msD = t.closest("[data-ms-del]");
    if (msD) { await goalAction(`/api/milestones/${msD.dataset.msDel}`, "DELETE", null, msD); return; }

    const ed = t.closest("[data-edit]");
    if (ed) openModal(state.tasks.find((x) => x.id === +ed.dataset.edit));
  });

  $("#view").addEventListener("submit", async (e) => {
    const form = e.target.closest("[data-ms-add]");
    if (!form) return;
    e.preventDefault();
    const title = form.title.value.trim();
    if (!title) return;
    await goalAction(`/api/tasks/${form.dataset.msAdd}/milestones`, "POST", { title }, form);
    const again = $(`[data-ms-add="${form.dataset.msAdd}"] input`);
    if (again) again.focus();
  });

  $("#view").addEventListener("change", async (e) => {
    const r = e.target.closest("[data-progress]");
    if (!r) return;
    await goalAction(`/api/tasks/${r.dataset.progress}`, "PATCH", { progress: +r.value }, r);
  });

  async function goalAction(path, method, body, el) {
    const card = el.closest(".goal");
    const wasDone = card && card.classList.contains("completed");
    try {
      const task = await api(path, { method, body });
      upsert(task);
      render(false);
      if (task.status === "completed" && !wasDone) {
        const r = el.getBoundingClientRect();
        confetti(r.left, r.top, 70);
        toast(`Goal complete: ${task.title} 🎉`);
      }
    } catch (err) { toast(err.message, "error"); }
  }

  // ------------------------------------------------------------------ modal
  const modal = $("#modal");
  const form = $("#taskForm");
  let editing = null;
  let kind = "todo";

  function setKind(k) {
    kind = k;
    $$("#kindPicker button").forEach((b) => b.classList.toggle("active", b.dataset.kind === k));
    $$(".only-todo", form).forEach((el) => el.classList.toggle("hidden", k !== "todo"));
    $$(".only-learning", form).forEach((el) => el.classList.toggle("hidden", k !== "learning"));
    $$(".only-new", form).forEach((el) => { if (editing) el.classList.add("hidden"); });
  }

  function openModal(task, defaultKind) {
    editing = task || null;
    form.reset();
    $(".form-error", form).textContent = "";
    $("#modalTitle").textContent = task ? "Edit" : "New item";
    $("#deleteTaskBtn").classList.toggle("hidden", !task);
    $("#kindPicker").classList.toggle("locked", !!task);
    if (task) {
      form.title.value = task.title;
      form.notes.value = task.notes || "";
      form.priority.value = task.priority;
      form.due_date.value = task.due_date || "";
      form.start_date.value = task.start_date || "";
      form.target_date.value = task.target_date || "";
    } else {
      form.start_date.value = isoDay();
    }
    setKind(task ? task.kind : defaultKind || (["daily", "todo", "learning"].includes(state.view) ? state.view : "todo"));
    modal.classList.remove("hidden");
    setTimeout(() => form.title.focus(), 50);
  }
  const closeModal = () => modal.classList.add("hidden");

  $("#newTaskBtn").addEventListener("click", () => openModal(null));
  $("#kindPicker").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b && !editing) setKind(b.dataset.kind); });
  $$("[data-close]", modal).forEach((el) => el.addEventListener("click", closeModal));

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    const body = { title: fd.title, notes: fd.notes };
    if (kind === "todo") Object.assign(body, { due_date: fd.due_date || null, priority: fd.priority });
    if (kind === "learning") {
      if (!fd.target_date) { $(".form-error", form).textContent = "Pick a target date for this learning goal"; return; }
      Object.assign(body, { start_date: fd.start_date || null, target_date: fd.target_date });
      if (!editing) body.milestones = fd.milestones.split("\n").map((s) => s.trim()).filter(Boolean);
    }
    try {
      const task = editing
        ? await api(`/api/tasks/${editing.id}`, { method: "PATCH", body })
        : await api("/api/tasks", { method: "POST", body: { ...body, kind } });
      upsert(task);
      closeModal();
      if (!editing && state.view !== "today" && state.view !== task.kind) state.view = task.kind;
      render(!editing);
      toast(editing ? "Saved" : "Added");
    } catch (err) { $(".form-error", form).textContent = err.message; }
  });

  $("#deleteTaskBtn").addEventListener("click", async () => {
    if (!editing || !confirm(`Delete “${editing.title}”?`)) return;
    try {
      await api(`/api/tasks/${editing.id}`, { method: "DELETE" });
      state.tasks = state.tasks.filter((t) => t.id !== editing.id);
      closeModal();
      render(false);
      toast("Deleted");
    } catch (err) { toast(err.message, "error"); }
  });

  // ------------------------------------------------------------------ wrapped
  const W = { slides: [], i: 0, timer: null, started: 0, remaining: 0 };
  const wrapEl = $("#wrapped");
  const stage = $("#wStage");

  const lines = (arr, base = 0.25) => `<h2 class="w-title">${arr.map((l, i) =>
    `<span class="ln"><span style="animation-delay:${base + i * 0.12}s">${l}</span></span>`).join("")}</h2>`;
  const blob = (cls, css) => `<div class="blob ${cls}" style="${css}"></div>`;

  function buildSlides(s) {
    const slides = [];
    slides.push({ t: "t1", html: `
      ${blob("circle a-float", "width:260px;height:260px;background:#2dd4bf;top:-60px;right:-70px")}
      ${blob("star a-spin", "width:170px;height:170px;background:#fbbf24;bottom:120px;right:30px;animation-delay:.2s")}
      ${blob("pill a-slide", "width:200px;height:56px;background:#f472b6;bottom:110px;left:0")}
      <p class="w-kicker">TaskFlow Wrapped</p>
      ${lines([`Your ${s.year}`, "in tasks,", "habits &amp;", "learning."], 0.4)}
      <p class="w-hint">Tap to continue →</p>` });

    const c = s.tasks_completed;
    const note = c === 0 ? "Fresh slate — every great run starts at zero." : c < 10 ? "Every single one counted." : c < 50 ? "That's real momentum." : "Absolute machine.";
    slides.push({ t: "t2", html: `
      ${blob("burst a-spin", "width:230px;height:230px;background:#fde047;top:60px;right:-50px")}
      ${blob("arch a-float", "width:260px;height:130px;background:#0f172a;bottom:-10px;left:-30px")}
      <p class="w-kicker">This year you checked off</p>
      <div class="w-big" data-count="${c}">0</div>
      <p class="w-text">to-dos. ${note}</p>
      <span class="w-pill">Active on ${s.active_days} day${s.active_days === 1 ? "" : "s"}</span>` });

    if (s.top_habit) {
      slides.push({ t: "t3", html: `
        ${blob("circle a-float", "width:180px;height:180px;background:#7c2d12;top:90px;right:-40px")}
        ${blob("sq a-spin", "width:120px;height:120px;background:#fde68a;bottom:90px;right:60px")}
        <p class="w-kicker">Your longest streak</p>
        <div class="w-big" data-count="${s.top_habit.best_streak}">0</div>
        <p class="w-text">days in a row of <b>“${esc(s.top_habit.title)}”</b>.</p>
        <span class="w-pill">${s.checkins} habit check-ins this year</span>` });
    }

    if (s.top_goal) {
      const C = 2 * Math.PI * 100;
      const left = s.top_goal.days_left;
      slides.push({ t: "t4", ring: (C * (1 - s.top_goal.progress / 100)).toFixed(1), html: `
        ${blob("star a-spin", "width:150px;height:150px;background:#f472b6;top:80px;right:20px")}
        ${blob("pill a-slide", "width:240px;height:60px;background:#2dd4bf;bottom:60px;left:0;animation-duration:7s")}
        <p class="w-kicker">Your top learning goal</p>
        <div class="ring-wrap"><div class="ring"><svg viewBox="0 0 230 230"><circle class="track" cx="115" cy="115" r="100"/><circle class="val" cx="115" cy="115" r="100" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${C.toFixed(1)}"/></svg></div>
          <div class="ring-num"><div><span data-count="${s.top_goal.progress}" data-delay="900">0</span>%</div></div></div>
        ${lines([esc(s.top_goal.title)], 0.9)}
        <p class="w-text" style="--d:1.3s">${s.top_goal.progress >= 100 ? "Done and dusted." : left == null ? "Keep climbing." : left >= 0 ? `${left} day${left === 1 ? "" : "s"} to your target. Keep climbing.` : "Past the target date — finish strong."}</p>
        <span class="w-pill">${s.goals_completed} of ${s.goals} goal${s.goals === 1 ? "" : "s"} complete</span>` });
    }

    if (s.power_day) {
      const max = Math.max(...s.weekday, 1);
      const bars = s.weekday.map((v, i) => `<div><span class="${v === max ? "top" : ""}" style="--h:${Math.max(4, (v / max) * 100)}%;--d:${0.9 + i * 0.08}s"></span><small>${"MTWTFSS"[i]}</small></div>`).join("");
      slides.push({ t: "t5", html: `
        ${blob("circle a-float", "width:220px;height:220px;background:#fbbf24;top:-70px;left:-60px")}
        ${lines(["Your power", "day was", `${s.power_day}.`], 0.3)}
        <div class="wbars">${bars}</div>
        <p class="w-text" style="--d:1.6s">That's when you got the most done.</p>` });
    }

    if (s.habits) {
      slides.push({ t: "t6", html: `
        ${blob("burst a-spin", "width:200px;height:200px;background:#fef08a;top:80px;right:-30px")}
        ${blob("circle a-float", "width:140px;height:140px;background:#14532d;bottom:70px;right:50px")}
        <p class="w-kicker">This week you hit</p>
        <div class="w-big"><span data-count="${s.consistency}">0</span>%</div>
        <p class="w-text">of your daily habits, across ${s.habits} habit${s.habits === 1 ? "" : "s"}.</p>` });
    }

    slides.push({ t: "t7", dur: 0, html: `
      ${lines(["You are", esc(s.persona.name) + "."], 0.2)}
      <p class="w-text" style="--d:.7s;margin-bottom:20px">${esc(s.persona.blurb)}</p>
      <div class="summary">
        <div><small>To-dos done</small><b>${s.tasks_completed}</b></div>
        <div><small>Habit check-ins</small><b>${s.checkins}</b></div>
        <div><small>Longest streak</small><b>${s.top_habit ? s.top_habit.best_streak + "d" : "—"}</b></div>
        <div><small>Avg. learning</small><b>${s.avg_progress}%</b></div>
        <div class="full"><small>Top goal</small><b>${s.top_goal ? esc(s.top_goal.title) : "—"}</b></div>
        <div class="full"><small>Power day</small><b>${s.power_day || "—"}</b></div>
      </div>
      <div class="w-actions"><button class="btn" data-w="replay">Replay</button><button class="btn ghost" data-w="close">Done</button></div>` });
    return slides;
  }

  async function openWrapped() {
    try {
      const stats = await api("/api/wrapped");
      W.slides = buildSlides(stats);
    } catch (err) { toast(err.message, "error"); return; }
    $("#wBars").innerHTML = W.slides.map(() => "<i><b></b></i>").join("");
    stage.innerHTML = "";
    wrapEl.classList.remove("hidden", "paused");
    showSlide(0);
  }

  function showSlide(i) {
    clearTimeout(W.timer);
    W.i = i;
    const s = W.slides[i];
    const dur = s.dur === 0 ? 0 : 6500;
    $$("#wBars i").forEach((b, j) => {
      b.className = j < i ? "done" : j === i ? (dur ? "run" : "done") : "";
      b.style.setProperty("--dur", dur + "ms");
      if (j === i) { const bar = $("b", b); bar.style.animation = "none"; void bar.offsetWidth; bar.style.animation = ""; }
    });
    const old = $$(".slide", stage);
    old.forEach((el) => { el.classList.add("leaving"); setTimeout(() => el.remove(), 450); });

    const el = document.createElement("div");
    el.className = `slide ${s.t}`;
    el.innerHTML = `<div class="bg"></div>${s.html}`;
    stage.appendChild(el);

    $$("[data-count]", el).forEach((n) => setTimeout(() => countUp(n, +n.dataset.count, 1400), +(n.dataset.delay || 600)));
    if (s.ring) requestAnimationFrame(() => requestAnimationFrame(() => { $(".ring .val", el).style.strokeDashoffset = s.ring; }));

    if (dur) { W.remaining = dur; W.started = Date.now(); W.timer = setTimeout(next, dur); }
  }

  const next = () => { if (W.i < W.slides.length - 1) showSlide(W.i + 1); };
  const prev = () => showSlide(Math.max(0, W.i - 1));
  const closeWrapped = () => { clearTimeout(W.timer); wrapEl.classList.add("hidden"); stage.innerHTML = ""; };

  function pause() {
    if (wrapEl.classList.contains("paused") || !W.slides[W.i] || W.slides[W.i].dur === 0) return;
    clearTimeout(W.timer);
    W.remaining -= Date.now() - W.started;
    wrapEl.classList.add("paused");
  }
  function resume() {
    if (!wrapEl.classList.contains("paused")) return;
    wrapEl.classList.remove("paused");
    W.started = Date.now();
    W.timer = setTimeout(next, Math.max(0, W.remaining));
  }

  $("#openWrapped").addEventListener("click", openWrapped);
  $("#wClose").addEventListener("click", (e) => { e.stopPropagation(); closeWrapped(); });

  // tap left third = back, rest = forward; press-and-hold = pause
  let downAt = 0;
  wrapEl.addEventListener("pointerdown", (e) => { if (e.target.closest("button")) return; downAt = Date.now(); pause(); });
  wrapEl.addEventListener("pointerup", (e) => {
    if (e.target.closest("button")) return;
    const held = Date.now() - downAt > 300;
    resume();
    if (held) return;
    const r = stage.getBoundingClientRect();
    (e.clientX - r.left < r.width * 0.3 ? prev : next)();
  });
  wrapEl.addEventListener("click", (e) => {
    const b = e.target.closest("[data-w]");
    if (!b) return;
    if (b.dataset.w === "replay") showSlide(0); else closeWrapped();
  });

  document.addEventListener("keydown", (e) => {
    if (!wrapEl.classList.contains("hidden")) {
      if (e.key === "Escape") closeWrapped();
      else if (e.key === "ArrowRight" || e.key === " ") { e.preventDefault(); next(); }
      else if (e.key === "ArrowLeft") prev();
      return;
    }
    if (!modal.classList.contains("hidden") && e.key === "Escape") closeModal();
  });

  // ------------------------------------------------------------------ boot
  api("/api/me").then(showApp).catch(showAuth);
})();
