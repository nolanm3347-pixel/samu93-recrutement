require("dotenv").config();

function truncateLogText(value, max = 900) {
  const str = String(value ?? "").trim();
  if (!str) return "—";
  return str.length > max ? `${str.slice(0, max)}…` : str;
}

function getClientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) {
    return fwd.split(",")[0].trim();
  }
  return req.socket?.remoteAddress || "inconnue";
}

async function sendRecruitmentLog(eventType, details = {}) {
  const webhookUrl = process.env.DISCORD_WEBHOOK_URL;
  const channelId = process.env.DISCORD_LOG_CHANNEL_ID;
  const botToken = process.env.DISCORD_BOT_TOKEN;
  if (!webhookUrl && !(botToken && channelId)) return;

  const colorMap = {
    message_candidat: 0x0ea5e9,
    message_recruteur: 0x6366f1,
    pre_submit: 0x14b8a6,
    pre_status: 0xf59e0b,
    pre_archive: 0x64748b,
    pre_delete: 0xef4444,
    app_submit: 0x22c55e,
    app_status: 0x3b82f6,
    app_archive: 0x64748b,
    app_delete: 0xef4444,
    auth_login: 0x10b981,
    auth_logout: 0x94a3b8,
    recruiter_login_ok: 0x2563eb,
    recruiter_login_fail: 0xdc2626,
    dm_fail: 0xf97316,
    http_error: 0xb91c1c,
  };

  const fields = [];
  if (details.candidat) fields.push({ name: "Candidat", value: truncateLogText(details.candidat, 200), inline: true });
  if (details.salon) fields.push({ name: "Salon", value: `\`${truncateLogText(details.salon, 80)}\``, inline: true });
  if (details.auteur) fields.push({ name: "Auteur", value: truncateLogText(details.auteur, 200), inline: true });
  if (details.statut) fields.push({ name: "Statut", value: truncateLogText(details.statut, 120), inline: true });
  if (details.poste) fields.push({ name: "Poste", value: truncateLogText(details.poste, 120), inline: true });
  if (details.ip) fields.push({ name: "IP", value: `\`${truncateLogText(details.ip, 80)}\``, inline: true });
  if (details.userAgent) fields.push({ name: "User-Agent", value: `\`${truncateLogText(details.userAgent, 250)}\``, inline: false });
  if (details.extra) fields.push({ name: "Détails", value: truncateLogText(details.extra, 900), inline: false });
  if (details.contenu) fields.push({ name: "Contenu", value: `\`\`\`\n${truncateLogText(details.contenu, 900)}\n\`\`\``, inline: false });

  const embed = {
    title: details.title || `Log • ${eventType}`,
    description: details.description ? truncateLogText(details.description, 1500) : undefined,
    color: colorMap[eventType] ?? details.color ?? 0x3b82f6,
    fields,
    timestamp: new Date().toISOString(),
    footer: { text: "SAMU 93 — Recrutement • Logs détaillés" },
  };

  try {
    if (webhookUrl) {
      await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ embeds: [embed] }),
      });
      return;
    }
    if (botToken && channelId) {
      await fetch(`https://discord.com/api/v10/channels/${channelId}/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bot ${botToken}`,
        },
        body: JSON.stringify({ embeds: [embed] }),
      });
    }
  } catch (err) {
    console.error("Erreur envoi log Discord :", err);
  }
}

async function sendDiscordLog(title, description, color = 0x3b82f6) {
  await sendRecruitmentLog("generic", { title, description, color });
}

async function logDmResult(dmSent, details) {
  if (dmSent === false) {
    await sendRecruitmentLog("dm_fail", {
      title: "⚠️ Échec envoi MP Discord",
      candidat: details.candidat,
      salon: details.salon,
      auteur: details.auteur || "Système",
      extra: "MP Discord fermés, bloqués ou erreur API",
    });
  }
}

const express = require("express");
const session = require("express-session");
const Database = require("better-sqlite3");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = Number(process.env.PORT || 3000);

const {
  SESSION_SECRET,
  RECRUITER_PASSWORD = "0871",
  DISCORD_CLIENT_ID,
  DISCORD_CLIENT_SECRET,
  DISCORD_BOT_TOKEN,
  DISCORD_GUILD_ID,
  DISCORD_REDIRECT_URI,
  FRONTEND_URL = "https://samu93-recrutement.onrender.com",
} = process.env;

if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET || !DISCORD_BOT_TOKEN || !DISCORD_GUILD_ID || !DISCORD_REDIRECT_URI) {
  console.error("Erreur : vérifie que toutes les variables DISCORD_* sont bien renseignées dans .env");
  process.exit(1);
}

const cleanFrontendUrl = String(FRONTEND_URL).replace(/\/+$/, "");

function formatFrenchDateTime(date = new Date()) {
  const datePart = date.toLocaleDateString("fr-FR");
  const timePart = date.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  return `${datePart} • ${timePart}`;
}

async function sendDiscordDM(userId, content) {
  if (!DISCORD_BOT_TOKEN || !userId || !content) return false;

  try {
    const channelRes = await fetch("https://discord.com/api/v10/users/@me/channels", {
      method: "POST",
      headers: {
        Authorization: `Bot ${DISCORD_BOT_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ recipient_id: String(userId) }),
    });

    if (!channelRes.ok) {
      console.error("Erreur ouverture MP Discord :", channelRes.status, await channelRes.text());
      return false;
    }

    const channel = await channelRes.json();
    const msgRes = await fetch(`https://discord.com/api/v10/channels/${channel.id}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bot ${DISCORD_BOT_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ content: String(content).slice(0, 1950) }),
    });

    if (!msgRes.ok) {
      console.error("Erreur envoi MP Discord :", msgRes.status, await msgRes.text());
      return false;
    }

    return true;
  } catch (err) {
    console.error("Erreur réseau MP Discord :", err);
    return false;
  }
}

const persistentRoot = process.env.DATA_DIR || (fs.existsSync("/var/data") ? "/var/data" : __dirname);

const uploadsDir = path.join(persistentRoot, "uploads");
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const db = new Database(path.join(persistentRoot, "samu93.db"));
db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    sess TEXT NOT NULL,
    expired INTEGER NOT NULL
  )
`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_sessions_expired ON sessions (expired)`);

class SqliteSessionStore extends session.Store {
  constructor(database) {
    super();
    this.db = database;
    this.stmtGet = this.db.prepare("SELECT sess FROM sessions WHERE sid = ? AND expired > ?");
    this.stmtSet = this.db.prepare(
      `INSERT INTO sessions (sid, sess, expired) VALUES (?, ?, ?)
       ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expired = excluded.expired`
    );
    this.stmtDestroy = this.db.prepare("DELETE FROM sessions WHERE sid = ?");
    this.stmtPrune = this.db.prepare("DELETE FROM sessions WHERE expired <= ?");
  }

