const { getStore, connectLambda } = require("@netlify/blobs");
const { deleteFirebaseAuthUser, sendBanEmail } = require("../../lib/notify");

// Scheduled via netlify.toml. Finalizes deactivated accounts after 3 days.
exports.handler = async (event) => {
  try {
    connectLambda(event);
    const store = getStore("betterflix-admin");
    const { blobs } = await store.list({ prefix: "blockedUsers/" });
    const now = Date.now();
    for (const blob of blobs) {
      const b = await store.get(blob.key, { type: "json" });
      if (!b || !b.deleted || b.finalDeleted) continue;
      if (!b.deleteAt || b.deleteAt > now) continue;

      try {
        const lines = [
          "Dein BetterFlix-Konto wurde jetzt endgueltig geloescht.",
          "",
          b.message || "",
        ];
        if (Array.isArray(b.watchHistory) && b.watchHistory.length) {
          lines.push("", "Deine Watch-History (Kopie):");
          for (const h of b.watchHistory.slice(0, 200)) {
            const title = h.showTitle || h.title || "-";
            const meta = h.isMovie ? "Film" : `S${h.season||0} E${h.episode||0}`;
            lines.push(`- ${title} (${meta})`);
          }
        }
        lines.push("", "Diese E-Mail ist die letzte automatische Nachricht zu diesem Konto.");
        await sendBanEmail(b.email, "BetterFlix Konto endgueltig geloescht", lines.join("\n"));
      } catch (e) { /* ignore */ }

      if (b.uid) {
        try { await deleteFirebaseAuthUser(b.uid); } catch (e) { /* ignore */ }
      }

      b.finalDeleted = true;
      b.finalDeletedAt = now;
      await store.setJSON(blob.key, b);
    }
    return { statusCode: 200, body: "ok" };
  } catch (e) {
    return { statusCode: 500, body: String(e.message || e) };
  }
};
