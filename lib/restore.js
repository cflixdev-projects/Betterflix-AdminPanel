
const crypto = require("crypto");
const { getStore, connectLambda } = require("@netlify/blobs");

function secret() { return process.env.ADMIN_SECRET || process.env.ADMIN_CODE || "betterflix"; }
function sign(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", secret()).update(data).digest("base64url");
  return data + "." + sig;
}
function verify(token) {
  try {
    const [data, sig] = String(token||"").split(".");
    if (!data || !sig) return null;
    const expected = crypto.createHmac("sha256", secret()).update(data).digest("base64url");
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const payload = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
    if (payload.exp && payload.exp < Date.now()) return null;
    return payload;
  } catch (e) { return null; }
}
module.exports = { sign, verify };
