const crypto = require("crypto");
const { getStore, connectLambda } = require("@netlify/blobs");
const { json, isAuthed } = require("../../lib/auth");
const { deleteFirebaseAuthUser, sendBanEmail, sendFcm } = require("../../lib/notify");
const { sign } = require("../../lib/restore");

exports.handler = async (event) => {
  if (!isAuthed(event)) return json(401, { ok: false });
  connectLambda(event);
  if (event.httpMethod !== "POST") return json(405, { ok: false });

  let payload = {};
  try { payload = JSON.parse(event.body || "{}"); } catch (e) { return json(400, { ok: false }); }

  let store = null;
  try { store = getStore("betterflix-admin"); } catch (e) {
    return json(503, { ok: false, error: "storage not connected" });
  }
  const action = payload.action;

  if (action === "block" || action === "deprecate" || action === "unblock") {
    const platform = payload.platform === "android" ? "android" : "windows";
    const versionCode = parseInt(payload.versionCode, 10) || 0;
    const key = `overrides/${platform}-${versionCode}`;
    if (action === "unblock") {
      await store.delete(key);
      return json(200, { ok: true, override: null, platform, versionCode });
    }
    const override = {
      platform,
      versionCode,
      status: action === "block" ? "blocked" : "deprecated",
      message: String(payload.message || "").slice(0, 300),
      updated: Date.now(),
    };
    await store.setJSON(key, override);
    return json(200, { ok: true, override });
  }

  if (action === "sendPush") {
    const title = String(payload.title || "BetterFlix").slice(0, 80);
    const message = String(payload.message || "").trim().slice(0, 500);
    if (!message) return json(400, { ok: false, error: "message required" });
    const target = {};
    if (payload.target?.installId) target.installId = String(payload.target.installId).slice(0, 64);
    else if (payload.target?.accountId) target.accountId = String(payload.target.accountId).slice(0, 128);
    else if (payload.target?.guest) target.guest = true;
    let push = { ok: false, error: "no fcm tokens" };
    let sentCount = 0;
    try {
      const { blobs } = await store.list({ prefix: "sessions/" });
      const tokens = [];
      for (const b of blobs) {
        const sess = await store.get(b.key, { type: "json" });
        if (!sess || !sess.fcmToken) continue;
        let matches = true;
        if (target.installId) matches = sess.installId === target.installId;
        else if (target.accountId) matches = sess.accountId === target.accountId;
        else if (target.guest) matches = !!sess.guest;
        if (Array.isArray(payload.platforms) && payload.platforms.length) {
          matches = matches && payload.platforms.includes(sess.platform);
        }
        if (matches) tokens.push(sess.fcmToken);
      }
      const uniq = [...new Set(tokens)];
      sentCount = uniq.length;
      if (uniq.length) push = await sendFcm(uniq, title, message);
      else push = { ok: false, error: "no fcm tokens" };
    } catch (e) { push = { ok: false, error: String(e.message || e) }; }
    const id = "push-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2,8);
    const record = { id, title, message, target, platforms: Array.isArray(payload.platforms)?payload.platforms:[], createdAt: Date.now(), ok: !!push.ok, sent: sentCount, error: push.error || null };
    let stored = true; let storeErr = null;
    try { await store.setJSON(`pushes/${id}`, record); } catch (e) { stored = false; storeErr = String(e.message||e); }
    return json(200, { ok: true, push: { ...push, sent: sentCount, id, stored, storeErr } });
  }

  if (action === "send") {
    const message = String(payload.message || "").trim().slice(0, 2000);
    if (!message) return json(400, { ok: false, error: "message required" });
    const id = "msg-" + Date.now().toString(36) + "-" + crypto.randomBytes(3).toString("hex");
    const target = {};
    if (payload.target?.installId) target.installId = String(payload.target.installId).slice(0, 64);
    else if (payload.target?.accountId) target.accountId = String(payload.target.accountId).slice(0, 128);
    else if (payload.target?.guest) target.guest = true;
    await store.setJSON(`messages/${id}`, {
      id,
      title: String(payload.title || "BetterFlix").slice(0, 80),
      message,
      buttons: (Array.isArray(payload.buttons) ? payload.buttons : [])
        .slice(0, 2)
        .map((b) => ({
          label: String(b.label || "").slice(0, 40),
          url: String(b.url || "").slice(0, 300),
        }))
        .filter((b) => b.label),
      platforms: Array.isArray(payload.platforms)
        ? payload.platforms.filter((p) => p === "windows" || p === "android") : [],
      once: payload.once !== false,
      dismissible: payload.dismissible !== false,
      target,
      createdAt: Date.now(),
    });
    const stored = await store.get(`messages/${id}`, { type: "json" });

    // Best-effort push notification (requires FCM tokens + FIREBASE_SERVICE_ACCOUNT_JSON).
    let push = null;
    try {
      const { blobs } = await store.list({ prefix: "sessions/" });
      const tokens = [];
      for (const blob of blobs) {
        const sess = await store.get(blob.key, { type: "json" });
        if (!sess || !sess.fcmToken) continue;
        const platforms = stored.platforms || [];
        if (platforms.length && !platforms.includes(sess.platform)) continue;
        const t = stored.target || {};
        const targeted = t.installId || t.accountId || t.guest;
        const matches = !targeted || (t.installId && t.installId === sess.installId) || (t.accountId && t.accountId === sess.accountId) || (t.guest === true && !!sess.guest);
        if (matches) tokens.push(sess.fcmToken);
      }
      const uniq = [...new Set(tokens)].slice(0, 50);
      if (uniq.length) push = await sendFcm(uniq, stored.title || "BetterFlix", stored.message || "");
      else push = { ok: false, error: "no fcm tokens" };
    } catch (e) { push = { ok: false, error: String(e.message || e) }; }

    return json(200, { ok: true, id, message: stored, push });
  }

  if (action === "deleteMessage") {
    // Soft delete: the app stops showing it, but the history (who got it)
    // stays visible in the panel.
    const id = String(payload.id || "").slice(0, 80);
    const message = await store.get(`messages/${id}`, { type: "json" });
    if (message) {
      message.deleted = true;
      message.deletedAt = Date.now();
      await store.setJSON(`messages/${id}`, message);
    }
    return json(200, { ok: true });
  }

  if (action === "deleteSession") {
    await store.delete(`sessions/${String(payload.installId || "").slice(0, 64)}`);
    return json(200, { ok: true });
  }

  if (action === "blockIp" || action === "unblockIp") {
    const ip = String(payload.ip || "").trim().slice(0, 64);
    if (!ip) return json(400, { ok: false, error: "ip required" });
    const key = `blockedIps/${ip.replace(/[^a-zA-Z0-9.:_-]/g, "_")}`;
    if (action === "unblockIp") {
      await store.delete(key);
      return json(200, { ok: true, blocked: null });
    }
    const blocked = {
      ip,
      message: String(payload.message || "Dieses Gerät wurde gesperrt.").slice(0, 300),
      until: Number(payload.until) > 0 ? Number(payload.until) : 0,
      createdAt: Date.now(),
    };
    await store.setJSON(key, blocked);
    return json(200, { ok: true, blocked });
  }

  if (action === "blockUser" || action === "unblockUser") {
    const uid = String(payload.uid || "").slice(0, 128);
    const email = String(payload.email || "").slice(0, 200).toLowerCase();
    const username = String(payload.username || "").slice(0, 80);
    const keyId = (uid || email || username).replace(/[^a-zA-Z0-9._@-]/g, "_").slice(0, 120);
    if (!keyId) return json(400, { ok: false, error: "user id required" });
    const key = `blockedUsers/${keyId}`;
    if (action === "unblockUser") {
      await store.delete(key);
      return json(200, { ok: true, blocked: null });
    }
    const now = Date.now();
    const isDelete = !!payload.deleted;
    const deleteAfterMs = 3 * 24 * 60 * 60 * 1000; // 3 days deactivated before final delete
    const watchHistory = Array.isArray(payload.watchHistory) ? payload.watchHistory.slice(0, 200) : [];
    const blocked = {
      uid, email, username,
      message: String(payload.message || (isDelete ? "Dieses Konto wurde deaktiviert und wird bald geloescht." : "Dieses Konto wurde gesperrt.")).slice(0, 500),
      until: Number(payload.until) > 0 ? Number(payload.until) : 0,
      deleted: isDelete,
      deactivatedAt: isDelete ? now : 0,
      deleteAt: isDelete ? (now + deleteAfterMs) : 0,
      restored: false,
      finalDeleted: false,
      watchHistory,
      createdAt: now,
    };
    await store.setJSON(key, blocked);

    let mail = null;
    let authDelete = null;
    try {
      const subject = isDelete ? "BetterFlix Konto deaktiviert (Loeschung in 3 Tagen)" : "BetterFlix Konto gesperrt";
      const lines = [blocked.message, ""];
      let restoreUrl = "";
      if (isDelete) {
        try {
          const token = sign({ key, uid, email, exp: Date.now() + 3 * 24 * 60 * 60 * 1000 });
          restoreUrl = "https://betterflix-admin.netlify.app/api/restore?token=" + encodeURIComponent(token);
        } catch (e) { }
      }
      if (isDelete) {
        const delDate = new Date(blocked.deleteAt).toLocaleString("de-DE");
        lines.push(`Dein Konto ist jetzt deaktiviert und wird am ${delDate} endgueltig geloescht.`);
        lines.push("Wenn du es wiederherstellen moechtest, nutze diesen Link innerhalb von 3 Tagen:");
        if (restoreUrl) lines.push(restoreUrl);
        lines.push("Oder kontaktiere den Support.");
        if (watchHistory.length) {
          lines.push("", "Deine Watch-History:");
          for (const h of watchHistory.slice(0, 100)) {
            const title = h.showTitle || h.title || "-";
            const meta = h.isMovie ? "Film" : `S${h.season||0} E${h.episode||0}`;
            lines.push(`- ${title} (${meta})`);
          }
        }
      } else if (blocked.until && blocked.until > now) {
        lines.push(`Gesperrt bis: ${new Date(blocked.until).toLocaleString("de-DE")}`);
      }
      mail = await sendBanEmail(email, subject, lines.join("\n"));
    } catch (e) { mail = { ok:false, error:String(e.message||e) }; }
    // Do NOT delete Firebase Auth immediately; scheduled finalize handles it after 3 days.
    return json(200, { ok: true, blocked, mail, authDelete, note: isDelete ? "Account deactivated for 3 days before final deletion." : undefined });
  }

  if (action === "logout") {
    return json(200, { ok: true }, {
      "set-cookie": "bfx_admin=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0",
    });
  }

  return json(400, { ok: false, error: "unknown action" });
};