  get(sid, callback) {
    try {
      const now = Date.now();
      this.stmtPrune.run(now);
      const row = this.stmtGet.get(sid, now);
      if (!row) return callback(null, null);
      return callback(null, JSON.parse(row.sess));
    } catch (err) {
      return callback(err);
    }
  }

  set(sid, sess, callback) {
    try {
      const maxAge = sess?.cookie?.maxAge;
      const expired = Date.now() + (typeof maxAge === "number" ? maxAge : 1000 * 60 * 60 * 24 * 7);
      this.stmtSet.run(sid, JSON.stringify(sess), expired);
      if (callback) callback(null);
    } catch (err) {
      if (callback) callback(err);
    }
  }

  destroy(sid, callback) {
    try {
      this.stmtDestroy.run(sid);
      if (callback) callback(null);
    } catch (err) {
      if (callback) callback(err);
    }
  }
}

db.exec(`
  CREATE TABLE IF NOT EXISTS pre_applications (
    discord_id TEXT PRIMARY KEY,
    salon TEXT NOT NULL,
    discord_username TEXT NOT NULL,
    discord_avatar TEXT,
    submitted_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'En attente',
    refusal_count INTEGER NOT NULL DEFAULT 0,
    closed INTEGER NOT NULL DEFAULT 0,
    cv_text TEXT NOT NULL,
    cover_letter TEXT NOT NULL,
    id_card_file TEXT NOT NULL,
    id_card_mime TEXT NOT NULL,
    driver_license_file TEXT NOT NULL,
    driver_license_mime TEXT NOT NULL,
    review_note TEXT DEFAULT '',
    messages_json TEXT NOT NULL DEFAULT '[]'
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS applications (
    discord_id TEXT PRIMARY KEY,
    salon TEXT NOT NULL,
    discord_username TEXT NOT NULL,
    discord_avatar TEXT,
    submitted_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'En attente',
    refusal_count INTEGER NOT NULL DEFAULT 0,
    closed INTEGER NOT NULL DEFAULT 0,
    payload_json TEXT NOT NULL,
    messages_json TEXT NOT NULL
  )
`);

function ensureColumns() {
  const preCols = db.prepare("PRAGMA table_info(pre_applications)").all().map((c) => c.name);
  if (!preCols.includes("refusal_count")) {
    db.exec("ALTER TABLE pre_applications ADD COLUMN refusal_count INTEGER NOT NULL DEFAULT 0");
  }
  if (!preCols.includes("closed")) {
    db.exec("ALTER TABLE pre_applications ADD COLUMN closed INTEGER NOT NULL DEFAULT 0");
  }
  if (!preCols.includes("messages_json")) {
    db.exec("ALTER TABLE pre_applications ADD COLUMN messages_json TEXT NOT NULL DEFAULT '[]'");
  }

  const appCols = db.prepare("PRAGMA table_info(applications)").all().map((c) => c.name);
  if (!appCols.includes("refusal_count")) {
    db.exec("ALTER TABLE applications ADD COLUMN refusal_count INTEGER NOT NULL DEFAULT 0");
  }
  if (!appCols.includes("closed")) {
    db.exec("ALTER TABLE applications ADD COLUMN closed INTEGER NOT NULL DEFAULT 0");
  }
}
ensureColumns();

app.set("trust proxy", 1);

app.use(express.json({ limit: "25mb" }));
app.use(express.static(path.join(__dirname, "public")));
app.use(
  session({
    name: "samu93.sid",
    store: new SqliteSessionStore(db),
    secret: SESSION_SECRET || "secret_temporaire_a_changer",
    resave: false,
    saveUninitialized: false,
    proxy: true,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production" || cleanFrontendUrl.startsWith("https://"),
      maxAge: 1000 * 60 * 60 * 24 * 7,
    },
  })
);

// --- TEMPS RÉEL (SSE) ---
const sseClients = new Set();

function broadcastSSE(eventName, payload) {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) {
    try {
      if (client.role === "recruiter" && !client.isRecruiter) continue;
      if (client.role === "candidate" && client.discordId !== payload?.discordId) continue;
      client.res.write(frame);
    } catch {
      sseClients.delete(client);
    }
  }
}

app.get("/api/events", (req, res) => {
  const discordUser = req.session?.discordUser || null;
  const isRecruiter = Boolean(req.session?.isRecruiter);

  if (!isRecruiter && (!discordUser || !discordUser.inGuild)) {
    return res.status(401).json({ error: "Non authentifié." });
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const client = {
    res,
    role: isRecruiter ? "recruiter" : "candidate",
    discordId: discordUser?.id || null,
    isRecruiter,
  };
  sseClients.add(client);

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

  const keepAlive = setInterval(() => {
    try {
      res.write(": ping\n\n");
    } catch {
      clearInterval(keepAlive);
      sseClients.delete(client);
    }
  }, 25000);

  req.on("close", () => {
    clearInterval(keepAlive);
    sseClients.delete(client);
  });
});

const ALLOWED_IMAGE_MIMES = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};

function saveBase64Image(dataUrl, prefix, oldFilename) {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:")) {
    return null;
  }
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return null;

  const mime = match[1].toLowerCase();
  const ext = ALLOWED_IMAGE_MIMES[mime];
  if (!ext) return null;

  const buffer = Buffer.from(match[2], "base64");
  if (!buffer.length || buffer.length > 8 * 1024 * 1024) {
    return null;
  }

  if (oldFilename) {
    const oldPath = path.join(uploadsDir, path.basename(oldFilename));
    if (fs.existsSync(oldPath)) {
      try { fs.unlinkSync(oldPath); } catch {}
    }
  }

  const filename = `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}.${ext}`;
  fs.writeFileSync(path.join(uploadsDir, filename), buffer);
  return { filename, mime };
}

function deleteFileIfExists(filename) {
  if (!filename) return;
  const fullPath = path.join(uploadsDir, path.basename(filename));
  if (fs.existsSync(fullPath)) {
    try { fs.unlinkSync(fullPath); } catch {}
  }
}

