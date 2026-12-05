// Shared server-side helpers. Never imported by the browser bundle.
const crypto = require("crypto");

const json = (statusCode, body, headers = {}) => ({
  statusCode,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  },
  body: JSON.stringify(body),
});

function cookies(header) {
  const out = {};
  (header || "").split(";").forEach((part) => {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function sign(value, secret) {
  return crypto.createHmac("sha256", secret || "").update(value).digest("hex");
}

function isAuthed(event) {
  const secret = process.env.ADMIN_SECRET || "";
  if (!secret) return false;
  const token = cookies(event.headers.cookie).bfx_admin;
  if (!token) return false;
  const [exp, sig] = token.split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const expected = sign(exp, secret);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { json, cookies, sign, isAuthed };
