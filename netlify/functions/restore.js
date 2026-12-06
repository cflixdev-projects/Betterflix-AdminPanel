
const { getStore, connectLambda } = require("@netlify/blobs");
const { verify } = require("../../lib/restore");

exports.handler = async (event) => {
  connectLambda(event);
  const token = (event.queryStringParameters || {}).token || "";
  const payload = verify(token);
  if (!payload || !payload.key) {
    return { statusCode: 400, headers: { "content-type": "text/html; charset=utf-8" }, body: "<h2>Ungültiger oder abgelaufener Link.</h2>" };
  }
  try {
    const store = getStore("betterflix-admin");
    const existing = await store.get(payload.key, { type: "json" });
    if (!existing) {
      return { statusCode: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: "<h2>Konto ist bereits wieder aktiv.</h2>" };
    }
    if (existing.finalDeleted) {
      return { statusCode: 410, headers: { "content-type": "text/html; charset=utf-8" }, body: "<h2>Dieses Konto wurde bereits endgültig gelöscht.</h2>" };
    }
    await store.delete(payload.key);
    return { statusCode: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: "<h2>Konto wurde wiederhergestellt.</h2><p>Du kannst dich jetzt wieder anmelden.</p>" };
  } catch (e) {
    return { statusCode: 500, headers: { "content-type": "text/html; charset=utf-8" }, body: "<h2>Fehler bei der Wiederherstellung.</h2>" };
  }
};