function safeParseMessages(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveUnifiedMessages(discordId, messages) {
  const json = JSON.stringify(Array.isArray(messages) ? messages : []);
  db.prepare("UPDATE pre_applications SET messages_json = ? WHERE discord_id = ?").run(json, discordId);
  db.prepare("UPDATE applications SET messages_json = ? WHERE discord_id = ?").run(json, discordId);
}

function getUnifiedMessages(discordId, fallbackRaw) {
  const preRow = db.prepare("SELECT messages_json FROM pre_applications WHERE discord_id = ?").get(discordId);
  const appRow = db.prepare("SELECT messages_json FROM applications WHERE discord_id = ?").get(discordId);
  const preMsgs = safeParseMessages(preRow?.messages_json);
  const appMsgs = safeParseMessages(appRow?.messages_json);
  if (appMsgs.length >= preMsgs.length && appMsgs.length > 0) return appMsgs;
  if (preMsgs.length > 0) return preMsgs;
  return safeParseMessages(fallbackRaw);
}

function formatPreRow(row) {
  if (!row) return null;
  return {
    discordId: row.discord_id,
    salon: row.salon,
    discordUsername: row.discord_username,
    submittedAt: row.submitted_at,
    status: row.status,
    refusalCount: Number(row.refusal_count || 0),
    closed: Boolean(row.closed),
    cvText: row.cv_text,
    coverLetter: row.cover_letter,
    hasIdCard: Boolean(row.id_card_file),
    hasDriverLicense: Boolean(row.driver_license_file),
    reviewNote: row.review_note || "",
    messages: getUnifiedMessages(row.discord_id, row.messages_json),
  };
}

function formatAppRow(row) {
  if (!row) return null;
  return {
    discordId: row.discord_id,
    salon: row.salon,
    discordUsername: row.discord_username,
    submittedAt: row.submitted_at,
    status: row.status,
    refusalCount: Number(row.refusal_count || 0),
    closed: Boolean(row.closed),
    data: JSON.parse(row.payload_json),
    messages: getUnifiedMessages(row.discord_id, row.messages_json),
  };
}

function requireDiscordAuth(req, res, next) {
  if (!req.session || !req.session.discordUser) {
    return res.status(401).json({ error: "Non authentifié via Discord.", code: "SESSION_EXPIRED" });
  }
  if (!req.session.discordUser.inGuild) {
    return res.status(403).json({ error: "Accès réservé aux membres du serveur Discord SAMU." });
  }
  next();
}

function requireRecruiterAuth(req, res, next) {
  if (!req.session || !req.session.isRecruiter) {
    return res.status(401).json({ error: "Accès recruteur non déverrouillé." });
  }
  next();
}

// Connexion OAuth2 Discord
app.get("/auth/discord", (req, res) => {
  const state = crypto.randomBytes(16).toString("hex");
  req.session.oauthState = state;

  const params = new URLSearchParams({
    client_id: DISCORD_CLIENT_ID,
    response_type: "code",
    redirect_uri: DISCORD_REDIRECT_URI,
    scope: "identify",
    state,
  });

  req.session.save((err) => {
    if (err) {
      console.error("Erreur sauvegarde session OAuth:", err);
      return res.redirect(`${cleanFrontendUrl}/?authError=server_error`);
    }
    res.redirect(`https://discord.com/api/oauth2/authorize?${params.toString()}`);
  });
});

// Callback Discord
app.get("/auth/discord/callback", async (req, res) => {
  try {
    const { code, state } = req.query;
    if (!code || !state || state !== req.session.oauthState) {
      return res.redirect(`${cleanFrontendUrl}/?authError=state_invalid`);
    }
    delete req.session.oauthState;

    const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: DISCORD_CLIENT_ID,
        client_secret: DISCORD_CLIENT_SECRET,
        grant_type: "authorization_code",
        code: String(code),
        redirect_uri: DISCORD_REDIRECT_URI,
      }),
    });

    if (!tokenRes.ok) {
      console.error("Erreur échange token Discord:", tokenRes.status, await tokenRes.text());
      return res.redirect(`${cleanFrontendUrl}/?authError=token_failed`);
    }
    const tokenData = await tokenRes.json();

    const userRes = await fetch("https://discord.com/api/users/@me", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (!userRes.ok) {
      console.error("Erreur profil Discord:", userRes.status, await userRes.text());
      return res.redirect(`${cleanFrontendUrl}/?authError=user_failed`);
    }
    const user = await userRes.json();

    const memberRes = await fetch(
      `https://discord.com/api/guilds/${DISCORD_GUILD_ID}/members/${user.id}`,
      {
        headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}` },
      }
    );

    if (memberRes.status !== 200 && memberRes.status !== 404) {
      console.error("Erreur vérification membre Discord:", memberRes.status, await memberRes.text());
    }

    const inGuild = memberRes.status === 200;

    req.session.discordUser = {
      id: user.id,
      username: user.global_name || user.username,
      tag: user.username,
      avatar: user.avatar
        ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128`
        : null,
      inGuild,
    };

    await sendRecruitmentLog("auth_login", {
      title: "🔐 Connexion Discord",
      candidat: `${req.session.discordUser.username} (${user.id})`,
      ip: getClientIp(req),
      userAgent: req.headers["user-agent"] || "",
      extra: `Sur le serveur SAMU 93 : ${inGuild ? "oui" : "non"}`,
    });

    const targetUrl = inGuild
      ? `${cleanFrontendUrl}/`
      : `${cleanFrontendUrl}/?authError=not_in_guild`;

    return req.session.save((err) => {
      if (err) {
        console.error("Erreur sauvegarde session callback:", err);
        return res.redirect(`${cleanFrontendUrl}/?authError=server_error`);
      }
      return res.redirect(targetUrl);
    });
  } catch (err) {
    console.error("Erreur OAuth Discord:", err);
    return res.redirect(`${cleanFrontendUrl}/?authError=server_error`);
  }
});

// Déconnexion utilisateur
app.post("/auth/logout", async (req, res) => {
  const user = req.session?.discordUser || null;
  const wasRecruiter = Boolean(req.session?.isRecruiter);
  const ip = getClientIp(req);
  const userAgent = req.headers["user-agent"] || "";

  await sendRecruitmentLog("auth_logout", {
    title: "🚪 Déconnexion Discord",
    candidat: user ? `${user.username} (${user.id})` : "Inconnu",
    ip,
    userAgent,
    extra: `Était recruteur : ${wasRecruiter ? "oui" : "non"}`,
  });

  req.session.destroy(() => {
    res.clearCookie("samu93.sid", {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production" || cleanFrontendUrl.startsWith("https://"),
    });
    res.json({ ok: true, isRecruiter: wasRecruiter });
  });
});

