let state = null;
let target = null;

const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? "").replace(/[&<>"]/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]
));
const fmt = (ts) => (ts ? new Date(ts).toLocaleString("de-DE") : "-");

function log(text) { $("log").textContent = text || "(keine Ausgabe)"; }
function showLogin() { $("app").hidden = true; $("login").hidden = false; }
function showApp() { $("login").hidden = true; $("app").hidden = false; }

async function api(path, body) {
  const res = await fetch(path, body ? {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  } : {});
  if (res.status === 401) { showLogin(); throw new Error("Nicht angemeldet"); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || ("HTTP " + res.status));
  return data;
}

async function load() {
  state = await api("/api/state");
  showApp();
  render();
}

function render() {
  $("storageNote").hidden = !!state.storage;
  renderSessions();
  renderTarget();
  renderMessages();
  renderBuilds();
}

function renderSessions() {
  const list = state.sessions || [];
  $("sessionCount").textContent = list.length ? `(${list.length})` : "";
  $("noSessions").hidden = list.length > 0;
  $("sessions").innerHTML = list.map((s) => {
    const online = Date.now() - (s.lastSeen || 0) < 5 * 60 * 1000;
    const who = s.accountId ? esc(s.accountName || s.accountId) : "Gast";
    return `<tr>
      <td>${fmt(s.lastSeen)}<span class="sub">${online
        ? '<span class="pill online">online</span>'
        : '<span class="pill offline">offline</span>'}</span></td>
      <td>${esc(s.platform)} ${esc(s.version)}<span class="sub">${esc(s.userAgent || "")}</span></td>
      <td>${who}<span class="sub">${s.accountId ? esc(s.accountId) : "nicht angemeldet"}</span></td>
      <td>${esc(s.ip)}</td>
      <td><button data-session="${esc(s.installId)}">Nachricht</button></td>
    </tr>`;
  }).join("");
}

function renderTarget() {
  const chip = $("targetChip");
  if (!target) { chip.hidden = true; $("clearTarget").hidden = true; return; }
  chip.hidden = false;
  $("clearTarget").hidden = false;
  chip.textContent = target.label;
}

function renderMessages() {
  const list = state.messages || [];
  $("noMessages").hidden = list.length > 0;
  $("messages").innerHTML = list.map((m) => {
    const t = m.target || {};
    const tgt = t.installId ? "Install " + t.installId
      : t.accountId ? "Konto " + t.accountId
        : t.guest ? "Nur Gäste" : "Alle";
    const platforms = (m.platforms && m.platforms.length) ? m.platforms.join(" + ") : "Windows + Android";
    const delivered = (state.deliveries || []).filter((d) => d.messageId === m.id);
    const seen = delivered.length
      ? delivered.map((d) => `${esc((d.accountId || d.installId).slice(0, 10))} (${fmt(d.at)})`).join(", ")
      : "noch nicht angezeigt";
    return `<div class="message-card">
      <div class="head">
        <strong>${esc(m.title)}</strong>
        <span class="muted">${fmt(m.createdAt)}</span>
        <button class="danger" data-msg="${esc(m.id)}">Löschen</button>
      </div>
      <div>${esc(m.message)}</div>
      <div class="muted">Empfänger: <span class="target">${esc(tgt)}</span> · ${esc(platforms)} · ${m.once ? "einmal" : "immer"}</div>
      <div class="muted">Angezeigt (${delivered.length}): ${seen}</div>
    </div>`;
  }).join("");
}

