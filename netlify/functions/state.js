const { getStore, connectLambda } = require("@netlify/blobs");
const { json, isAuthed } = require("../../lib/auth");

const SITE = "https://cflixdev-projects.github.io/betterflix-site/";
const RTDB = "https://betterflix-aliases-default-rtdb.europe-west1.firebasedatabase.app";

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

async function listUsers() {
  try {
    const root = await fetch(RTDB + "/usernames.json", { cache: "no-store" }).then((r) => r.json());
    if (!root || typeof root !== "object") return [];
    const users = [];
    const push = (name, user) => {
      if (!user || typeof user !== "object") return;
      const email = user.email || "";
      const uid = user.uid || "";
      if (!email && !uid) return;
      users.push({ username: name, email, uid });
    };
    for (const [key, value] of Object.entries(root)) {
      if (!value || typeof value !== "object") continue;
      if (value.email || value.uid) { push(key, value); continue; }
      for (const [nestedName, nested] of Object.entries(value)) {
        if (nested && typeof nested === "object" && (nested.email || nested.uid)) push(nestedName, nested);
      }
    }
    // dedupe by uid/email
    const seen = new Set();
    return users.filter((u) => {
      const k = (u.uid || u.email || u.username).toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).sort((a, b) => a.username.localeCompare(b.username));
  } catch (e) {
    return [];
  }
}

exports.handler = async (event) => {
  if (!isAuthed(event)) return json(401, { ok: false });
  connectLambda(event);

  let store = null;
  try { store = getStore("betterflix-admin"); } catch (e) { }
  const [registry, users] = await Promise.all([
    fetch(SITE + "builds.json?t=" + Date.now(), { cache: "no-store" })
      .then((r) => r.json())
      .catch(() => null),
    listUsers(),
  ]);

  const [sessions, messages, overrides, deliveries, blockedUsers, blockedIps, pushes] = store ? await Promise.all([
    listAll(store, "sessions/"),
    listAll(store, "messages/"),
    listAll(store, "overrides/"),
    listAll(store, "deliveries/"),
    listAll(store, "blockedUsers/"),
    listAll(store, "blockedIps/"),
    listAll(store, "pushes/"),
  ]) : [[], [], [], [], [], [], []];
  sessions.sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  messages.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  pushes.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  blockedUsers.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  blockedIps.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  // Daily open stats for last 30 days (for graph)
  const usageDays = [];
  if (store) {
    const now = Date.now();
    for (let i = 29; i >= 0; i--) {
      const d = new Date(now - i * 86400000);
      const day = d.toISOString().slice(0, 10);
      try {
        const opens = await listAll(store, `opens/${day}/`);
        const windows = opens.filter((o) => o.platform === "windows").reduce((n,o)=>n+(o.opens||1),0);
        const android = opens.filter((o) => o.platform === "android").reduce((n,o)=>n+(o.opens||1),0);
        const uniqueUsers = new Set(opens.map((o) => o.accountId || o.installId).filter(Boolean)).size;
        const lastOpenAt = Math.max(0, ...opens.map((o)=>o.lastOpenAt||o.ts||0));
        usageDays.push({ day, windows, android, total: windows + android, uniqueUsers, lastOpenAt });
      } catch (e) {
        usageDays.push({ day, windows: 0, android: 0, total: 0, uniqueUsers: 0 });
      }
    }
  }

  return json(200, {
    ok: true,
    storage: !!store,
    registry,
    users,
    blockedUsers,
    blockedIps,
    sessions,
    messages,
    pushes,
    overrides,
    deliveries,
    usageDays,
  });
};