// État session candidat + recruteur
app.get("/api/me", (req, res) => {
  const discordUser = req.session?.discordUser || null;
  const isRecruiter = Boolean(req.session?.isRecruiter);

  let preApplication = null;
  let application = null;
  let questionnaireUnlocked = false;

  if (discordUser && discordUser.inGuild) {
    const preRow = db
      .prepare("SELECT * FROM pre_applications WHERE discord_id = ?")
      .get(discordUser.id);
    if (preRow) {
      preApplication = formatPreRow(preRow);
      questionnaireUnlocked = preRow.status === "Accepté" && !preRow.closed;
    }

    const appRow = db
      .prepare("SELECT * FROM applications WHERE discord_id = ?")
      .get(discordUser.id);
    if (appRow) {
      application = formatAppRow(appRow);
    }
  }

  const pendingPreCount = isRecruiter
    ? db.prepare("SELECT COUNT(*) AS cnt FROM pre_applications WHERE status = 'En attente' AND closed = 0").get().cnt
    : null;

  res.json({
    authenticated: Boolean(discordUser),
    user: discordUser,
    preApplication,
    questionnaireUnlocked,
    application,
    isRecruiter,
    pendingPreCount,
  });
});

// Soumettre ou mettre à jour la 1ère demande
app.post("/api/pre-application", requireDiscordAuth, async (req, res) => {
  const user = req.session.discordUser;
  const cvText = String(req.body?.cvText || "").trim();
  const coverLetter = String(req.body?.coverLetter || "").trim();
  const idCardDataUrl = req.body?.idCardDataUrl || "";
  const driverLicenseDataUrl = req.body?.driverLicenseDataUrl || "";

  if (!cvText || !coverLetter) {
    return res.status(400).json({ error: "Le CV et la lettre de motivation sont obligatoires." });
  }

  const existing = db
    .prepare("SELECT * FROM pre_applications WHERE discord_id = ?")
    .get(user.id);

  if (existing && (existing.closed || Number(existing.refusal_count || 0) >= 2)) {
    return res.status(403).json({
      error: "Ton dossier de 1ère demande est fermé après 2 refus.",
    });
  }

  if (existing && existing.status === "Accepté") {
    return res.status(400).json({
      error: "Ta 1ère demande est déjà acceptée : tu peux remplir le questionnaire.",
    });
  }

  let idCardFile = existing?.id_card_file || "";
  let idCardMime = existing?.id_card_mime || "";
  let driverLicenseFile = existing?.driver_license_file || "";
  let driverLicenseMime = existing?.driver_license_mime || "";

  if (idCardDataUrl) {
    const savedId = saveBase64Image(idCardDataUrl, `cni_${user.id}`, existing?.id_card_file);
    if (!savedId) {
      return res.status(400).json({ error: "Photo de carte d'identité invalide ou trop lourde (max 8 Mo, JPG/PNG/WEBP)." });
    }
    idCardFile = savedId.filename;
    idCardMime = savedId.mime;
  }

  if (driverLicenseDataUrl) {
    const savedLic = saveBase64Image(driverLicenseDataUrl, `permis_${user.id}`, existing?.driver_license_file);
    if (!savedLic) {
      return res.status(400).json({ error: "Photo de permis de conduire invalide ou trop lourde (max 8 Mo, JPG/PNG/WEBP)." });
    }
    driverLicenseFile = savedLic.filename;
    driverLicenseMime = savedLic.mime;
  }

  if (!idCardFile || !driverLicenseFile) {
    return res.status(400).json({ error: "Merci de joindre la photo de ta carte d'identité et de ton permis de conduire." });
  }

  const now = new Date();
  const nowStr = formatFrenchDateTime(now);
  const heureStr = now.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  const isUpdate = Boolean(existing);

  if (existing) {
    const messages = getUnifiedMessages(user.id, existing.messages_json);
    messages.push({
      type: "systeme",
      auteur: "Mise à jour",
      heure: heureStr,
      texte: "La 1ère demande a été mise à jour par le candidat.",
    });

    db.prepare(
      `UPDATE pre_applications
       SET discord_username = ?, discord_avatar = ?, submitted_at = ?, status = 'En attente',
           cv_text = ?, cover_letter = ?, id_card_file = ?, id_card_mime = ?,
           driver_license_file = ?, driver_license_mime = ?
       WHERE discord_id = ?`
    ).run(
      user.username,
      user.avatar,
      nowStr,
      cvText,
      coverLetter,
      idCardFile,
      idCardMime,
      driverLicenseFile,
      driverLicenseMime,
      user.id
    );
    saveUnifiedMessages(user.id, messages);
  } else {
    const salon = "PRE-" + crypto.randomBytes(3).toString("hex").toUpperCase();
    const initialMessages = [
      {
        auteur: "Recruteur",
        heure: heureStr,
        texte: `Bonjour ${user.username}, ta 1ère demande est bien enregistrée (dossier ${salon}). Tu peux poser tes questions ici en attendant la validation.`,
      },
    ];

    db.prepare(
      `INSERT INTO pre_applications
       (discord_id, salon, discord_username, discord_avatar, submitted_at, status, refusal_count, closed,
        cv_text, cover_letter, id_card_file, id_card_mime, driver_license_file, driver_license_mime, review_note, messages_json)
       VALUES (?, ?, ?, ?, ?, 'En attente', 0, 0, ?, ?, ?, ?, ?, ?, '', ?)`
    ).run(
      user.id,
      salon,
      user.username,
      user.avatar,
      nowStr,
      cvText,
      coverLetter,
      idCardFile,
      idCardMime,
      driverLicenseFile,
      driverLicenseMime,
      JSON.stringify(initialMessages)
    );
    saveUnifiedMessages(user.id, initialMessages);
  }

  const updated = db.prepare("SELECT * FROM pre_applications WHERE discord_id = ?").get(user.id);
  const formattedPre = formatPreRow(updated);
  broadcastSSE("pre:updated", { discordId: user.id, preApplication: formattedPre });

  await sendRecruitmentLog("pre_submit", {
    title: isUpdate ? "✏️ 1ère demande mise à jour" : "📄 Nouvelle 1ère demande reçue",
    candidat: `${user.username} (${user.id})`,
    salon: updated.salon,
    statut: `${updated.status} (${updated.refusal_count}/2 refus)`,
    ip: getClientIp(req),
    userAgent: req.headers["user-agent"] || "",
    extra: `CNI=${Boolean(idCardFile)} | Permis=${Boolean(driverLicenseFile)}`,
    contenu: `CV:\n${cvText}\n---\nLettre:\n${coverLetter}`,
  });

  res.json({
    ok: true,
    preApplication: formattedPre,
    questionnaireUnlocked: updated.status === "Accepté" && !updated.closed,
  });
});

