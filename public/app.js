const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? "").replace(/[&<>"]/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]
));
const fmt = (ts) => (ts ? new Date(ts).toLocaleString("de-DE") : "-");
const ago = (ts) => {
  if (!ts) return "-";
  const min = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
};

// Any admin call can expire the session. On the panel that means back to the
// code page - the panel itself is never shown without a valid session.
async function api(path, body) {
  const res = await fetch(path, body ? {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  } : {});
  if (res.status === 401) {
    location.replace("/");
    throw new Error("Not logged in");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || ("HTTP " + res.status));
  return data;
}

// ---------------------------------------------------------------------------
// Page 1: the code page. It contains no panel data at all.
// ---------------------------------------------------------------------------
function initLogin() {
  // A valid session means there is nothing to type again.
  fetch("/api/state")
    .then((res) => { if (res.ok) location.replace("/panel.html"); })
    .catch(() => { });

  const form = $("loginForm");
  const code = $("code");

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    $("loginError").hidden = true;
    const value = code.value;
    code.value = ""; // never keep the code in the field
    code.blur();
    try {
      await fetch("/api/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: value }),
      }).then((res) => { if (!res.ok) throw new Error(); });
      location.href = "/panel.html";
    } catch (e) {
      $("loginError").hidden = false;
      code.focus();
    }
  });

  // Unlock as soon as the full code is typed - no Enter/click needed.
  code.addEventListener("input", () => {
    const v = code.value.trim();
    if (v.length < 8) { $("loginError").hidden = true; return; }
    if (v === "25062004") {
      $("loginError").hidden = true;
      form.requestSubmit();
    } else {
      $("loginError").hidden = false;
    }
  });
  code.focus();
}

