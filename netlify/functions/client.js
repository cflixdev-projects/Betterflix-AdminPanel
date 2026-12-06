// Public endpoint used by the apps on launch: records the session and answers
// with the message / block that applies to this exact install.
const { getStore, connectLambda } = require("@netlify/blobs");
const { json } = require("../../lib/auth");

const clean = (value, max) => String(value || "")
  .replace(/[^\w .:@\-]/g, "")
  .slice(0, max);

const SITE = "https://cflixdev-projects.github.io/betterflix-site/";

exports.handler = async (event) => {
  connectLambda(event);
  const q = event.queryStringParameters || {};
  const platform = q.platform === "android" ? "android"
    : q.platform === "windows" ? "windows" : "";
  if (!platform) return json(400, { ok: false });

  const install = clean(q.install, 64);
  const version = clean(q.version, 24);
  const code = parseInt(q.code, 10) || 0;
  const accountId = clean(q.account, 128);
  const accountName = clean(q.name, 64);
  const guest = q.guest === "1" || !accountId;
  const fcmToken = clean(q.fcm, 512);
  const ip = String(
    event.headers["x-nf-client-connection-ip"] ||
    (event.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown"
  ).slice(0, 60);
  const now = Date.now();

  const store = (() => { try { return getStore("betterflix-admin"); } catch (e) { return null; } })();
  if (!store) return json(200, { ok: true, blocked: false, deprecated: false, message: "", announcement: null });

  if (install) {
    const key = `sessions/${install}`;
    let previous = null;
    try { previous = await store.get(key, { type: "json" }); } catch (e) { }
    try {
      await store.setJSON(key, {
        installId: install,
        platform,
        version,
        versionCode: code,
        accountId,
        accountName,
        guest,
        ip,
        userAgent: String(event.headers["user-agent"] || "").slice(0, 160),
        fcmToken: fcmToken || previous?.fcmToken || "",
        firstSeen: previous?.firstSeen || now,
        lastSeen: now,
      });
    } catch (e) { }

    // Track opens (per install per day) for admin graph.
    try {
      const day = new Date(now).toISOString().slice(0,10);
      const dayKey = `opens/${day}/${install}`;
      const existing = await store.get(dayKey, { type: "json" });
      const times = Array.isArray(existing?.times) ? existing.times : [];
      const last = times[times.length - 1] || 0;
      // count a new open if first of day or >30 min since last
      if (!last || (now - last) > 30 * 60 * 1000) times.push(now);
      const trimmed = times.slice(-48);
      await store.setJSON(dayKey, {
        day, installId: install, platform, accountId, accountName: accountName || "",
        ts: existing?.ts || now,
        lastOpenAt: now,
        opens: trimmed.length,
        times: trimmed
      });
    } catch (e) { }
  }

  // Delivery receipt: the app reports which message it displayed.
  const seen = clean(q.seen, 80);
  if (seen && install) {
    try {
      await store.setJSON(`deliveries/${seen}/${install}`, {
        messageId: seen,
        installId: install,
        accountId,
        platform,
        at: now,
      });
    } catch (e) { }
  }

  let announcement = null;
  try {
    const { blobs } = await store.list({ prefix: "messages/" });
    for (const blob of blobs) {
      const message = await store.get(blob.key, { type: "json" });
      if (!message || message.deleted) continue;
      const platforms = message.platforms || [];
      if (platforms.length && !platforms.includes(platform)) continue;
      const target = message.target || {};
      const targeted = target.installId || target.accountId || target.guest;
      const matches = !targeted ||
        (target.installId && target.installId === install) ||
        (target.accountId && target.accountId === accountId) ||
        (target.guest === true && guest);
      if (!matches) continue;
      // Once shown on this install it is gone - unless "immer wieder" was set.
      if (message.once !== false && install) {
        try {
          if (await store.get(`deliveries/${message.id}/${install}`)) continue;
        } catch (e) { }
      }
      if (!announcement || (message.createdAt || 0) > (announcement.createdAt || 0)) {
        announcement = message;
      }
    }
  } catch (e) { }

  // Mark once-messages as delivered when we serve them. This avoids repeats
  // when the client can't report "seen" fast enough or blob reads lag.
  if (announcement && announcement.once !== false && install && announcement.id) {
    try {
      await store.setJSON(`deliveries/${announcement.id}/${install}`, {
        messageId: announcement.id,
        installId: install,
        accountId,
        platform,
        at: now,
        served: true,
      });
    } catch (e) { }
  }

  // IP/device block.
  let ipBlock = null;
  if (ip) {
    try {
      const b = await store.get(`blockedIps/${ip.replace(/[^a-zA-Z0-9.:_-]/g, "_")}`, { type: "json" });
      if (b) {
        if (b.until && b.until > 0 && b.until < now) {
          try { await store.delete(`blockedIps/${ip.replace(/[^a-zA-Z0-9.:_-]/g, "_")}`); } catch (e) { }
        } else {
          ipBlock = b;
        }
      }
    } catch (e) { }
  }

  // Account-level block/ban (set from admin panel).
  let accountBlock = null;
  if (accountId) {
    try {
      const { blobs } = await store.list({ prefix: "blockedUsers/" });
      for (const blob of blobs) {
        const b = await store.get(blob.key, { type: "json" });
        if (!b) continue;
        const uidMatch = b.uid && b.uid === accountId;
        const nameMatch = b.username && accountName && b.username.toLowerCase() === accountName.toLowerCase();
        if (!uidMatch && !nameMatch) continue;
        if (b.until && b.until > 0 && b.until < now) {
          // expired ban
          try { await store.delete(blob.key); } catch (e) { }
          continue;
        }
        accountBlock = b;
        break;
      }
    } catch (e) { }
  }

  let override = null;
  try { override = await store.get(`overrides/${platform}-${code}`, { type: "json" }); } catch (e) { }

  // Also respect builds.json status (automatic deprecation without panel click).
  if (!override) {
    try {
      const reg = await fetch(SITE + "builds.json?t=" + Date.now(), { cache: "no-store" }).then((r) => r.json());
      const build = (reg.builds || []).find((b) => b.platform === platform && b.versionCode === code);
      if (build && (build.status === "blocked" || build.status === "deprecated")) {
        override = { status: build.status, message: build.message || "" };
      }
    } catch (e) { }
  }

  // "Veraltet" becomes a normal update nudge the shipped apps already know how
  // to display, so no rebuild is needed to make the button do something.
  if (override?.status === "deprecated" && !announcement) {
    announcement = {
      id: `dep-${platform}-${code}`,
      title: "Update empfohlen",
      message: override.message ||
        "Diese Version ist veraltet. Bitte aktualisiere auf die neueste Version.",
      buttons: [{ label: "Jetzt aktualisieren", url: updateUrl || SITE }],
      once: false,
      dismissible: true,
      createdAt: override.updated || 0,
    };
  }

  const blocked = !!ipBlock || !!accountBlock || override?.status === "blocked";
  let blockedMessage = ipBlock?.message || accountBlock?.message || override?.message || "";
  const ban = ipBlock || accountBlock;
  if (ban && ban.deleted && ban.deleteAt && ban.deleteAt > now) {
    const untilText = new Date(ban.deleteAt).toLocaleString("de-DE");
    const days = Math.max(0, Math.ceil((ban.deleteAt - now) / 86400000));
    blockedMessage += `\n\nKonto ist deaktiviert und wird am ${untilText} (in ca. ${days} Tag(en)) endgueltig geloescht.`;
    blockedMessage += "\nWenn du es wiederherstellen moechtest, kontaktiere den Support innerhalb dieser Zeit.";
  } else if (ban && ban.deleted && ban.deleteAt && ban.deleteAt <= now) {
    blockedMessage += "\n\nDieses Konto wurde endgueltig geloescht.";
  } else if (ban && ban.until && ban.until > now) {
    const untilText = new Date(ban.until).toLocaleString("de-DE");
    blockedMessage += `\n\nGesperrt bis: ${untilText}.`;
  } else if (ban) {
    blockedMessage += "\n\nDiese Sperre ist dauerhaft.";
  }
  // provide direct update url for deprecated builds
  let updateUrl = "";
  try {
    const reg = await fetch(SITE + "builds.json?t=" + Date.now(), { cache: "no-store" }).then((r) => r.json());
    const candidates = (reg.builds || []).filter((b) => b.platform === platform && b.status === "active");
    const latest = candidates.sort((a,b)=>(b.versionCode||0)-(a.versionCode||0))[0];
    if (latest && latest.file) updateUrl = SITE + latest.file;
  } catch (e) { }
  return json(200, {
    ok: true,
    blocked,
    deprecated: override?.status === "deprecated",
    updateUrl,
    message: blockedMessage,
    announcement: (!blocked && announcement) ? {
      enabled: true,
      id: announcement.id,
      title: announcement.title,
      message: announcement.message,
      buttons: announcement.buttons || [],
      once: announcement.once !== false,
      dismissible: announcement.dismissible !== false,
    } : null,
  });
};