// Message du candidat dans sa 1ère demande (fil unique)
app.post("/api/pre-application/message", requireDiscordAuth, async (req, res) => {
  const user = req.session.discordUser;
  const texte = String(req.body?.texte || "").trim();
  if (!texte) {
    return res.status(400).json({ error: "Message vide." });
  }

  const row = db.prepare("SELECT * FROM pre_applications WHERE discord_id = ?").get(user.id);
  if (!row) {
    return res.status(404).json({ error: "Aucune 1ère demande trouvée." });
  }
  if (row.closed) {
    return res.status(403).json({ error: "Ce dossier est fermé." });
  }

  const messages = getUnifiedMessages(user.id, row.messages_json);
  messages.push({
    auteur: user.username,
    heure: new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }),
    texte,
  });

  saveUnifiedMessages(user.id, messages);
  const updatedPre = db.prepare("SELECT * FROM pre_applications WHERE discord_id = ?").get(user.id);
  const formattedPre = formatPreRow(updatedPre);
  broadcastSSE("pre:updated", { discordId: user.id, preApplication: formattedPre });

  await sendRecruitmentLog("message_candidat", {
    title: "💬 Message candidat envoyé (1ère demande)",
    candidat: `${row.discord_username || user.username} (${user.id})`,
    salon: row.salon,
    auteur: `Candidat (${user.username})`,
    statut: `${row.status} (${row.refusal_count}/2 refus)`,
    ip: getClientIp(req),
    userAgent: req.headers["user-agent"] || "",
    contenu: texte,
  });

  res.json({ ok: true, messages: formattedPre.messages });
});

// Enregistrer ou mettre à jour la candidature complète (questionnaire)
app.post("/api/application", requireDiscordAuth, async (req, res) => {
  const user = req.session.discordUser;
  const preRow = db
    .prepare("SELECT * FROM pre_applications WHERE discord_id = ?")
    .get(user.id);

  if (!preRow || preRow.status !== "Accepté" || preRow.closed) {
    return res.status(403).json({
      error: "Le questionnaire est verrouillé tant que ta première demande n'a pas été acceptée.",
    });
  }

  const existingApp = db
    .prepare("SELECT * FROM applications WHERE discord_id = ?")
    .get(user.id);

  if (existingApp && (existingApp.closed || Number(existingApp.refusal_count || 0) >= 2)) {
    return res.status(403).json({
      error: "Ton dossier de candidature est fermé après 2 refus.",
    });
  }

  const formData = req.body || {};
  const now = new Date();
  const nowStr = formatFrenchDateTime(now);
  const heureStr = now.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  const isUpdate = Boolean(existingApp);

  if (existingApp) {
    const messages = getUnifiedMessages(user.id, existingApp.messages_json);
    messages.push({
      type: "systeme",
      auteur: "Mise à jour",
      heure: heureStr,
      texte: "Le dossier de questionnaire a été mis à jour par le candidat.",
    });

    db.prepare(
      `UPDATE applications
       SET discord_username = ?, submitted_at = ?, status = 'En attente', payload_json = ?
       WHERE discord_id = ?`
    ).run(user.username, nowStr, JSON.stringify(formData), user.id);
    saveUnifiedMessages(user.id, messages);
  } else {
    const salon = "PRIV-" + crypto.randomBytes(3).toString("hex").toUpperCase();
    const unified = getUnifiedMessages(user.id, preRow.messages_json);
    const initialMessages = unified.length
      ? unified
      : [
          {
            auteur: "Recruteur",
            heure: heureStr,
            texte: `Bonjour ${formData.identite || user.username}, ton questionnaire est bien enregistré (statut : En attente). Tu peux échanger ici avec un recruteur.`,
          },
        ];

    db.prepare(
      `INSERT INTO applications
       (discord_id, salon, discord_username, discord_avatar, submitted_at, status, refusal_count, closed, payload_json, messages_json)
       VALUES (?, ?, ?, ?, ?, 'En attente', 0, 0, ?, ?)`
    ).run(
      user.id,
      salon,
      user.username,
      user.avatar,
      nowStr,
      JSON.stringify(formData),
      JSON.stringify(initialMessages)
    );
    saveUnifiedMessages(user.id, initialMessages);
  }

  const updated = db.prepare("SELECT * FROM applications WHERE discord_id = ?").get(user.id);
  const formattedApp = formatAppRow(updated);
  broadcastSSE("app:updated", { discordId: user.id, application: formattedApp });

  await sendRecruitmentLog("app_submit", {
    title: isUpdate ? "✏️ Questionnaire mis à jour" : "📋 Nouvelle candidature reçue",
    candidat: `${formData.identite || user.username} (${user.id})`,
    salon: updated.salon,
    poste: formData.poste || "—",
    statut: `${updated.status} (${updated.refusal_count}/2 refus)`,
    ip: getClientIp(req),
    userAgent: req.headers["user-agent"] || "",
    extra: `Discord HRP: ${formData.discord || "—"} | Âge: ${formData.age || "?"} | Dispos: ${formData.dispos || "—"}`,
    contenu: `Expérience: ${formData.experience || "—"}\nQ1: ${formData.q1 || "—"}\nQ2: ${formData.q2 || "—"}\nQ3: ${formData.q3 || "—"}\nQ4: ${formData.q4 || "—"}\nQ5: ${formData.q5 || "—"}\nS1: ${formData.s1 || "—"}\nS2: ${formData.s2 || "—"}\nS3: ${formData.s3 || "—"}\nMotiv: ${formData.motiv || "—"}`,
  });

  res.json({ ok: true, application: formattedApp });
});

// Message du candidat (questionnaire / fil unique)
app.post("/api/application/message", requireDiscordAuth, async (req, res) => {
  const user = req.session.discordUser;
  const texte = String(req.body?.texte || "").trim();
  if (!texte) {
    return res.status(400).json({ error: "Message vide." });
  }

  const row = db.prepare("SELECT * FROM applications WHERE discord_id = ?").get(user.id);
  if (!row) {
    return res.status(404).json({ error: "Aucune candidature trouvée." });
  }
  if (row.closed) {
    return res.status(403).json({ error: "Ce dossier est fermé." });
  }

  const payload = JSON.parse(row.payload_json);
  const messages = getUnifiedMessages(user.id, row.messages_json);
  messages.push({
    auteur: payload.identite || user.username,
    heure: new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }),
    texte,
  });

  saveUnifiedMessages(user.id, messages);
  const updatedApp = db.prepare("SELECT * FROM applications WHERE discord_id = ?").get(user.id);
  const formattedApp = formatAppRow(updatedApp);
  broadcastSSE("app:updated", { discordId: user.id, application: formattedApp });

  await sendRecruitmentLog("message_candidat", {
    title: "💬 Message candidat envoyé (questionnaire)",
    candidat: `${payload.identite || row.discord_username || user.username} (${user.id})`,
    salon: row.salon,
    auteur: `Candidat (${user.username})`,
    statut: `${row.status} (${row.refusal_count}/2 refus)`,
    ip: getClientIp(req),
    userAgent: req.headers["user-agent"] || "",
    contenu: texte,
  });

  res.json({ ok: true, messages: formattedApp.messages });
});