function renderBuilds() {
  const builds = state.registry?.builds || [];
  const overrides = state.overrides || [];
  $("builds").innerHTML = builds.map((b) => {
    const override = overrides.find((o) => o.platform === b.platform && o.versionCode === b.versionCode);
    const status = override ? override.status : b.status;
    const message = override ? override.message : b.message;
    const actions = override
      ? `<button data-build="${esc(b.platform)}" data-code="${b.versionCode}" data-act="unblock">Aktivieren</button>`
      : `<button class="danger" data-build="${esc(b.platform)}" data-code="${b.versionCode}" data-act="block">Sperren</button>
         <button data-build="${esc(b.platform)}" data-code="${b.versionCode}" data-act="deprecate">Veraltet</button>`;
    return `<tr>
      <td>${esc(b.id)}</td><td>${esc(b.platform)}</td><td>${esc(b.version)}</td>
      <td><span class="pill ${esc(status)}">${esc(status)}</span>${override ? '<span class="sub">Override</span>' : ""}</td>
      <td class="muted">${esc(message || "")}</td>
      <td>${actions}</td>
    </tr>`;
  }).join("");
}

$("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("loginError").hidden = true;
  try {
    await fetch("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: $("code").value }),
    }).then((r) => { if (!r.ok) throw new Error(); });
    $("code").value = "";
    $("code").blur();
    await load();
  } catch (e) {
    $("loginError").hidden = false;
    $("code").select();
  }
});

// Unlock as soon as the full code is typed - no Enter needed.
$("code").addEventListener("input", () => {
  if ($("code").value.length >= 8) $("loginForm").requestSubmit();
});

$("reload").addEventListener("click", () => load().catch((e) => log(e.message)));
$("logout").addEventListener("click", async () => {
  try { await api("/api/admin", { action: "logout" }); } catch (e) { }
  showLogin();
});

$("sessions").addEventListener("click", (event) => {
  const btn = event.target.closest("button[data-session]");
  if (!btn) return;
  const session = (state.sessions || []).find((s) => s.installId === btn.dataset.session);
  if (!session) return;
  const who = session.accountName || (session.guest ? "Gast" : session.accountId);
  target = { installId: session.installId, label: `An: ${who} · ${session.ip}` };
  renderTarget();
  $("composer").scrollIntoView({ behavior: "smooth", block: "center" });
});

$("clearTarget").addEventListener("click", () => { target = null; renderTarget(); });

$("composer").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const buttons = [
    { label: form.b1label.value.trim(), url: form.b1url.value.trim() },
    { label: form.b2label.value.trim(), url: form.b2url.value.trim() },
  ].filter((b) => b.label);
  const platforms = [];
  if (form.windows.checked) platforms.push("windows");
  if (form.android.checked) platforms.push("android");
  try {
    await api("/api/admin", {
      action: "send",
      title: form.title.value.trim(),
      message: form.message.value.trim(),
      buttons,
      platforms,
      once: form.once.checked,
      dismissible: form.dismissible.checked,
      target: target ? { installId: target.installId } : {},
    });
    form.message.value = "";
    target = null;
    await load();
    log("Nachricht gesendet.");
  } catch (e) { log(e.message); }
});

$("messages").addEventListener("click", async (event) => {
  const btn = event.target.closest("button[data-msg]");
  if (!btn || !confirm("Nachricht löschen?")) return;
  try {
    await api("/api/admin", { action: "deleteMessage", id: btn.dataset.msg });
    await load();
    log("Nachricht gelöscht.");
  } catch (e) { log(e.message); }
});

$("builds").addEventListener("click", async (event) => {
  const btn = event.target.closest("button[data-build]");
  if (!btn) return;
  let message = "";
  if (btn.dataset.act === "block") {
    message = prompt("Grund für die Sperre:", "Diese Version wird nicht mehr unterstützt.");
    if (message === null) return;
  }
  try {
    await api("/api/admin", {
      action: btn.dataset.act,
      platform: btn.dataset.build,
      versionCode: Number(btn.dataset.code),
      message,
    });
    await load();
    log("Build aktualisiert: " + btn.dataset.build + " " + btn.dataset.act);
  } catch (e) { log(e.message); }
});

// A valid cookie skips the form entirely; only a failed check shows it.
$("login").hidden = true;
$("boot").hidden = false;
load()
  .then(() => { $("boot").hidden = true; })
  .catch(() => {
    $("boot").hidden = true;
    showLogin();
    $("code").focus();
  });
