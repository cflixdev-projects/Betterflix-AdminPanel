let state = null;
let target = null;

const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? "").replace(/[&<>"]/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]
));
const fmt = (ts) => (ts ? new Date(ts).toLocaleString("de-DE") : "-");
const ago = (ts) => {
  if (!ts) return "-";
  const min = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (min < 1) return "gerade";
  if (min < 60) return `vor ${min} min`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `vor ${hours} h`;
  return `vor ${Math.round(hours / 24)} d`;
};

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
  applyPending();
  showApp();
  render();
}

// Blob reads can lag up to ~60 s, so a 5 s refresh could overwrite a change
// the admin just made. Keep local changes for two minutes or until the
// server state catches up.
const PENDING_MS = 120000;
const pendingOverrides = new Map(); // "platform-code" -> { platform, versionCode, override, at }
const pendingMessages = new Map();  // id -> { message, at }
const pendingDeletes = new Set();

function rememberOverride(platform, versionCode, override) {
  pendingOverrides.set(platform + "-" + versionCode,
    { platform, versionCode, override, at: Date.now() });
}

function applyPending() {
  const now = Date.now();
  for (const [key, p] of pendingOverrides) {
    if (now - p.at > PENDING_MS) { pendingOverrides.delete(key); continue; }
    const current = (state.overrides || []).find(
      (o) => o.platform === p.platform && o.versionCode === p.versionCode);
    const same = p.override ? (current && current.status === p.override.status) : !current;
    if (same) { pendingOverrides.delete(key); continue; }
    state.overrides = (state.overrides || []).filter(
      (o) => !(o.platform === p.platform && o.versionCode === p.versionCode));
    if (p.override) state.overrides.push(p.override);
  }
  for (const [id, p] of pendingMessages) {
    if (now - p.at > PENDING_MS) { pendingMessages.delete(id); continue; }
    if ((state.messages || []).some((m) => m.id === id)) { pendingMessages.delete(id); continue; }
    state.messages = [p.message, ...(state.messages || [])];
  }
  state.messages = (state.messages || []).filter((m) => !pendingDeletes.has(m.id));
}

function render() {
  $("storageNote").hidden = !!state.storage;
  renderSessions();
  renderTarget();
  renderMessages();
  renderBuilds();
}

function renderSessions() {
  const sessions = state.sessions || [];
  $("noSessions").hidden = sessions.length > 0;

  // One row per account; each device it is signed in on is listed inside.
  // Guests have no account, so each guest install is its own row.
  const groups = [];
  const byKey = new Map();
  for (const session of sessions) {
    const key = session.accountId ? "acc:" + session.accountId : "guest:" + session.installId;
    if (!byKey.has(key)) {
      const group = {
        accountId: session.accountId || "",
        name: session.accountId ? (session.accountName || session.accountId) : "Gast",
        guest: !session.accountId,
        devices: [],
      };
      byKey.set(key, group);
      groups.push(group);
    }
    byKey.get(key).devices.push(session);
  }
  for (const group of groups) {
    group.devices.sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  }
  groups.sort((a, b) => (b.devices[0]?.lastSeen || 0) - (a.devices[0]?.lastSeen || 0));

  const accounts = groups.filter((g) => !g.guest).length;
  const guests = groups.filter((g) => g.guest).length;
  $("sessionCount").textContent =
    `${accounts} ${accounts === 1 ? "Konto" : "Konten"} · ${guests} Gast${guests === 1 ? "" : "e"} · ` +
    `${sessions.length} Gerät${sessions.length === 1 ? "" : "e"}`;

  const online = (session) => Date.now() - (session.lastSeen || 0) < 5 * 60 * 1000;
  $("sessions").innerHTML = groups.map((group) => {
    const latest = group.devices[0];
    const devices = group.devices.map((session) => `<div class="device-line">
        <span class="pill ${online(session) ? "online" : "offline"}">${esc(session.platform)} ${esc(session.version)}</span>
        <span class="muted">${esc(session.ip)}</span>
        <span class="muted">${fmt(session.lastSeen)}</span>
        <button data-session="${esc(session.installId)}">Nachricht</button>
      </div>`).join("");
    return `<tr>
      <td>${fmt(latest.lastSeen)}<span class="sub">${online(latest) ? "online" : "offline · " + ago(latest.lastSeen)}</span></td>
      <td>
        <strong>${esc(group.name)}</strong>${group.guest ? ' <span class="pill guest">Gast</span>' : ""}
        <span class="sub">${group.devices.length} Gerät${group.devices.length === 1 ? "" : "e"}${group.accountId ? " · " + esc(group.accountId) : ""}</span>
      </td>
      <td>${devices}</td>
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
      ? `<div class="delivery-list">${delivered.map((d) =>
          `<span>${esc(d.accountId || (d.installId || "").slice(0, 10))} · ${esc(d.platform || "")} · ${fmt(d.at)}</span>`).join("")}</div>`
      : '<div class="muted">noch nicht angezeigt</div>';
    return `<div class="message-card">
      <div class="head">
        <strong>${esc(m.title)}</strong>
        <span class="muted">${fmt(m.createdAt)}</span>
        <button class="danger" data-msg="${esc(m.id)}">Löschen</button>
      </div>
      <div>${esc(m.message)}</div>
      <div class="muted">Empfänger: <span class="target">${esc(tgt)}</span> · ${esc(platforms)} · ${m.once ? "nur einmal" : "immer wieder"}</div>
      <div class="muted">Angezeigt: ${delivered.length}</div>
      ${seen}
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
  const code = $("code").value;
  $("code").value = ""; // never keep the code in the field
  try {
    await fetch("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    }).then((r) => { if (!r.ok) throw new Error(); });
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
    const res = await api("/api/admin", {
      action: "send",
      title: form.title.value.trim(),
      message: form.message.value.trim(),
      buttons,
      platforms,
      once: form.once.checked,
      dismissible: form.dismissible.checked,
      target: target ? { installId: target.installId } : {},
    });
    // Show it immediately; the App picks it up on its next check.
    if (res.message) {
      pendingMessages.set(res.message.id, { message: res.message, at: Date.now() });
      applyPending();
      render();
    }
    form.message.value = "";
    target = null;
    renderTarget();
    log("Nachricht gesendet - die App zeigt sie beim nächsten Check (bis zu 60 s).");
  } catch (e) { log(e.message); }
});

$("messages").addEventListener("click", async (event) => {
  const btn = event.target.closest("button[data-msg]");
  if (!btn || !confirm("Nachricht löschen?")) return;
  try {
    await api("/api/admin", { action: "deleteMessage", id: btn.dataset.msg });
    pendingDeletes.add(btn.dataset.msg);
    applyPending();
    render();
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
    }).then((res) => {
      // Apply the override locally so the panel reacts immediately; the Apps
      // pick it up on their next check (Blob reads can lag up to ~60 s).
      const platform = btn.dataset.build;
      const code = Number(btn.dataset.code);
      rememberOverride(platform, code, res.override || null);
      applyPending();
      render();
    });
    log("Build aktualisiert: " + btn.dataset.build + " " + btn.dataset.act +
        " - die App übernimmt es beim nächsten Check (bis zu 60 s).");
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

// Keep the panel live: refresh every 20 s, but never while the admin types.
setInterval(() => {
  const active = document.activeElement;
  if (active && active.closest && active.closest("#composer")) return;
  if (document.getElementById("app").hidden) return;
  load().catch(() => { });
}, 5000);
