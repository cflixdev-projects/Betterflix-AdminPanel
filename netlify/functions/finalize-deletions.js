const { getStore, connectLambda } = require("@netlify/blobs");
const { deleteFirebaseAuthUser, sendBanEmail } = require("../../lib/notify");
const { sign } = require("../../lib/restore");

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
      // Reminder ~24h before final deletion
      if (b.deleteAt && b.deleteAt > now && (b.deleteAt - now) <= 24*60*60*1000 && !b.reminderSentAt) {
        try {
          const token = sign({ key: blob.key, uid: b.uid, email: b.email, exp: b.deleteAt });
          const restoreUrl = "https://betterflix-admin.netlify.app/api/restore?token=" + encodeURIComponent(token);
          const lines = [
            "Dein BetterFlix-Konto wird in weniger als 24 Stunden endgueltig geloescht.",
            "",
            b.message || "",
            "",
            "Wenn du dein Konto behalten willst, stelle es hier wieder her:",
            restoreUrl,
          ];
          if (Array.isArray(b.watchHistory) && b.watchHistory.length) {
            lines.push("", "Deine Watch-History (Kopie):");
            for (const h of b.watchHistory.slice(0, 200)) {
              const title = h.showTitle || h.title || "-";
              const meta = h.isMovie ? "Film" : `S${h.season||0} E${h.episode||0}`;
              lines.push(`- ${title} (${meta})`);
            }
          }
          await sendBanEmail(b.email, "BetterFlix: Konto wird bald endgueltig geloescht", lines.join("\n"));
          b.reminderSentAt = now;
          await store.setJSON(blob.key, b);
        } catch (e) { /* ignore */ }
      }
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
    // Save daily usage snapshot to GitHub metrics repo (if configured)
    try {
      const token = process.env.GITHUB_METRICS_TOKEN;
      const repo = process.env.GITHUB_METRICS_REPO || "cflixdev-projects/appflix-metrics.";
      if (token) {
        const day = new Date(now).toISOString().slice(0,10);
        // collect last 30 days
        const usageDays = [];
        for (let i = 29; i >= 0; i--) {
          const d = new Date(now - i * 86400000).toISOString().slice(0,10);
          const { blobs: opens } = await store.list({ prefix: `opens/${d}/` });
          let windows=0, android=0; const users=new Set();
          for (const ob of opens) {
            const v = await store.get(ob.key, { type: "json" });
            if (!v) continue;
            if (v.platform === 'windows') windows++; else if (v.platform === 'android') android++;
            if (v.accountId || v.installId) users.add(v.accountId || v.installId);
          }
          usageDays.push({ day: d, windows, android, total: windows+android, uniqueUsers: users.size });
        }
        const path = `daily/${day}.json`;
        const headers = { Authorization: `token ${token}`, "User-Agent":"opencode", Accept:"application/vnd.github+json", "content-type":"application/json" };
        // merge with existing history so no data is lost
        let existing = { exportedAt: null, usageDays: [] };
        let sha;
        const get = await fetch(`https://api.github.com/repos/${repo}/contents/${path}`, { headers });
        if (get.ok) {
          const j = await get.json(); sha = j.sha;
          try { existing = JSON.parse(Buffer.from((j.content||'').replace(/\n/g,''), 'base64').toString('utf8')); } catch(e) {}
        }
        const byDay = new Map((existing.usageDays || []).map(x => [x.day, x]));
        for (const d of usageDays) byDay.set(d.day, d); // update/append
        const merged = { exportedAt: new Date(now).toISOString(), usageDays: Array.from(byDay.values()).sort((a,b)=>String(a.day).localeCompare(String(b.day))) };
        const content = Buffer.from(JSON.stringify(merged, null, 2)).toString('base64');
        await fetch(`https://api.github.com/repos/${repo}/contents/${path}`, { method:'PUT', headers, body: JSON.stringify({ message:`metrics ${day}`, content, sha }) });
      }
    } catch (e) { /* ignore */ }

    return { statusCode: 200, body: "ok" };
  } catch (e) {
    return { statusCode: 500, body: String(e.message || e) };
  }
};