// Déverrouiller / verrouiller l'accès recruteur
app.post("/api/recruiter/login", async (req, res) => {
  const password = String(req.body?.password || "");
  const user = req.session?.discordUser || null;
  const ip = getClientIp(req);
  const userAgent = req.headers["user-agent"] || "";

  if (password !== RECRUITER_PASSWORD) {
    await sendRecruitmentLog("recruiter_login_fail", {
      title: "⛔ Tentative connexion recruteur échouée",
      auteur: user ? `${user.username} (${user.id})` : "Session web",
      ip,
      userAgent,
    });
    return res.status(401).json({ error: "Mot de passe incorrect." });
  }

  req.session.isRecruiter = true;
  req.session.save(async () => {
    await sendRecruitmentLog("recruiter_login_ok", {
      title: "🛡️ Connexion recruteur réussie",
      auteur: user ? `${user.username} (${user.id})` : "Session web",
      ip,
      userAgent,
    });
    res.json({ ok: true, isRecruiter: true });
  });
});

app.post("/api/recruiter/logout", (req, res) => {
  req.session.isRecruiter = false;
  req.session.save(() => {
    res.json({ ok: true, isRecruiter: false });
  });
});

// Lister pré-candidatures + candidatures (recruteur)
app.get("/api/recruiter/applications", requireRecruiterAuth, (req, res) => {
  const preRows = db.prepare("SELECT * FROM pre_applications ORDER BY rowid DESC").all();
  const appRows = db.prepare("SELECT * FROM applications ORDER BY rowid DESC").all();
  res.json({
    ok: true,
    preApplications: preRows.map(formatPreRow),
    applications: appRows.map(formatAppRow),
  });
});

// Consulter la photo carte d'identité ou permis d'une pré-candidature (recruteur)
app.get("/api/recruiter/pre-applications/:discordId/doc/:kind", requireRecruiterAuth, (req, res) => {
  const { discordId, kind } = req.params;
  const row = db.prepare("SELECT * FROM pre_applications WHERE discord_id = ?").get(discordId);
  if (!row) {
    return res.status(404).json({ error: "Pré-candidature introuvable." });
  }

  let filename = "";
  let mime = "image/jpeg";
  if (kind === "id-card") {
    filename = row.id_card_file;
    mime = row.id_card_mime || "image/jpeg";
  } else if (kind === "driver-license") {
    filename = row.driver_license_file;
    mime = row.driver_license_mime || "image/jpeg";
  } else {
    return res.status(400).json({ error: "Type de document invalide." });
  }

  const fullPath = path.join(uploadsDir, path.basename(filename));
  if (!filename || !fs.existsSync(fullPath)) {
    return res.status(404).json({ error: "Fichier image introuvable." });
  }

  res.setHeader("Content-Type", mime);
  res.sendFile(fullPath);
});

// Envoyer un message recruteur dans une 1ère demande (fil unique)
app.post("/api/recruiter/pre-applications/:discordId/message", requireRecruiterAuth, async (req, res) => {
  const { discordId } = req.params;
  const texte = String(req.body?.texte || "").trim();
  if (!texte) {
    return res.status(400).json({ error: "Message vide." });
  }

  const row = db.prepare("SELECT * FROM pre_applications WHERE discord_id = ?").get(discordId);
  if (!row) {
    return res.status(404).json({ error: "Pré-candidature introuvable." });
  }

  const messages = getUnifiedMessages(discordId, row.messages_json);
  messages.push({
    auteur: "Recruteur",
    heure: new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }),
    texte,
  });

  saveUnifiedMessages(discordId, messages);

  const updated = db.prepare("SELECT * FROM pre_applications WHERE discord_id = ?").get(discordId);
  const formattedPre = formatPreRow(updated);
  broadcastSSE("pre:updated", { discordId, preApplication: formattedPre });

  const dmSent = await sendDiscordDM(
    discordId,
    `💬 **SAMU 93 — Nouveau message d'un recruteur** (dossier \`${row.salon}\`)\n> ${texte}`
  );

  await sendRecruitmentLog("message_recruteur", {
    title: "✉️ Message recruteur envoyé (1ère demande)",
    candidat: `${row.discord_username} (${discordId})`,
    salon: row.salon,
    auteur: "Équipe Recrutement",
    statut: `${row.status} (${row.refusal_count}/2 refus)`,
    ip: getClientIp(req),
    extra: `MP Discord remis : ${dmSent ? "oui" : "non"}`,
    contenu: texte,
  });
  await logDmResult(dmSent, { candidat: `${row.discord_username} (${discordId})`, salon: row.salon, auteur: "Message recruteur" });

  res.json({ ok: true, dmSent, preApplication: formattedPre });
});