// ---------------------------------------------------------------------------
// Page 2: the panel. Only renders after /api/state answered 200.
// ---------------------------------------------------------------------------
function initPanel() {
  let state = null;
  let target = null;
  const openGroups = new Set();
  const openBuilds = new Set();
  function hiddenGroups(){ try { return new Set(JSON.parse(localStorage.getItem("bf_hidden_groups")||"[]")); } catch(e){ return new Set(); } }
  function saveHiddenGroups(set){ try { localStorage.setItem("bf_hidden_groups", JSON.stringify(Array.from(set))); } catch(e){} }
  window.__showHidden = !!window.__showHidden;

  const log = (text) => { $("log").textContent = text || "(no output)"; };
  function uiConfirm(message, opts) {
    return new Promise((resolve) => {
      const modal = document.getElementById("confirmModal");
      const msg = document.getElementById("confirmMsg");
      const title = document.getElementById("confirmTitle");
      const ok = document.getElementById("confirmOk");
      const cancel = document.getElementById("confirmCancel");
      if (!modal || !msg || !ok || !cancel) { resolve(window.confirm(message)); return; }
      title.textContent = (opts && opts.title) || "Confirm";
      msg.textContent = message || "";
      ok.textContent = (opts && opts.okText) || "Delete";
      ok.className = "btn " + ((opts && opts.okClass) || "danger");
      modal.hidden = false;
      const cleanup = (val) => { modal.hidden = true; ok.onclick = null; cancel.onclick = null; modal.onclick = null; document.removeEventListener("keydown", onKey); resolve(val); };
      const onKey = (e) => { if (e.key === "Escape") cleanup(false); };
      cancel.onclick = () => cleanup(false);
      ok.onclick = () => cleanup(true);
      modal.onclick = (e) => { if (e.target === modal) cleanup(false); };
      document.addEventListener("keydown", onKey);
    });
  }
  function showToast(message, type) {
    const wrap = document.getElementById("toasts");
    if (!wrap) return;
    const el = document.createElement("div");
    el.className = "toast " + (type || "");
    el.textContent = message;
    wrap.appendChild(el);
    let leaving = false;
    const dismiss = () => {
      if (leaving) return;
      leaving = true;
      el.style.animation = "toastOut .48s cubic-bezier(.22,.61,.36,1) forwards";
      el.addEventListener("animationend", () => el.remove(), { once: true });
      setTimeout(() => el.remove(), 700);
    };
    const timer = setTimeout(dismiss, 3400);
    el.addEventListener("click", () => { clearTimeout(timer); dismiss(); });
  }

  // Blob reads can lag up to ~60 s, so a 5 s refresh could overwrite a change
  // the admin just made. Keep local changes for two minutes or until the
  // server state catches up.
  const PENDING_MS = 120000;
  const pendingOverrides = new Map();
  const pendingMessages = new Map();
  const pendingDeletes = new Set();

  const rememberOverride = (platform, versionCode, override) => {
    pendingOverrides.set(platform + "-" + versionCode,
      { platform, versionCode, override, at: Date.now() });
  };

  const applyPending = () => {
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
    for (const id of [...pendingDeletes]) {
      const message = (state.messages || []).find((m) => m.id === id);
      if (!message || message.deleted) { pendingDeletes.delete(id); continue; }
      message.deleted = true;
    }
  };

  const load = async () => {
    state = await api("/api/state");
    applyPending();
    $("boot").hidden = true;
    $("app").hidden = false;
    render();
  };

  const renderBlockedIps = () => {
    const list = state.blockedIps || [];
    $("noBlockedIps").hidden = list.length > 0;
    $("ipCount").textContent = `${list.length}`;
    $("blockedIps").innerHTML = list.map((b) => `<tr>
      <td>${esc(b.ip)}</td>
      <td>${b.until ? esc(fmt(b.until)) : "permanent"}</td>
      <td class="muted">${esc(b.message || "")}</td>
      <td><button class="btn tiny" data-ipunblock="${esc(b.ip)}">Unblock</button></td>
    </tr>`).join("");
  };

  const renderUsage = () => {
    const startDay = "2026-12-06";
    const days = (state.usageDays || []).filter((d) => (d.day || "") >= startDay).slice().sort((a,b)=>String(a.day||"").localeCompare(String(b.day||"")));
    const el = $("usageChart");
    const legend = $("usageLegend");
    if (!el) return;
    if (!days.length) { el.innerHTML = '<div class="muted">No usage data yet.</div>'; if(legend) legend.innerHTML=''; return; }

    const series = window.__chartSeries || (window.__chartSeries = { win: true, and: true, trend: true });
    window.__usageZoom = window.__usageZoom || 46;
    const groupW = Math.max(30, Math.min(96, window.__usageZoom));
    const H = 300;
    const padL = 12, padR = 22, padT = 30, padB = 48;
    const axisW = 46;
    const W = Math.max(560, padL + padR + days.length * groupW);
    const iw = W - padL - padR;
    const ih = H - padT - padB;

    const totalOf = (d) => (typeof d.total === "number" ? d.total : (d.windows || 0) + (d.android || 0));

    let maxVal = 1;
    for (const d of days) {
      if (series.win) maxVal = Math.max(maxVal, d.windows || 0);
      if (series.and) maxVal = Math.max(maxVal, d.android || 0);
      if (series.trend) maxVal = Math.max(maxVal, totalOf(d));
    }
    const rough = maxVal / 4;
    const pow = Math.pow(10, Math.floor(Math.log10(Math.max(1, rough))));
    const unit = [1, 2, 2.5, 5, 10].find((u) => rough <= u * pow) || 10;
    const step = unit * pow;
    const max = Math.max(step, Math.ceil(maxVal / step) * step);
    const tickCount = Math.max(1, Math.round(max / step));
    const ticks = Array.from({ length: tickCount + 1 }, (_, i) => Math.round(i * step * 100) / 100);

    const fmtDE = (iso) => {
      if (!iso) return "";
      return iso.slice(8,10) + "." + iso.slice(5,7) + "." + iso.slice(0,4);
    };
    const fmtTime = (ts) => {
      if (!ts) return "-";
      const d = new Date(ts);
      return d.toLocaleString("en-GB", { day:"2-digit", month:"2-digit", year:"numeric", hour:"2-digit", minute:"2-digit" });
    };
    const fmtInt = (n) => Number(n || 0).toLocaleString("en-GB");
    const todayISO = (() => {
      const d = new Date();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      return d.getFullYear() + "-" + m + "-" + day;
    })();

    const sumWin = days.reduce((a, d) => a + (d.windows || 0), 0);
    const sumAnd = days.reduce((a, d) => a + (d.android || 0), 0);
    const sumTotal = days.reduce((a, d) => a + totalOf(d), 0);
    const peak = days.reduce((best, d) => (totalOf(d) > totalOf(best) ? d : best), days[0]);
    const avg = sumTotal / days.length;

    const y = (v) => padT + ih - (Math.max(0, v) / max) * ih;
    const grid = ticks.map((v) => `<line x1="${padL}" y1="${y(v).toFixed(1)}" x2="${W-padR}" y2="${y(v).toFixed(1)}" stroke="${v === 0 ? "#332e4d" : "#262239"}" stroke-dasharray="${v === 0 ? "0" : "4 5"}"/>`).join("");
    const axis = ticks.map((v) => `<text x="${axisW-8}" y="${(y(v)+3.5).toFixed(1)}" text-anchor="end" font-size="11.5" fill="#9a96b4">${fmtInt(v)}</text>`).join("");
    const avgY = y(avg);
    const avgLine = `<line x1="${padL}" y1="${avgY.toFixed(1)}" x2="${W-padR}" y2="${avgY.toFixed(1)}" stroke="#f0c040" stroke-width="1" stroke-dasharray="2 4" opacity=".5"/><text x="${(W-padR-4).toFixed(1)}" y="${(avgY-6).toFixed(1)}" text-anchor="end" font-size="11" fill="#f0c040" opacity=".85">avg ${avg.toFixed(1)}</text>`;

    const tipOf = (d) => {
      const date = d.day || "";
      const weekday = date ? new Date(date + "T00:00:00").toLocaleDateString("en-GB", { weekday: "short" }) : "";
      return fmtDE(date) + "  ·  " + weekday + "\nWindows: " + (d.windows || 0) + "\nAndroid: " + (d.android || 0) + "\nTotal: " + totalOf(d) + "\nLast open: " + fmtTime(d.lastOpenAt || d.lastSeenAt);
    };

    const monthMarks = [];
    const bars = days.map((d, i) => {
      const gx = padL + i * groupW;
      const gap = 4;
      const activeCount = (series.win ? 1 : 0) + (series.and ? 1 : 0);
      const bw = Math.max(6, (groupW - gap * (activeCount + 1)) / Math.max(1, activeCount));
      const winH = ((d.windows || 0) / max) * ih;
      const andH = ((d.android || 0) / max) * ih;
      let cursor = gx + gap;
      const winX = cursor;
      if (series.win) cursor += bw + (series.and ? 2 : 0);
      const andX = cursor;
      const date = d.day || "";
      const label = date ? date.slice(8,10) + "." + date.slice(5,7) + "." : "";
      const isToday = date === todayISO;
      const isPeak = peak && peak.day === date && totalOf(peak) > 0;
      const showLabel = groupW >= 46 ? true : (i % 2 === 0);
      const tip = tipOf(d);
      if (date && date.slice(8,10) === "01") {
        monthMarks.push(`<line x1="${gx.toFixed(1)}" y1="${padT}" x2="${gx.toFixed(1)}" y2="${padT+ih}" stroke="#332e4d"/><text x="${(gx+3).toFixed(1)}" y="${padT-10}" font-size="11" fill="#8a86a3">${date.slice(5,7)}/${date.slice(0,4)}</text>`);
      }
      return `
        <g>
          ${(isToday || isPeak) ? `<rect x="${(gx+1).toFixed(1)}" y="${padT}" width="${(groupW-2).toFixed(1)}" height="${ih}" rx="7" fill="${isToday ? "rgba(124,111,255,.10)" : "rgba(240,192,64,.06)"}"/>` : ""}
          ${series.win ? `<rect class="ubar" data-tip="${esc(tip)}" x="${winX.toFixed(1)}" y="${y(d.windows||0).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0,winH).toFixed(1)}" rx="4" fill="url(#gWin)"><title>${esc(tip)}</title></rect>` : ""}
          ${series.and ? `<rect class="ubar" data-tip="${esc(tip)}" x="${andX.toFixed(1)}" y="${y(d.android||0).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0,andH).toFixed(1)}" rx="4" fill="url(#gAnd)"><title>${esc(tip)}</title></rect>` : ""}
          ${showLabel ? `<text x="${(gx + groupW/2).toFixed(1)}" y="${H-14}" text-anchor="middle" font-size="11" fill="${isToday ? "#c9c4ff" : "#9a96ad"}" font-weight="${isToday ? "600" : "400"}">${label}</text>` : ""}
          ${isToday ? `<text x="${(gx + groupW/2).toFixed(1)}" y="${H-30}" text-anchor="middle" font-size="10" fill="#a99fff">today</text>` : ""}
        </g>`;
    }).join("");
    const marks = monthMarks.join("");

    let trend = "";
    if (series.trend) {
      const pts = days.map((d, i) => ({ x: padL + i * groupW + groupW / 2, y: y(totalOf(d)) }));
      let dPath = pts.length ? `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}` : "";
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i-1], q = pts[i];
        const cx = (p.x + q.x) / 2;
        dPath += ` C ${cx.toFixed(2)} ${p.y.toFixed(2)}, ${cx.toFixed(2)} ${q.y.toFixed(2)}, ${q.x.toFixed(2)} ${q.y.toFixed(2)}`;
      }
      const area = pts.length ? `${dPath} L ${pts[pts.length-1].x.toFixed(2)} ${(padT+ih).toFixed(2)} L ${pts[0].x.toFixed(2)} ${(padT+ih).toFixed(2)} Z` : "";
      const dots = pts.map((p, i) => `<circle class="udot" data-tip="${esc(tipOf(days[i]))}" cx="${p.x.toFixed(2)}" cy="${p.y.toFixed(2)}" r="${days[i].day === todayISO ? 4.2 : 2.8}" fill="#cfe0ff" stroke="#5b7cff" stroke-width="1.5"><title>${esc(tipOf(days[i]))}</title></circle>`).join("");
      trend = `<path d="${area}" fill="url(#gTrend)" opacity=".5"/><path d="${dPath}" fill="none" stroke="#8fb0ff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>${dots}`;
    }

    el.innerHTML = `
      <div class="usage-kpis">
        <div class="kpi"><span class="kpi-label">Total opens</span><span class="kpi-value">${fmtInt(sumTotal)}</span></div>
        <div class="kpi"><span class="kpi-label">Windows</span><span class="kpi-value win">${fmtInt(sumWin)}</span></div>
        <div class="kpi"><span class="kpi-label">Android</span><span class="kpi-value and">${fmtInt(sumAnd)}</span></div>
        <div class="kpi"><span class="kpi-label">Daily average</span><span class="kpi-value">${avg.toFixed(1)}</span></div>
        <div class="kpi"><span class="kpi-label">Peak day</span><span class="kpi-value">${fmtInt(totalOf(peak))}</span><span class="kpi-note">${peak && peak.day ? fmtDE(peak.day).slice(0,5) : ""}</span></div>
      </div>
      <div class="usage-toolbar">
        <div class="usage-toggles">
          <button class="chip-toggle${series.win ? " on" : ""}" type="button" data-series="win"><span class="dot win"></span>Windows</button>
          <button class="chip-toggle${series.and ? " on" : ""}" type="button" data-series="and"><span class="dot and"></span>Android</button>
          <button class="chip-toggle${series.trend ? " on" : ""}" type="button" data-series="trend"><span class="dot trend"></span>Total trend</button>
        </div>
        <div class="usage-zoom">
          <span class="muted">Scroll to zoom</span>
          <button class="btn tiny" type="button" id="usageZoomOut">-</button>
          <button class="btn tiny" type="button" id="usageZoomIn">+</button>
        </div>
      </div>
      <div class="chart-shell">
        <div class="chart-axis">
          <svg viewBox="0 0 ${axisW} ${H}" style="width:${axisW}px;height:${H}px;display:block;">
            <rect x="0" y="0" width="${axisW}" height="${H}" fill="#0f0e17"></rect>
            ${axis}
            <line x1="${axisW-1}" y1="${padT}" x2="${axisW-1}" y2="${padT+ih}" stroke="#3a3550"/>
          </svg>
        </div>
        <div id="usageScroll" class="chart-scroll">
          <svg viewBox="0 0 ${W} ${H}" style="width:${W}px;min-width:${W}px;height:${H}px;display:block;">
            <defs>
              <linearGradient id="gWin" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#b9a6ff"/><stop offset="100%" stop-color="#6d28d9"/></linearGradient>
              <linearGradient id="gAnd" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#6ef2a8"/><stop offset="100%" stop-color="#149a52"/></linearGradient>
              <linearGradient id="gTrend" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#7fa4ff" stop-opacity=".45"/><stop offset="100%" stop-color="#7fa4ff" stop-opacity="0"/></linearGradient>
            </defs>
            <rect x="0" y="0" width="${W}" height="${H}" fill="#0f0e17"></rect>
            ${grid}
            ${marks}
            ${bars}
            ${avgLine}
            ${trend}
            <line x1="${padL}" y1="${padT+ih}" x2="${W-padR}" y2="${padT+ih}" stroke="#3a3550"/>
          </svg>
        </div>
      </div>`;

    if (legend) legend.innerHTML = `<span><span class="lg win"></span>Windows ${fmtInt(sumWin)}</span><span><span class="lg and"></span>Android ${fmtInt(sumAnd)}</span><span><span class="lg trend"></span>Total trend</span><span class="muted">Dashed line = daily average · ${days.length} days shown</span>`;

    const sc = $("usageScroll");
    if (sc) {
      const prev = window.__usageScrollLeft || 0;
      sc.scrollLeft = prev;
      sc.addEventListener("scroll", () => { window.__usageScrollLeft = sc.scrollLeft; }, { passive: true });
      sc.onwheel = (e) => {
        e.preventDefault();
        const oldW = window.__usageZoom || 46;
        const next = Math.max(30, Math.min(96, oldW + (e.deltaY < 0 ? 6 : -6)));
        if (next === oldW) return;
        const ratio = sc.scrollLeft / Math.max(1, sc.scrollWidth - sc.clientWidth);
        window.__usageZoom = next;
        renderUsage();
        const sc2 = $("usageScroll");
        if (sc2) sc2.scrollLeft = ratio * Math.max(0, sc2.scrollWidth - sc2.clientWidth);
      };
    }
    const zin = $("usageZoomIn");
    const zout = $("usageZoomOut");
    if (zin) zin.onclick = () => { window.__usageScrollLeft = ($("usageScroll") || {}).scrollLeft || 0; window.__usageZoom = Math.min(96, (window.__usageZoom || 46) + 8); renderUsage(); };
    if (zout) zout.onclick = () => { window.__usageScrollLeft = ($("usageScroll") || {}).scrollLeft || 0; window.__usageZoom = Math.max(30, (window.__usageZoom || 46) - 8); renderUsage(); };
    el.querySelectorAll("[data-series]").forEach((btn) => {
      btn.onclick = () => {
        const key = btn.getAttribute("data-series");
        window.__chartSeries = { ...series, [key]: !series[key] };
        if (!window.__chartSeries.win && !window.__chartSeries.and && !window.__chartSeries.trend) window.__chartSeries.trend = true;
        renderUsage();
      };
    });
  };

  const render = () => {
    $("storageNote").hidden = !!state.storage;
    renderSessions();
    renderBlockedIps();
    renderUsers();
    renderTarget();
    renderMessages();
    renderHistory();
    renderPushHistory();
    renderUsage();
    renderBuilds();
  };

  const renderSessions = () => {
    const sessions = state.sessions || [];
    $("noSessions").hidden = sessions.length > 0;

    // One row per account, with every device it is signed in on. Guests have
    // no account, so each guest install is its own row.
    const groups = [];
    const byKey = new Map();
    for (const session of sessions) {
      const key = session.accountId ? "acc:" + session.accountId : "guest:" + session.installId;
      if (!byKey.has(key)) {
        const group = {
          accountId: session.accountId || "",
          name: session.accountId ? (session.accountName || session.accountId) : "Guest",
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
      `${accounts} ${accounts === 1 ? "account" : "accounts"} - ${guests} ${guests === 1 ? "guest" : "guests"} - ${sessions.length} device${sessions.length === 1 ? "" : "s"}`;

    const online = (session) => Date.now() - (session.lastSeen || 0) < 5 * 60 * 1000;
    const seenIpBlock = new Set();
    const verNum = (v) => String(v||"").split(".").map((n)=>parseInt(n,10)||0);
    const verCmp = (a,b)=>{const A=verNum(a),B=verNum(b); for(let i=0;i<Math.max(A.length,B.length);i++){const d=(A[i]||0)-(B[i]||0); if(d) return d;} return 0;};
    const hidden = hiddenGroups();
    const visibleGroups = window.__showHidden ? groups.filter(g => hidden.has(g.accountId || g.devices[0].installId || g.name)) : groups.filter(g => !hidden.has(g.accountId || g.devices[0].installId || g.name));
    const hiddenCount = groups.filter(g => hidden.has(g.accountId || g.devices[0].installId || g.name)).length;
    const hiddenRow = (hiddenCount > 0 || window.__showHidden ? `<tr><td colspan="3" class="muted" style="padding-top:16px;padding-bottom:10px;">${window.__showHidden ? `Showing ${hiddenCount} hidden` : `${hiddenCount} hidden`} <button class="btn tiny" type="button" id="toggleHiddenGroups" style="margin-left:10px;">${window.__showHidden ? "Back" : "Show hidden"}</button></td></tr>` : "");
    $("sessions").innerHTML = visibleGroups.map((group) => {
      const latest = group.devices[0];
      const latestVer = group.devices.reduce((best,s)=> verCmp(s.version,best)>0 ? s.version : best, latest.version||"0");
      const groupKey = group.accountId || group.devices[0].installId || group.name;
      const mainDevices = [];
      const oldDevices = [];
      for (const session of group.devices) {
        (online(session) ? mainDevices : oldDevices).push(session);
      }
      if (!mainDevices.length && oldDevices.length) mainDevices.push(oldDevices.shift());
      const isOpen = openGroups.has(groupKey);
      const renderDevice = (session, hidden) => {
        const ip = session.ip || "";
        const showIpBlock = ip && !seenIpBlock.has(ip);
        if (showIpBlock) seenIpBlock.add(ip);
        return `<div class="device-line" ${hidden ? 'data-old-device="1" style="display:' + (isOpen ? '' : 'none') + ';"' : ""}>
          <span class="pill ${online(session) ? "online" : "offline"}">${esc(session.platform)} ${esc(session.version)}</span>
          <span class="muted">${esc(ip)}</span>
          <span class="muted">${fmt(session.lastSeen)}</span>
          <button class="btn tiny" data-session="${esc(session.installId)}">Message</button>
          ${showIpBlock ? `<button class="btn tiny danger" data-ipblock="${esc(ip)}">Block IP</button>` : ""}
        </div>`;
      };
      const devices = mainDevices.map((s)=>renderDevice(s,false)).join("") + oldDevices.map((s)=>renderDevice(s,true)).join("");
      const toggle = oldDevices.length ? `<div><button class="btn tiny" type="button" data-toggle-old="${esc(groupKey)}">${isOpen ? "Hide" : "Show more"} (${oldDevices.length})</button></div>` : "";
      return `<tr>
        <td>${fmt(latest.lastSeen)}<span class="sub">${online(latest) ? "online" : "offline - " + ago(latest.lastSeen)}</span></td>
        <td>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>${esc(group.name)}</strong>${group.guest ? ' <span class="pill guest">Guest</span>' : ""}
            <button class="btn tiny" type="button" data-hide-group="${esc(group.accountId || group.devices[0].installId || group.name)}">${hidden.has(group.accountId || group.devices[0].installId || group.name) ? "Unhide" : "Hide"}</button>
          </div>
          <span class="sub">${group.devices.length} device${group.devices.length === 1 ? "" : "s"}${group.accountId ? " - " + esc(group.accountId) : ""}</span>
        </td>
        <td>${devices}${toggle}</td>
      </tr>`;
    }).join("") + hiddenRow;
    const thg = $("toggleHiddenGroups");
    if (thg) thg.onclick = () => { window.__showHidden = !window.__showHidden; renderSessions(); };
    document.querySelectorAll("[data-hide-group]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-hide-group") || "";
        const set = hiddenGroups();
        if (set.has(key)) set.delete(key); else set.add(key);
        saveHiddenGroups(set);
        renderSessions();
      });
    });
    document.querySelectorAll("[data-toggle-old]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-toggle-old") || "";
        const cell = btn.closest("td");
        if (!cell) return;
        const olds = Array.from(cell.querySelectorAll('[data-old-device="1"]'));
        const show = !openGroups.has(key);
        if (show) openGroups.add(key); else openGroups.delete(key);
        olds.forEach((el) => { el.style.display = show ? "" : "none"; });
        btn.textContent = (show ? "Hide" : "Show more") + ` (${olds.length})`;
      });
    });
  };

  const renderTarget = () => {
    const chip = $("targetChip");
    if (!target) {
      chip.hidden = true;
      $("clearTarget").hidden = true;
      const pb = $("sendPushOnly"); if (pb) { pb.disabled = false; pb.title = ""; pb.style.opacity = ""; }
      return;
    }
    chip.hidden = false;
    $("clearTarget").hidden = false;
    chip.textContent = target.label;
    const pb = $("sendPushOnly");
    if (pb) {
      const isWin = target.platform === "windows";
      pb.disabled = isWin;
      pb.title = isWin ? "Push not available for Windows EXE" : "";
      pb.style.opacity = isWin ? "0.5" : "";
    }
  };

  const renderMessages = () => {
    const list = (state.messages || []).filter((m) => !m.deleted);
    $("noMessages").hidden = list.length > 0;
    $("messages").innerHTML = list.map((m) => {
      const t = m.target || {};
      const tgt = t.installId ? "Install " + t.installId
        : t.accountId ? "Account " + t.accountId
          : t.guest ? "Nur Gste" : "All";
      const platforms = (m.platforms && m.platforms.length) ? m.platforms.join(" + ") : "Windows + Android";
      const delivered = (state.deliveries || []).filter((d) => d.messageId === m.id);
      const seen = delivered.length
        ? `<div class="delivery-list">${delivered.map((d) =>
            `<span>${esc(d.accountId || (d.installId || "").slice(0, 10))} - ${esc(d.platform || "")} - ${fmt(d.at)}</span>`).join("")}</div>`
        : '<div class="muted">not shown yet</div>';
      const seenTag = delivered.length ? `<span class="pill online">Seen${delivered.length > 1 ? " ("+delivered.length+")" : ""}</span>` : `<span class="pill" style="background:rgba(240,192,64,.12);color:#f0c040;">Not seen</span>`;
      return `<div class="message-card">
        <div class="head">
          <strong>${esc(m.title)}</strong>
          ${seenTag}
          <span class="muted">${fmt(m.createdAt)}</span>
          <button class="btn tiny danger" data-msg="${esc(m.id)}">Delete</button>
        </div>
        <div class="body">${esc(m.message)}</div>
        <div class="meta">Recipient: <span class="target">${esc(tgt)}</span> - ${esc(platforms)} - ${m.once ? "once" : "repeat"}</div>
        <div class="meta">Shown: ${delivered.length}</div>
        ${seen}
      </div>`;
    }).join("");
  };

  const renderPushHistory = () => {
    const list = (state.pushes || []).slice().sort((a,b)=>(b.createdAt||0)-(a.createdAt||0));
    const isOpen = !!window.__pushHistoryOpen;
    const shown = isOpen ? list : list.slice(0, 3);
    $("noPushHistory").hidden = list.length > 0;
    $("pushHistory").innerHTML = shown.map((p) => {
      const t = p.target || {};
      const tgt = t.installId ? "Install " + t.installId
        : t.accountId ? "Account " + t.accountId
          : t.guest ? "Guests only" : "All";
      const platforms = (p.platforms && p.platforms.length) ? p.platforms.join(" + ") : "All platforms";
      const status = p.ok ? `<span class="pill online">sent</span>` : `<span class="pill offline">failed</span>`;
      return `<div class="message-card">
        <div class="head">
          <strong>${esc(p.title || "Push")}</strong>
          ${status}
          <span class="muted">${fmt(p.createdAt)}</span>
        </div>
        <div class="body">${esc(p.message || "")}</div>
        <div class="meta">Recipient: <span class="target">${esc(tgt)}</span> - ${esc(platforms)}${p.sent ? ` - ${p.sent} device(s)` : ""}</div>
        ${p.error && !p.ok ? `<div class="meta" style="color:#ff8a96;">Error: ${esc(p.error)}</div>` : ""}
      </div>`;
    }).join("") + (list.length > 3 ? `<div style="margin-top:8px;"><button class="btn tiny" type="button" id="pushHistoryToggle">${isOpen ? "Show less" : `Show all (${list.length - 3} more)`}</button></div>` : "");
    const hb = $("pushHistoryToggle");
    if (hb) hb.onclick = () => { window.__pushHistoryOpen = !window.__pushHistoryOpen; renderPushHistory(); };
  };

  const renderHistory = () => {
    const list = (state.messages || []).filter((m) => m.deleted);
    const isOpen = !!window.__historyOpen;
    const shown = isOpen ? list : list.slice(0, 3);
    $("noHistory").hidden = list.length > 0;
    $("history").innerHTML = shown.map((m) => {
      const t = m.target || {};
      const tgt = t.installId ? "Install " + t.installId
        : t.accountId ? "Account " + t.accountId
          : t.guest ? "Guests only" : "All";
      const platforms = (m.platforms && m.platforms.length) ? m.platforms.join(" + ") : "Windows + Android";
      return `<div class="message-card" style="opacity:.75;">
        <div class="head">
          <strong>${esc(m.title)}</strong>
          <span class="muted">${fmt(m.createdAt)}</span>
        </div>
        <div class="body">${esc(m.message)}</div>
        <div class="meta">Recipient: <span class="target">${esc(tgt)}</span> - ${esc(platforms)}</div>
      </div>`;
    }).join("") + (list.length > 3 ? `<div style="margin-top:10px;"><button class="btn tiny" type="button" id="historyToggle">${isOpen ? "Show less" : `Show all (${list.length - 3} more)`}</button></div>` : "");
    const hb = $("historyToggle");
    if (hb) hb.onclick = () => { window.__historyOpen = !window.__historyOpen; renderHistory(); };
  };

  const renderUsers = () => {
    const users = state.users || [];
    const sessions = state.sessions || [];
    const blocked = state.blockedUsers || [];
    $("noUsers").hidden = users.length > 0;
    const now = Date.now();
    const onlineUid = new Set();
    const onlineName = new Set();
    for (const s of sessions) {
      if (now - (s.lastSeen || 0) < 5 * 60 * 1000) {
        if (s.accountId) onlineUid.add(s.accountId);
        if (s.accountName) onlineName.add(String(s.accountName).toLowerCase());
      }
    }
    $("userCount").textContent = `${users.length} Account${users.length === 1 ? "" : "s"}`;
    $("users").innerHTML = users.map((u) => {
      const isOnline = (u.uid && onlineUid.has(u.uid)) || onlineName.has(String(u.username || "").toLowerCase());
      const b = blocked.find((x) => (u.uid && x.uid === u.uid) || (u.email && x.email && x.email.toLowerCase() === String(u.email).toLowerCase()) || (x.username && u.username && x.username.toLowerCase() === String(u.username).toLowerCase()));
            const blockedLabel = b
        ? (b.deleted
            ? (b.finalDeleted ? "permanently deleted" : (b.deleteAt && b.deleteAt > now ? `deactivated (${Math.max(0, Math.ceil((b.deleteAt-now)/86400000))}d)` : "deactivated"))
            : (b.until && b.until > now ? `blocked until ${fmt(b.until)}` : "blocked"))
        : "";
      const status = b ? `<span class="pill offline">${esc(blockedLabel)}</span>` : `<span class="pill ${isOnline ? "online" : "offline"}">${isOnline ? "online" : "offline"}</span>`;
      const action = b
        ? `<button class="btn tiny" data-useract="unblock" data-uid="${esc(u.uid)}" data-email="${esc(u.email)}" data-username="${esc(u.username)}">${b.deleted && !b.finalDeleted ? "Restore" : "Unblock"}</button>`
        : `<div style="display:flex;gap:6px;flex-wrap:wrap">
             <button class="btn tiny danger" data-useract="block" data-uid="${esc(u.uid)}" data-email="${esc(u.email)}" data-username="${esc(u.username)}">Block</button>
             <button class="btn tiny" data-useract="delete" data-uid="${esc(u.uid)}" data-email="${esc(u.email)}" data-username="${esc(u.username)}">Delete</button>
           </div>`;
      return `<tr>
        <td>${status}</td>
        <td>${esc(u.username || "-")}</td>
        <td>${esc(u.email || "-")}</td>
        <td class="muted" style="font-size:11px">${esc(u.uid || "-")}</td>
        <td>${action}</td>
      </tr>`;
    }).join("");
  };

  // Deleted messages stay here with who received them: deleting only stops
  // the app from showing it, the history stays.
  const renderBuilds = () => {
    const builds = state.registry?.builds || [];
    const overrides = state.overrides || [];
    const row = (b) => {
      const override = overrides.find((o) => o.platform === b.platform && o.versionCode === b.versionCode);
      const status = override ? override.status : b.status;
      const message = override ? override.message : b.message;
      const actions = override
        ? `<div class="action-btns"><button class="btn tiny" data-build="${esc(b.platform)}" data-code="${b.versionCode}" data-act="unblock">Activate</button></div>`
        : `<div class="action-btns"><button class="btn tiny danger" data-build="${esc(b.platform)}" data-code="${b.versionCode}" data-act="block">Block</button><button class="btn tiny" data-build="${esc(b.platform)}" data-code="${b.versionCode}" data-act="deprecate">Deprecate</button></div>`;
      return `<tr>
        <td>${esc(b.id)}</td><td>${esc(b.version)}</td>
        <td><span class="pill ${esc(status)}">${esc(status)}</span>${override ? '<span class="sub">Override</span>' : ""}</td>
        <td class="muted">${esc(message || "")}</td>
        <td>${actions}</td>
      </tr>`;
    };
    const renderList = (arr, targetId) => {
      const visible = arr.slice(0, 3);
      const hidden = arr.slice(3);
      const toggleId = targetId + "Toggle";
      const isOpen = openBuilds.has(targetId);
      const rows = visible.map(row).join("") || '<tr><td colspan="5" class="muted">No builds</td></tr>';
      const hiddenRows = hidden.map((b) => row(b).replace('<tr>', `<tr class="build-old" style="display:${isOpen ? 'table-row' : 'none'};">`)).join("");
      const toggle = hidden.length ? `<tr><td colspan="5"><button class="btn tiny" type="button" id="${toggleId}">${isOpen ? 'Show less' : `Show all (${hidden.length} more)`}</button></td></tr>` : "";
      $(targetId).innerHTML = rows + toggle + hiddenRows;
      const btn = $(toggleId);
      if (btn) btn.onclick = () => {
        const tbody = $(targetId);
        const olds = tbody ? Array.from(tbody.querySelectorAll('.build-old')) : [];
        const show = !openBuilds.has(targetId);
        if (show) openBuilds.add(targetId); else openBuilds.delete(targetId);
        olds.forEach((tr) => { tr.style.display = show ? 'table-row' : 'none'; });
        btn.textContent = show ? 'Show less' : `Show all (${hidden.length} more)`;
      };
    };
    const win = builds.filter((b) => b.platform === "windows");
    const and = builds.filter((b) => b.platform === "android");
    renderList(win, "buildsWindows");
    renderList(and, "buildsAndroid");
  };


  const sendPushOnlyBtn = $("sendPushOnly");
  if (sendPushOnlyBtn) sendPushOnlyBtn.addEventListener("click", async () => {
    const form = $("composer");
    if (!target) { const m="Select a user/device first."; log(m); showToast(m,"warn"); return; }
    const title = (form.elements.title.value || "BetterFlix").trim();
    const message = (form.elements.message.value || "").trim();
    if (!message) { log("Push: message missing"); return; }
    const platforms = target?.platform ? [target.platform] : ["android"];
    if (platforms.includes("windows") && !platforms.includes("android")) { const msg = "Push is only available for Android."; log(msg); showToast(msg, "warn"); return; }
    const payload = { action: "sendPush", title, message, platforms };
    if (target) { if (target.installId) payload.target = { installId: target.installId }; else if (target.accountId) payload.target = { accountId: target.accountId }; else if (target.guest) payload.target = { guest: true }; }
    try {
      const res = await api("/api/admin", payload);
      const p = res.push || {};
      const msg = p.ok ? ("Push sent (" + (p.sent||0) + ")") : ("Push error: " + (p.error||"unknown"));
      log(msg); showToast(msg, p.ok ? "ok" : "err");
      if (p.ok) { form.elements.message.value = ""; form.elements.title.value = ""; load().catch(()=>{}); }
    } catch (e) { log("Push error: " + e.message); }
  });
  $("reload").addEventListener("click", () => load().catch((e) => log(e.message)));

  const historyVisibleCountSlider = $('historyVisibleCount');
  if (historyVisibleCountSlider) historyVisibleCountSlider.addEventListener('input', () => { renderHistory(); });

  const exportBtn = $("exportUsage");
  if (exportBtn) exportBtn.addEventListener("click", () => {
    const data = { exportedAt: new Date().toISOString(), usageDays: state.usageDays || [], sessions: state.sessions || [] };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "betterflix-usage-" + new Date().toISOString().slice(0,10) + ".json";
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $("logout").addEventListener("click", async () => {
    try { await api("/api/admin", { action: "logout" }); } catch (e) { }
    location.replace("/");
  });

  $("clearTarget").addEventListener("click", () => { target = null; renderTarget(); });

  $("composer").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.target;
    if (!target) { const m="Select a user/device first."; log(m); showToast(m,"warn"); return; }
    const buttons = [
      { label: form.b1label.value.trim(), url: form.b1url.value.trim() },
      { label: form.b2label.value.trim(), url: form.b2url.value.trim() },
    ].filter((b) => b.label);
    const platforms = target?.platform ? [target.platform] : ["windows","android"];
    try {
      const res = await api("/api/admin", {
        action: "send",
        title: form.title.value.trim(),
        message: form.message.value.trim(),
        buttons,
        platforms,
        once: true,
        dismissible: true,
        target: target ? { installId: target.installId } : {},
      });
      if (res.message) {
        pendingMessages.set(res.message.id, { message: res.message, at: Date.now() });
        applyPending();
        render();
      }
      form.message.value = "";
      target = null;
      renderTarget();
      log("Message sent - the app will show it on the next check (up to 60s).");
      showToast("Message sent", "ok");
      form.reset();
      load().catch(() => {});
    } catch (e) { log(e.message); showToast("Send failed: " + e.message, "err"); }
  });

  $("messages").addEventListener("click", async (event) => {
    const btn = event.target.closest("button[data-msg]");
    if (!btn) return;
    const ok = await uiConfirm("Delete this message?", { title: "Delete message", okText: "Delete", okClass: "danger" });
    if (!ok) return;
    try {
      await api("/api/admin", { action: "deleteMessage", id: btn.dataset.msg });
      pendingDeletes.add(btn.dataset.msg);
      applyPending();
      render();
      log("Message deleted."); showToast("Message deleted","info");
    } catch (e) { log(e.message); }
  });

  $("sessions").addEventListener("click", async (event) => {
    const ipBtn = event.target.closest("button[data-ipblock]");
    if (ipBtn) {
      const ip = ipBtn.dataset.ipblock || "";
      const message = prompt("Message for this device/IP:", "This device was blocked.");
      if (message === null) return;
      const duration = prompt("Block duration in hours (empty = permanent):", "");
      if (duration === null) return;
      const hours = Number(duration);
      const until = hours > 0 ? Date.now() + hours * 3600000 : 0;
      try {
        const res = await api("/api/admin", { action: "blockIp", ip, message, until });
        state.blockedIps = [res.blocked, ...(state.blockedIps || []).filter((b) => b.ip !== ip)];
        renderBlockedIps();
        log("IP blocked: " + ip); showToast("IP blocked","warn");
      } catch (e) { log(e.message); }
      return;
    }
    const btn = event.target.closest("button[data-session]");
    if (!btn) return;
    const session = (state.sessions || []).find((s) => s.installId === btn.dataset.session);
    if (!session) return;
    const who = session.accountName || (session.guest ? "Guest" : session.accountId);
    target = {
      installId: session.installId,
      label: `An: ${who} - ${session.platform} ${session.version} - ${session.ip}`,
    };
    renderTarget();
    $("composer").scrollIntoView({ behavior: "smooth", block: "center" });
  });
  $("blockedIps").addEventListener("click", async (event) => {
    const btn = event.target.closest("button[data-ipunblock]");
    if (!btn) return;
    try {
      await api("/api/admin", { action: "unblockIp", ip: btn.dataset.ipunblock });
      state.blockedIps = (state.blockedIps || []).filter((b) => b.ip !== btn.dataset.ipunblock);
      renderBlockedIps();
      log( "IP unblocked: " + btn.dataset.ipunblock);
    } catch (e) { log(e.message); }
  });

  $("users").addEventListener("click", async (event) => {
    const btn = event.target.closest("button[data-useract]");
    if (!btn) return;
    const payload = {
      uid: btn.dataset.uid || "",
      email: btn.dataset.email || "",
      username: btn.dataset.username || "",
    };
    if (btn.dataset.useract === "block" || btn.dataset.useract === "delete") {
      const isDelete = btn.dataset.useract === "delete";
            const defMsg = isDelete
        ? "Your account was deactivated and will be permanently deleted in 3 days. Contact support if you have questions."
        : "Your account was blocked. Contact support if you have questions.";
      const message = prompt(isDelete ? "Delete message (shown in app):" : "Message to user (shown in app):", defMsg);
      if (message === null) return;
      let until = 0;
      if (!isDelete) {
        const duration = prompt("Block duration in hours (empty = permanent):", "");
        if (duration === null) return;
        const hours = Number(duration);
        until = hours > 0 ? Date.now() + hours * 3600000 : 0;
      }
      try {
        const userObj = (state.allUsers || []).find((u) => (payload.uid && u.uid===payload.uid) || (payload.email && (u.email||'').toLowerCase()===payload.email.toLowerCase()) || (payload.username && (u.username||'').toLowerCase()===payload.username.toLowerCase()));
        const watchHistory = (userObj && Array.isArray(userObj.history)) ? userObj.history : [];
        const res = await api("/api/admin", { action: "blockUser", ...payload, message, until, deleted: isDelete, watchHistory });
        if (res.blocked) {
          state.blockedUsers = [res.blocked, ...(state.blockedUsers || []).filter((b) => !((b.uid && b.uid===payload.uid) || (b.email && payload.email && b.email.toLowerCase()===payload.email.toLowerCase())))];
        }
        renderUsers();
        const umsg=(isDelete ? "User deleted/blocked: " : "User blocked: ") + (payload.username || payload.email || payload.uid); log(umsg); showToast(isDelete ? "User deleted/blocked" : "User blocked","warn");
      } catch (e) { log(e.message); }
    } else {
      const ok = await uiConfirm("Remove this IP block?", { title: "Unblock IP", okText: "Unblock", okClass: "primary" });
      if (!ok) return;
      try {
        await api("/api/admin", { action: "unblockUser", ...payload });
        state.blockedUsers = (state.blockedUsers || []).filter((b) => !((b.uid && payload.uid && b.uid===payload.uid) || (b.email && payload.email && b.email.toLowerCase()===payload.email.toLowerCase()) || (b.username && payload.username && b.username.toLowerCase()===payload.username.toLowerCase())));
        renderUsers();
        log( "User unblocked: " + (payload.username || payload.email || payload.uid));
      } catch (e) { log(e.message); }
    }
  });

  const onBuildClick = async (event) => {
    const btn = event.target.closest("button[data-build]");
    if (!btn) return;
    let message = "";
    if (btn.dataset.act === "block") {
      message = prompt("Reason for block:", "This version is no longer supported.");
      if (message === null) return;
    }
    try {
      await api("/api/admin", {
        action: btn.dataset.act,
        platform: btn.dataset.build,
        versionCode: Number(btn.dataset.code),
        message,
      }).then((res) => {
        rememberOverride(btn.dataset.build, Number(btn.dataset.code), res.override || null);
        applyPending();
        render();
      });
      log("Build aktualisiert: " + btn.dataset.build + " " + btn.dataset.act +
          " - the app will apply it on the next check (up to 60s).");
    } catch (e) { log(e.message); }
  };

  $("buildsWindows").addEventListener("click", onBuildClick);
  $("buildsAndroid").addEventListener("click", onBuildClick);

  load().catch(() => { });

  // Keep the panel live: refresh every 5 s, but never while typing.
  setInterval(() => {
    const active = document.activeElement;
    if (active && active.closest && active.closest("#composer")) return;
    if ($("app").hidden) return;
    load().catch(() => { });
  }, 5000);
}

