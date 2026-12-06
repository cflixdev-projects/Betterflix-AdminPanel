const crypto = require("crypto");
const { getStore, connectLambda } = require("@netlify/blobs");
const { json, isAuthed } = require("../../lib/auth");
const { deleteFirebaseAuthUser, sendBanEmail } = require("../../lib/notify");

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
    return json(200, { ok: true, id, message: stored });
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
    const blocked = {
      uid, email, username,
      message: String(payload.message || "Dieses Konto wurde gesperrt.").slice(0, 300),
      until: Number(payload.until) > 0 ? Number(payload.until) : 0,
      deleted: !!payload.deleted,
      createdAt: Date.now(),
    };
    await store.setJSON(key, blocked);

    let mail = null;
    let authDelete = null;
    // Send email if configured
    try { mail = await sendBanEmail(email, blocked.deleted ? "BetterFlix Konto gelöscht" : "BetterFlix Konto gesperrt", blocked.message); } catch (e) { mail = { ok:false, error:String(e.message||e) }; }
    // Delete real Firebase Auth account if requested and configured
    if (blocked.deleted && uid) {
      try { authDelete = await deleteFirebaseAuthUser(uid); } catch (e) { authDelete = { ok:false, error:String(e.message||e) }; }
    }
    return json(200, { ok: true, blocked, mail, authDelete });
  }

  if (action === "logout") {
    return json(200, { ok: true }, {
      "set-cookie": "bfx_admin=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0",
    });
  }

  return json(400, { ok: false, error: "unknown action" });
};