// Accepter ou refuser la 1ère demande
app.patch("/api/recruiter/pre-applications/:discordId/status", requireRecruiterAuth, async (req, res) => {
  const { discordId } = req.params;
  const nouveauStatut = String(req.body?.status || "");
  const reviewNote = String(req.body?.reviewNote ?? "").trim();
  const autorises = ["En attente", "Accepté", "Refusé"];

  if (!autorises.includes(nouveauStatut)) {
    return res.status(400).json({ error: "Statut invalide." });
  }

  const row = db.prepare("SELECT * FROM pre_applications WHERE discord_id = ?").get(discordId);
  if (!row) {
    return res.status(404).json({ error: "Pré-candidature introuvable." });
  }

  if (row.status === "Accepté" && nouveauStatut !== "Accepté") {
    return res.status(409).json({
      error: "Cette 1ère demande est déjà acceptée et verrouillée.",
    });
  }

  let refusalCount = Number(row.refusal_count || 0);
  let closed = Boolean(row.closed);
  let finalStatus = nouveauStatut;

  if (nouveauStatut === "Refusé") {
    refusalCount += 1;
    if (refusalCount >= 2) {
      closed = true;
      finalStatus = "Fermé (2/2 refus)";
    } else {
      closed = false;
      finalStatus = "Refusé (1/2 refus - 2e chance)";
    }
  } else if (nouveauStatut === "Accepté") {
    closed = false;
  }

  const messages = getUnifiedMessages(discordId, row.messages_json);
  if (finalStatus !== "En attente") {
    messages.push({
      type: "systeme",
      auteur: "Suivi 1ère demande",
      heure: new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }),
      texte: `Statut mis à jour : ${finalStatus}${reviewNote ? ` — ${reviewNote}` : ""}`,
    });
  }

  db.prepare(
    "UPDATE pre_applications SET status = ?, refusal_count = ?, closed = ?, review_note = ? WHERE discord_id = ?"
  ).run(finalStatus, refusalCount, closed ? 1 : 0, reviewNote, discordId);
  saveUnifiedMessages(discordId, messages);

  const updated = db.prepare("SELECT * FROM pre_applications WHERE discord_id = ?").get(discordId);
  const formattedPre = formatPreRow(updated);
  broadcastSSE("pre:updated", { discordId, preApplication: formattedPre });

  let dmSent = false;
  if (finalStatus !== "En attente") {
    const dmText =
      finalStatus === "Accepté"
        ? `✅ **SAMU 93 — 1ère demande acceptée** (\`${row.salon}\`)\nTu peux maintenant accéder au questionnaire sur le portail.${reviewNote ? `\n**Note :** ${reviewNote}` : ""}`
        : `📌 **SAMU 93 — Mise à jour 1ère demande** (\`${row.salon}\`)\nStatut : **${finalStatus}**${reviewNote ? `\n**Motif :** ${reviewNote}` : ""}`;
    dmSent = await sendDiscordDM(discordId, dmText);
  }

  await sendRecruitmentLog("pre_status", {
    title: closed ? "🔒 1ère demande fermée" : "📌 Statut 1ère demande mis à jour",
    candidat: `${row.discord_username} (${discordId})`,
    salon: row.salon,
    auteur: "Équipe Recrutement",
    statut: `${finalStatus} (${refusalCount}/2 refus)`,
    ip: getClientIp(req),
    extra: `MP Discord remis : ${dmSent ? "oui" : "non"}${reviewNote ? ` | Note: ${reviewNote}` : ""}`,
  });
  if (finalStatus !== "En attente") {
    await logDmResult(dmSent, { candidat: `${row.discord_username} (${discordId})`, salon: row.salon, auteur: "Statut 1ère demande" });
  }

  res.json({ ok: true, dmSent, preApplication: formattedPre });
});

// Fermer / supprimer définitivement une 1ère demande et ses fichiers joints (recruteur)
app.delete("/api/recruiter/pre-applications/:discordId", requireRecruiterAuth, async (req, res) => {
  const { discordId } = req.params;
  const row = db.prepare("SELECT * FROM pre_applications WHERE discord_id = ?").get(discordId);
  if (!row) {
    return res.status(404).json({ error: "Pré-candidature introuvable." });
  }

  deleteFileIfExists(row.id_card_file);
  deleteFileIfExists(row.driver_license_file);
  db.prepare("DELETE FROM pre_applications WHERE discord_id = ?").run(discordId);
  broadcastSSE("pre:deleted", { discordId });

  await sendRecruitmentLog("pre_delete", {
    title: "🗑️ 1ère demande supprimée",
    candidat: `${row.discord_username} (${discordId})`,
    salon: row.salon,
    auteur: "Équipe Recrutement",
    ip: getClientIp(req),
  });

  res.json({ ok: true });
});

// Changer le statut d'un dossier questionnaire
app.patch("/api/recruiter/applications/:discordId/status", requireRecruiterAuth, async (req, res) => {
  const { discordId } = req.params;
  const requestedStatus = String(req.body?.status || "");
  const autorises = ["En attente", "Entretien", "Validé", "Refusé"];
  if (!autorises.includes(requestedStatus)) {
    return res.status(400).json({ error: "Statut invalide." });
  }

  const row = db.prepare("SELECT * FROM applications WHERE discord_id = ?").get(discordId);
  if (!row) {
    return res.status(404).json({ error: "Dossier introuvable." });
  }

  const ancienStatut = row.status || "En attente";
  let refusalCount = Number(row.refusal_count || 0);
  let closed = Boolean(row.closed);
  let nouveauStatut = requestedStatus;
  let sysMessage = "";

  if (requestedStatus === "Refusé") {
    refusalCount += 1;
    if (refusalCount >= 2) {
      closed = true;
      nouveauStatut = "Fermé (2/2 refus)";
      sysMessage = "Ton dossier a été refusé une 2e fois (2/2) : le dossier est désormais fermé.";
    } else {
      closed = false;
      nouveauStatut = "Refusé (1/2 refus)";
      sysMessage = "Ton dossier a été refusé une 1re fois (1/2) : il te reste une 2e chance pour corriger et renvoyer ton dossier.";
    }
  } else {
    sysMessage = `Le statut de ta candidature est passé de « ${ancienStatut} » à « ${nouveauStatut} ».`;
  }

  const messages = getUnifiedMessages(discordId, row.messages_json);
  if (ancienStatut !== nouveauStatut || requestedStatus === "Refusé") {
    messages.push({
      type: "systeme",
      auteur: "Suivi du dossier",
      heure: new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }),
      texte: sysMessage,
    });
  }

  db.prepare(
    "UPDATE applications SET status = ?, refusal_count = ?, closed = ? WHERE discord_id = ?"
  ).run(nouveauStatut, refusalCount, closed ? 1 : 0, discordId);
  saveUnifiedMessages(discordId, messages);

  const updated = db.prepare("SELECT * FROM applications WHERE discord_id = ?").get(discordId);
  const formattedApp = formatAppRow(updated);
  broadcastSSE("app:updated", { discordId, application: formattedApp });

  const dmSent = await sendDiscordDM(
    discordId,
    `📌 **SAMU 93 — Statut de candidature** (Salon \`${row.salon}\`)\nNouveau statut : **${nouveauStatut}**`
  );

  await sendRecruitmentLog("app_status", {
    title: closed ? "🔒 Dossier fermé (2/2 refus)" : "📌 Statut candidature mis à jour",
    candidat: `${row.discord_username} (${discordId})`,
    salon: row.salon,
    auteur: "Équipe Recrutement",
    statut: `${nouveauStatut} (${refusalCount}/2 refus)`,
    ip: getClientIp(req),
    extra: `Ancien statut: ${ancienStatut} | MP Discord remis : ${dmSent ? "oui" : "non"}`,
  });
  await logDmResult(dmSent, { candidat: `${row.discord_username} (${discordId})`, salon: row.salon, auteur: "Statut candidature" });

  res.json({ ok: true, dmSent, application: formattedApp });
});