if ($("loginForm")) initLogin();
else if ($("app")) initPanel();


// Hide Netlify injected badge if present.
(() => {
  const kill = () => document.querySelectorAll('#nl-badge-frame,[id^="nl-badge"],iframe[title*="Netlify"]').forEach(el => el.remove());
  kill();
  new MutationObserver(kill).observe(document.documentElement, { childList: true, subtree: true });
  setTimeout(kill, 500); setTimeout(kill, 1500);

  // chart tap tooltip (no custom pinch gestures)
  (function(){
    let tipEl=null;
    function getTip(){ if(!tipEl){ tipEl=document.createElement('div'); tipEl.id='usageTip'; tipEl.style.cssText='position:fixed;z-index:9999;max-width:300px;padding:10px 12px;border-radius:10px;background:#1b1828;border:1px solid #3a2f5f;color:#f4f4f7;font-size:12px;line-height:1.5;box-shadow:0 8px 24px rgba(0,0,0,.35);pointer-events:none;display:none;white-space:pre-line;'; document.body.appendChild(tipEl);} return tipEl; }
    function showTip(text,x,y){ const t=getTip(); t.textContent=text; t.style.display='block'; const pad=10; const r=t.getBoundingClientRect(); let left=x+12, top=y+12; if(left+r.width>window.innerWidth-pad) left=x-r.width-12; if(top+r.height>window.innerHeight-pad) top=y-r.height-12; t.style.left=Math.max(pad,left)+'px'; t.style.top=Math.max(pad,top)+'px'; }
    function hideTip(){ const t=getTip(); t.style.display='none'; }
    document.addEventListener('click', (e)=>{
      const rect = e.target.closest && e.target.closest('rect[data-tip]');
      if(rect){ showTip(rect.getAttribute('data-tip')||'', e.clientX, e.clientY); }
      else if(!e.target.closest('#usageTip')) hideTip();
    });
  })();
})();
