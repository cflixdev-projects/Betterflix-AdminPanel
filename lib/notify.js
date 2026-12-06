
const crypto = require("crypto");

function getServiceAccount() {
  let raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.FIREBASE_SERVICE_ACCOUNT || "";
  if (!raw) { globalThis.__fbErr = "missing"; return null; }
  raw = raw.trim();
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) raw = raw.slice(1,-1);
  try { return JSON.parse(raw); } catch (e) { globalThis.__fbErr = "parse:" + String(e.message||e).slice(0,60); return null; }
}

async function getGoogleAccessToken(scopes) {
  const sa = getServiceAccount();
  if (!sa || !sa.client_email || !sa.private_key) return null;
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const claim = Buffer.from(JSON.stringify({
    iss: sa.client_email,
    scope: scopes.join(" "),
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  })).toString("base64url");
  const unsigned = `${header}.${claim}`;
  const sign = crypto.createSign("RSA-SHA256");
  sign.update(unsigned);
  sign.end();
  const sig = sign.sign(sa.private_key).toString("base64url");
  const jwt = `${unsigned}.${sig}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
  });
  const data = await res.json().catch(() => ({}));
  return data.access_token || null;
}

async function deleteFirebaseAuthUser(uid) {
  if (!uid) return { ok: false, error: "no uid" };
  const token = await getGoogleAccessToken(["https://www.googleapis.com/auth/identitytoolkit"]);
  if (!token) return { ok: false, error: "FIREBASE_SERVICE_ACCOUNT_JSON not configured" + (globalThis.__fbErr ? " ("+globalThis.__fbErr+")" : "") };
  const projectId = getServiceAccount().project_id;
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts:delete`, {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ localId: uid }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error?.message || ("HTTP " + res.status) };
  return { ok: true };
}

async function sendBanEmail(email, subject, message) {
  if (!email) return { ok: false, error: "no email" };
  const key = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM || "BetterFlix <no-reply@resend.dev>";
  if (!key) return { ok: false, error: "RESEND_API_KEY not configured" };
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ from, to: [email], subject, text: message }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.message || ("HTTP " + res.status) };
  return { ok: true, id: data.id };
}

async function sendFcm(tokens, title, body) {
  const sa = getServiceAccount();
  if (!sa || !sa.project_id) return { ok: false, error: "FIREBASE_SERVICE_ACCOUNT_JSON not configured" + (globalThis.__fbErr ? " ("+globalThis.__fbErr+")" : "") };
  const token = await getGoogleAccessToken(["https://www.googleapis.com/auth/firebase.messaging"]);
  if (!token) return { ok: false, error: "no google token" };
  const results = [];
  for (const t of (tokens || []).slice(0, 20)) {
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: { token: t, notification: { title, body }, data: { title, body } } }),
    });
    results.push({ ok: res.ok, status: res.status });
  }
  return { ok: results.some(r=>r.ok), results };
}

module.exports = { deleteFirebaseAuthUser, sendBanEmail, sendFcm };
