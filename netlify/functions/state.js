const { getStore, connectLambda } = require("@netlify/blobs");
const { json, isAuthed } = require("../../lib/auth");

const SITE = "https://cflixdev-projects.github.io/betterflix-site/";

async function listAll(store, prefix) {
  try {
    const { blobs } = await store.list({ prefix });
    const out = [];
    for (const blob of blobs) {
      const value = await store.get(blob.key, { type: "json" });
      if (value) out.push(value);
    }
    return out;
  } catch (e) {
    return [];
  }
}

exports.handler = async (event) => {
  if (!isAuthed(event)) return json(401, { ok: false });
  connectLambda(event);

  let store = null;
  try { store = getStore({ name: "betterflix-admin", consistency: "strong" }); } catch (e) { }
  const registry = await fetch(SITE + "builds.json?t=" + Date.now(), { cache: "no-store" })
    .then((r) => r.json())
    .catch(() => null);

  const [sessions, messages, overrides, deliveries] = store ? await Promise.all([
    listAll(store, "sessions/"),
    listAll(store, "messages/"),
    listAll(store, "overrides/"),
    listAll(store, "deliveries/"),
  ]) : [[], [], [], []];
  sessions.sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  messages.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  return json(200, {
    ok: true,
    storage: !!store,
    registry,
    sessions,
    messages,
    overrides,
    deliveries,
  });
};