// Envoyer un message recruteur dans un dossier questionnaire (fil unique)
app.post("/api/recruiter/applications/:discordId/message", requireRecruiterAuth, async (req, res) => {
  const { discordId } = req.params;
  const texte = String(req.body?.texte || "").trim();
  if (!texte) {
    return res.status(400).json({ error: "Message vide." });
  }

  const row = db.prepare("SELECT * FROM applications WHERE discord_id = ?").get(discordId);
  if (!row) {
    return res.status(404).json({ error: "Dossier introuvable." });
  }

  const messages = getUnifiedMessages(discordId, row.messages_json);
  messages.push({
    auteur: "Recruteur",
    heure: new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }),
    texte,
  });

  saveUnifiedMessages(discordId, messages);

  const updated = db.prepare("SELECT * FROM applications WHERE discord_id = ?").get(discordId);
  const formattedApp = formatAppRow(updated);
  broadcastSSE("app:updated", { discordId, application: formattedApp });

  const dmSent = await sendDiscordDM(
    discordId,
    `💬 **SAMU 93 — Nouveau message d'un recruteur** (Salon \`${row.salon}\`)\n> ${texte}`
  );

  await sendRecruitmentLog("message_recruteur", {
    title: "✉️ Message recruteur envoyé (questionnaire)",
    candidat: `${row.discord_username} (${discordId})`,
    salon: row.salon,
    auteur: "Équipe Recrutement",
    statut: `${row.status} (${row.refusal_count}/2 refus)`,
    ip: getClientIp(req),
    extra: `MP Discord remis : ${dmSent ? "oui" : "non"}`,
    contenu: texte,
  });
  await logDmResult(dmSent, { candidat: `${row.discord_username} (${discordId})`, salon: row.salon, auteur: "Message recruteur" });

  res.json({ ok: true, dmSent, application: formattedApp });
});

// Fermer / supprimer définitivement un dossier questionnaire (recruteur)
app.delete("/api/recruiter/applications/:discordId", requireRecruiterAuth, async (req, res) => {
  const { discordId } = req.params;
  const row = db.prepare("SELECT * FROM applications WHERE discord_id = ?").get(discordId);
  if (!row) {
    return res.status(404).json({ error: "Dossier introuvable." });
  }

  db.prepare("DELETE FROM applications WHERE discord_id = ?").run(discordId);
  broadcastSSE("app:deleted", { discordId });

  await sendRecruitmentLog("app_delete", {
    title: "🗑️ Dossier de candidature supprimé",
    candidat: `${row.discord_username} (${discordId})`,
    salon: row.salon,
    auteur: "Équipe Recrutement",
    ip: getClientIp(req),
  });

  res.json({ ok: true });
});

// Archiver une 1ère demande (recruteur)
app.post("/api/recruiter/pre-applications/:discordId/archive", requireRecruiterAuth, async (req, res) => {
  const { discordId } = req.params;
  const row = db.prepare("SELECT * FROM pre_applications WHERE discord_id = ?").get(discordId);
  if (!row) {
    return res.status(404).json({ error: "Pré-candidature introuvable." });
  }

  const nextStatus = String(row.status || "").startsWith("Fermé")
    ? row.status
    : "Archivé";

  db.prepare("UPDATE pre_applications SET closed = 1, status = ? WHERE discord_id = ?").run(nextStatus, discordId);
  const updated = db.prepare("SELECT * FROM pre_applications WHERE discord_id = ?").get(discordId);
  const formattedPre = formatPreRow(updated);
  broadcastSSE("pre:updated", { discordId, preApplication: formattedPre });

  const dmSent = await sendDiscordDM(
    discordId,
    `📦 **SAMU 93 — 1ère demande archivée** (\`${row.salon}\`)\nTon dossier a été classé par l'équipe de recrutement.`
  );

  await sendRecruitmentLog("pre_archive", {
    title: "📦 1ère demande archivée",
    candidat: `${row.discord_username} (${discordId})`,
    salon: row.salon,
    auteur: "Équipe Recrutement",
    statut: nextStatus,
    ip: getClientIp(req),
    extra: `MP Discord remis : ${dmSent ? "oui" : "non"}`,
  });
  await logDmResult(dmSent, { candidat: `${row.discord_username} (${discordId})`, salon: row.salon, auteur: "Archive 1ère demande" });

  res.json({ ok: true, dmSent, preApplication: formattedPre });
});

// Archiver un dossier questionnaire (recruteur)
app.post("/api/recruiter/applications/:discordId/archive", requireRecruiterAuth, async (req, res) => {
  const { discordId } = req.params;
  const row = db.prepare("SELECT * FROM applications WHERE discord_id = ?").get(discordId);
  if (!row) {
    return res.status(404).json({ error: "Dossier introuvable." });
  }

  const nextStatus = String(row.status || "").startsWith("Fermé")
    ? row.status
    : "Archivé";

  db.prepare("UPDATE applications SET closed = 1, status = ? WHERE discord_id = ?").run(nextStatus, discordId);
  const updated = db.prepare("SELECT * FROM applications WHERE discord_id = ?").get(discordId);
  const formattedApp = formatAppRow(updated);
  broadcastSSE("app:updated", { discordId, application: formattedApp });

  const dmSent = await sendDiscordDM(
    discordId,
    `📦 **SAMU 93 — Dossier archivé** (Salon \`${row.salon}\`)\nTa candidature a été archivée par l'équipe de recrutement.`
  );

  await sendRecruitmentLog("app_archive", {
    title: "📦 Dossier archivé",
    candidat: `${row.discord_username} (${discordId})`,
    salon: row.salon,
    auteur: "Équipe Recrutement",
    statut: nextStatus,
    ip: getClientIp(req),
    extra: `MP Discord remis : ${dmSent ? "oui" : "non"}`,
  });
  await logDmResult(dmSent, { candidat: `${row.discord_username} (${discordId})`, salon: row.salon, auteur: "Archive questionnaire" });

  res.json({ ok: true, dmSent, application: formattedApp });
});

// Middleware d'erreurs HTTP centralisé
app.use((err, req, res, next) => {
  const status = Number(err?.status || err?.statusCode || 500);
  sendRecruitmentLog("http_error", {
    title: `🚨 Erreur HTTP ${status}`,
    auteur: req.session?.discordUser?.username || "Anonyme",
    ip: getClientIp(req),
    userAgent: req.headers["user-agent"] || "",
    extra: `${req.method} ${req.originalUrl}`,
    contenu: err?.stack || err?.message || "Erreur interne",
  }).catch(() => {});

  if (res.headersSent) return next(err);
  res.status(status).json({ error: status >= 500 ? "Erreur interne serveur." : err.message });
});

app.listen(PORT, () => {
  console.log(`Serveur SAMU 93 démarré sur http://localhost:${PORT}`);
});