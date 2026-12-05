const crypto = require("crypto");
const { json, sign } = require("../../lib/auth");

const MAX_ATTEMPTS = 8;
const LOCK_MS = 15 * 60 * 1000;
// Best-effort limiter: per function instance. Persistent locking needs Blobs,
// which requires a Git-connected deploy.
const attempts = new Map();

function clientIp(event) {
  const ip = event.headers["x-nf-client-connection-ip"] ||
    (event.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
  return String(ip).slice(0, 60);
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { ok: false });
  const expected = process.env.ADMIN_CODE || "";
  const secret = process.env.ADMIN_SECRET || "";
  if (!expected || !secret) return json(500, { ok: false, error: "not configured" });

  let code = "";
  try { code = String(JSON.parse(event.body || "{}").code || ""); } catch (e) { }

  const ip = clientIp(event);
  const record = attempts.get(ip) || { count: 0, until: 0 };
  if (record.until && record.until > Date.now()) {
    return json(429, { ok: false, error: "too many attempts" });
  }

  const a = crypto.createHash("sha256").update(code).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  const ok = crypto.timingSafeEqual(a, b);
  await new Promise((resolve) => setTimeout(resolve, 500)); // slows guessing

  if (!ok) {
    record.count = (record.count || 0) + 1;
    if (record.count >= MAX_ATTEMPTS) {
      record.count = 0;
      record.until = Date.now() + LOCK_MS;
    }
    attempts.set(ip, record);
    return json(401, { ok: false });
  }

  attempts.delete(ip);
  const exp = String(Date.now() + 12 * 60 * 60 * 1000);
  const sig = sign(exp, secret);
  return json(200, { ok: true }, {
    "set-cookie": `bfx_admin=${exp}.${sig}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=43200`,
  });
};
