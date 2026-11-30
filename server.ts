import "dotenv/config";
import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";
import { dirname } from "path";
import fs from "fs";
import crypto from "crypto";
import dns from "dns";
import net from "net";
import axios, { AxiosRequestConfig, AxiosResponse } from "axios";
import https from "https";
import http from "http";
import multer from "multer";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Keep-alive agents for IPTV upstream servers (many Xtream panels use self-signed TLS)
const httpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
});

const httpAgent = new http.Agent({
  keepAlive: true,
});

const STREAM_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

// ============ PERSISTENT DATA STORAGE ============
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, "data"));
const SERVERS_FILE = path.join(DATA_DIR, "servers.json");
const SESSIONS_FILE = path.join(DATA_DIR, "sessions.json");
const CONFIG_FILE = path.join(DATA_DIR, "config.json");
const ADMIN_AUTH_FILE = path.join(DATA_DIR, "admin-auth.json");
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// Atomic JSON write to avoid corruption on container restarts
function writeJsonAtomic(filePath: string, data: unknown) {
  const tempPath = `${filePath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), "utf-8");
  fs.renameSync(tempPath, filePath);
}

// ============ TYPES ============
interface ServerRecord {
  id: number;
  name: string;
  url: string;
}

interface SessionRecord {
  id: string;
  user: string;
  serverName: string;
  serverId?: number;
  loginTime: number;
  lastActivity: number;
  ipAddress?: string;
}

interface AppConfig {
  appName: string;
  logoUrl: string | null;
  faviconUrl: string | null;
}

interface AdminAuthRecord {
  salt: string;
  hash: string;
  createdAt: number;
}

interface AdminSession {
  token: string;
  expiresAt: number;
}

// ============ SECURITY HELPERS ============
const STREAM_SIGNING_KEY = crypto.randomBytes(32);
const STREAM_SIGNATURE_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

const adminSessions = new Map<string, AdminSession>();
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function getEnvAdminPassword(): string {
  return (process.env.ADMIN_PASSWORD || "").trim();
}

function loadAdminAuth(): AdminAuthRecord | null {
  try {
    if (fs.existsSync(ADMIN_AUTH_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(ADMIN_AUTH_FILE, "utf-8"));
      if (parsed && typeof parsed.salt === "string" && typeof parsed.hash === "string") {
        return parsed;
      }
    }
  } catch (err) {
    console.error("[Auth] Error loading admin auth:", err);
  }
  return null;
}

let claimedAdminAuth: AdminAuthRecord | null = loadAdminAuth();

function getAdminAuthSource(): "env" | "claimed" | "none" {
  if (getEnvAdminPassword().length > 0) return "env";
  if (claimedAdminAuth) return "claimed";
  return "none";
}

function hashPassword(password: string, salt?: string): { salt: string; hash: string } {
  const actualSalt = salt || crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, actualSalt, 64).toString("hex");
  return { salt: actualSalt, hash: derived };
}

function verifyAdminPassword(candidate: string): boolean {
  if (typeof candidate !== "string" || !candidate) return false;
  const envPass = getEnvAdminPassword();
  if (envPass.length > 0) {
    const a = crypto.createHash("sha256").update(candidate).digest();
    const b = crypto.createHash("sha256").update(envPass).digest();
    return crypto.timingSafeEqual(a, b);
  }
  if (claimedAdminAuth) {
    const { hash } = hashPassword(candidate, claimedAdminAuth.salt);
    const a = Buffer.from(hash, "hex");
    const b = Buffer.from(claimedAdminAuth.hash, "hex");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  return false;
}

function issueAdminToken(): string {
  const token = crypto.randomBytes(32).toString("hex");
  adminSessions.set(token, {
    token,
    expiresAt: Date.now() + ADMIN_SESSION_TTL_MS,
  });
  return token;
}

function extractBearerToken(req: express.Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  return token || null;
}

function isValidAdminToken(token: string | null): boolean {
  if (!token) return false;
  const session = adminSessions.get(token);
  if (!session) return false;
  if (Date.now() > session.expiresAt) {
    adminSessions.delete(token);
    return false;
  }
  return true;
}

function checkLoginRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
    return true;
  }
  if (entry.count >= 12) {
    return false;
  }
  entry.count += 1;
  return true;
}

function clearLoginRateLimit(ip: string) {
  loginAttempts.delete(ip);
}

// SSRF protection: block private, loopback, link-local, metadata, and non-HTTP(S) URLs
function isPrivateOrReservedIP(ip: string): boolean {
  if (!ip) return true;
  let normalized = ip.toLowerCase();
  if (normalized.startsWith("::ffff:")) {
    normalized = normalized.slice(7);
  }

  const version = net.isIP(normalized);
  if (version === 4) {
    const parts = normalized.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }

  if (version === 6) {
    if (
      normalized === "::" ||
      normalized === "::1" ||
      normalized.startsWith("fc") ||
      normalized.startsWith("fd") ||
      normalized.startsWith("fe8") ||
      normalized.startsWith("fe9") ||
      normalized.startsWith("fea") ||
      normalized.startsWith("feb") ||
      normalized.startsWith("ff")
    ) {
      return true;
    }
    return false;
  }

  return true;
}

async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("URL inválida");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Apenas protocolos HTTP e HTTPS são permitidos");
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new Error("Endereço não permitido");
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIP(host)) {
      throw new Error("Endereço IP privado não permitido");
    }
    return parsed;
  }

  try {
    const records = await dns.promises.lookup(host, { all: true });
    if (!records || records.length === 0) {
      throw new Error("Host não encontrado");
    }
    for (const rec of records) {
      if (isPrivateOrReservedIP(rec.address)) {
        throw new Error("Endereço IP privado não permitido");
      }
    }
  } catch (err: any) {
    if (err?.message?.includes("não permitido")) throw err;
    throw new Error("Não foi possível resolver o endereço do servidor");
  }

  return parsed;
}

function signStreamUrl(targetUrl: string): { exp: string; sig: string } {
  const exp = String(Date.now() + STREAM_SIGNATURE_TTL_MS);
  const sig = crypto
    .createHmac("sha256", STREAM_SIGNING_KEY)
    .update(`${targetUrl}|${exp}`)
    .digest("hex");
  return { exp, sig };
}

function verifyStreamSignature(targetUrl: string, exp: string, sig: string): boolean {
  const expMs = Number(exp);
  if (!Number.isFinite(expMs) || Date.now() > expMs) return false;
  const expected = crypto
    .createHmac("sha256", STREAM_SIGNING_KEY)
    .update(`${targetUrl}|${exp}`)
    .digest("hex");
  const a = Buffer.from(sig, "utf-8");
  const b = Buffer.from(expected, "utf-8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function buildProxiedSignedUrl(absoluteUrl: string): string {
  const { exp, sig } = signStreamUrl(absoluteUrl);
  return `/api/stream?url=${encodeURIComponent(absoluteUrl)}&exp=${exp}&sig=${sig}`;
}

// Follow HTTP redirects manually while enforcing SSRF checks on every hop
async function axiosWithSafeRedirects(
  initialUrl: string,
  config: AxiosRequestConfig,
  maxRedirects = 5
): Promise<{ response: AxiosResponse; finalUrl: string }> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    await assertSafeExternalUrl(currentUrl);

    const response = await axios({
      ...config,
      url: currentUrl,
      maxRedirects: 0,
      validateStatus: () => true,
      httpsAgent,
      httpAgent,
    });

    const isRedirect = [301, 302, 303, 307, 308].includes(response.status);
    const location = response.headers?.location;

    if (isRedirect && location && hop < maxRedirects) {
      // Drain/destroy stream body if this was a stream response
      if (response.data && typeof response.data.destroy === "function") {
        response.data.destroy();
      }
      currentUrl = new URL(location, currentUrl).href;
      continue;
    }

    return { response, finalUrl: currentUrl };
  }

  throw new Error("Limite de redirecionamentos excedido");
}

function rewriteHlsPlaylist(content: string, finalPlaylistUrl: string): string {
  const baseUrl = finalPlaylistUrl;
  const lines = content.split(/\r?\n/);

  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;

      // Rewrite URI="..." inside HLS tags (#EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA, etc.)
      if (trimmed.startsWith("#")) {
        if (trimmed.includes('URI="')) {
          return line.replace(/URI="([^"]+)"/g, (_match, uriValue: string) => {
            try {
              const abs = new URL(uriValue, baseUrl).href;
              return `URI="${buildProxiedSignedUrl(abs)}"`;
            } catch {
              return `URI="${uriValue}"`;
            }
          });
        }
        return line;
      }

      try {
        const absoluteUrl = new URL(trimmed, baseUrl).href;
        return buildProxiedSignedUrl(absoluteUrl);
      } catch {
        return line;
      }
    })
    .join("\n");
}

// ============ FILE UPLOAD CONFIG ============
const SAFE_IMAGE_MIME_TO_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/x-icon": ".ico",
  "image/vnd.microsoft.icon": ".ico",
};

function removeUploadFileIfConfined(uploadUrl: string | null) {
  if (!uploadUrl || !uploadUrl.startsWith("/uploads/")) return;
  const rawName = uploadUrl.slice("/uploads/".length).split("?")[0];
  const safeName = path.basename(rawName);
  const resolved = path.resolve(UPLOADS_DIR, safeName);
  if (resolved.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(resolved)) {
    try {
      fs.unlinkSync(resolved);
    } catch (err) {
      console.error("[Uploads] Could not delete old asset:", err);
    }
  }
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = SAFE_IMAGE_MIME_TO_EXT[file.mimetype.toLowerCase()] || ".png";
    const prefix = file.fieldname === "logo" ? "logo" : "favicon";
    cb(null, `${prefix}-${Date.now()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const mime = (file.mimetype || "").toLowerCase();
    if (SAFE_IMAGE_MIME_TO_EXT[mime]) {
      cb(null, true);
    } else {
      cb(new Error("Formato inválido. Envie PNG, JPG, WEBP, GIF ou ICO."));
    }
  },
});

// ============ DATA HELPERS ============
const DEFAULT_SERVERS: ServerRecord[] = [
  { id: 1, name: "Mega M.Flixx (Principal)", url: "http://mflixx.online" },
  { id: 2, name: "Mega M.Flixx (Alternativa)", url: "http://mflixx.sbs" },
  { id: 3, name: "Mega GoFlix (Principal)", url: "http://mgolive.online" },
  { id: 4, name: "Mega GoFlix (Alternativa)", url: "http://radiodiamomd.com:80" },
  { id: 5, name: "BRSHELBY (Principal)", url: "http://shelby.bxplayer.site" },
  { id: 6, name: "Mega ZoFlix (Principal)", url: "http://mzeroum.online" },
  { id: 7, name: "Mega ZoFlix (Alternativa)", url: "http://z1sv.site:80" },
];

function loadServers(): ServerRecord[] {
  try {
    if (fs.existsSync(SERVERS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SERVERS_FILE, "utf-8"));
      if (Array.isArray(parsed)) return parsed;
    } else {
      const seeded = DEFAULT_SERVERS.map((s) => ({ ...s }));
      writeJsonAtomic(SERVERS_FILE, seeded);
      console.log(`[Storage] Seeded ${seeded.length} default servers`);
      return seeded;
    }
  } catch (err) {
    console.error("[Storage] Error loading servers:", err);
  }
  return [];
}

function saveServers(list: ServerRecord[]) {
  try {
    writeJsonAtomic(SERVERS_FILE, list);
  } catch (err) {
    console.error("[Storage] Error saving servers:", err);
  }
}

function loadSessions(): Map<string, SessionRecord> {
  try {
    if (fs.existsSync(SESSIONS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SESSIONS_FILE, "utf-8"));
      if (Array.isArray(parsed)) return new Map(parsed);
    }
  } catch (err) {
    console.error("[Storage] Error loading sessions:", err);
  }
  return new Map();
}

function saveSessions(map: Map<string, SessionRecord>) {
  try {
    writeJsonAtomic(SESSIONS_FILE, Array.from(map.entries()));
  } catch (err) {
    console.error("[Storage] Error saving sessions:", err);
  }
}

function loadConfig(): AppConfig {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf-8"));
      if (parsed && typeof parsed === "object") {
        return {
          appName: typeof parsed.appName === "string" && parsed.appName.trim() ? parsed.appName : "WebTV",
          logoUrl: typeof parsed.logoUrl === "string" ? parsed.logoUrl : null,
          faviconUrl: typeof parsed.faviconUrl === "string" ? parsed.faviconUrl : null,
        };
      }
    }
  } catch (err) {
    console.error("[Storage] Error loading config:", err);
  }
  return {
    appName: "WebTV",
    logoUrl: null,
    faviconUrl: null,
  };
}

function saveConfig(cfg: AppConfig) {
  try {
    writeJsonAtomic(CONFIG_FILE, cfg);
  } catch (err) {
    console.error("[Storage] Error saving config:", err);
  }
}

// ============ INITIALIZE STATE ============
let servers = loadServers();
const sessions = loadSessions();
let appConfig = loadConfig();
let nextServerId = servers.length > 0 ? Math.max(...servers.map((s) => s.id)) + 1 : 1;

const SESSION_TIMEOUT_MS = 5 * 60 * 1000;

const cleanupInterval = setInterval(() => {
  const now = Date.now();
  let sessionsChanged = false;
  sessions.forEach((session, id) => {
    if (now - session.lastActivity > SESSION_TIMEOUT_MS) {
      sessions.delete(id);
      sessionsChanged = true;
    }
  });
  if (sessionsChanged) {
    saveSessions(sessions);
  }

  adminSessions.forEach((session, token) => {
    if (now > session.expiresAt) {
      adminSessions.delete(token);
    }
  });
}, 60_000);

function getClientIp(req: express.Request): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  return req.ip || req.socket.remoteAddress || "unknown";
}

function isHostRegistered(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return servers.some((s) => {
    try {
      return new URL(s.url).hostname.toLowerCase() === lower;
    } catch {
      return false;
    }
  });
}

async function startServer() {
  const app = express();

  // EasyPanel / Traefik / Nginx reverse proxy support
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  app.use(express.json({ limit: "1mb" }));

  // Healthcheck route for EasyPanel / Docker
  app.get("/api/health", (_req, res) => {
    res.json({
      status: "ok",
      uptime: Math.floor(process.uptime()),
      serversCount: servers.length,
    });
  });

  // Dynamic PWA manifest MUST be registered BEFORE express.static(publicPath)
  app.get("/manifest.json", (_req, res) => {
    const iconUrl = appConfig.logoUrl || "/icon.svg";
    const isSvg = iconUrl.toLowerCase().includes(".svg");
    const iconType = isSvg
      ? "image/svg+xml"
      : iconUrl.toLowerCase().includes(".webp")
        ? "image/webp"
        : iconUrl.toLowerCase().includes(".jpg")
          ? "image/jpeg"
          : "image/png";

    res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.json({
      name: appConfig.appName || "WebTV",
      short_name: appConfig.appName || "WebTV",
      description: "Assista canais ao vivo, filmes e séries",
      start_url: "/",
      display: "standalone",
      background_color: "#0B0C10",
      theme_color: "#F95715",
      orientation: "any",
      icons: [
        { src: iconUrl, sizes: "192x192", type: iconType, purpose: "any" },
        { src: iconUrl, sizes: "512x512", type: iconType, purpose: "any" },
      ],
      categories: ["entertainment", "video"],
      lang: "pt-BR",
      prefer_related_applications: false,
    });
  });

  // Serve uploads safely with nosniff
  app.use(
    "/uploads",
    express.static(UPLOADS_DIR, {
      maxAge: "30d",
      setHeaders: (res) => {
        res.setHeader("X-Content-Type-Options", "nosniff");
      },
    })
  );

  // Serve public assets (sw.js, icon.svg, etc.)
  const publicPath = path.join(__dirname, "public");
  if (fs.existsSync(publicPath)) {
    app.use(express.static(publicPath));
  }

  // ============ ADMIN AUTH MIDDLEWARE & ROUTES ============
  const adminAuth = (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    const token = extractBearerToken(req);
    if (!isValidAdminToken(token)) {
      return res.status(401).json({ error: "Sessão administrativa inválida ou expirada." });
    }
    next();
  };

  app.get("/api/admin/auth/status", (_req, res) => {
    const source = getAdminAuthSource();
    res.json({
      configured: source !== "none",
      source,
    });
  });

  app.post("/api/admin/auth/setup", (req, res) => {
    if (getAdminAuthSource() !== "none") {
      return res.status(403).json({
        error: "A senha de administrador já está configurada.",
      });
    }

    const password = typeof req.body?.password === "string" ? req.body.password.trim() : "";
    if (password.length < 6) {
      return res.status(400).json({
        error: "A senha deve ter pelo menos 6 caracteres.",
      });
    }

    const { salt, hash } = hashPassword(password);
    claimedAdminAuth = { salt, hash, createdAt: Date.now() };
    writeJsonAtomic(ADMIN_AUTH_FILE, claimedAdminAuth);

    const token = issueAdminToken();
    res.json({ token, source: "claimed" });
  });

  app.post("/api/admin/auth/login", (req, res) => {
    const ip = getClientIp(req);
    if (!checkLoginRateLimit(ip)) {
      return res.status(429).json({
        error: "Muitas tentativas de acesso. Aguarde alguns minutos.",
      });
    }

    if (getAdminAuthSource() === "none") {
      return res.status(400).json({
        error: "Configure a senha do administrador antes de fazer login.",
      });
    }

    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!verifyAdminPassword(password)) {
      return res.status(401).json({ error: "Senha de administrador incorreta." });
    }

    clearLoginRateLimit(ip);
    const token = issueAdminToken();
    res.json({ token });
  });

  app.get("/api/admin/auth/verify", adminAuth, (_req, res) => {
    res.json({ ok: true });
  });

  app.post("/api/admin/auth/logout", (req, res) => {
    const token = extractBearerToken(req);
    if (token) adminSessions.delete(token);
    res.json({ success: true });
  });

  // ============ APP CONFIG ROUTES ============
  app.get("/api/config", (_req, res) => {
    res.json({
      appName: appConfig.appName,
      logoUrl: appConfig.logoUrl,
      faviconUrl: appConfig.faviconUrl,
    });
  });

  app.post("/api/config", adminAuth, (req, res) => {
    const rawName = typeof req.body?.appName === "string" ? req.body.appName.trim() : "";
    if (!rawName || rawName.length > 60) {
      return res.status(400).json({ error: "Nome do aplicativo inválido (1 a 60 caracteres)." });
    }
    appConfig.appName = rawName;
    saveConfig(appConfig);
    res.json(appConfig);
  });

  const handleUploadMiddleware = (field: "logo" | "favicon") => {
    return (req: express.Request, res: express.Response, next: express.NextFunction) => {
      upload.single(field)(req, res, (err: any) => {
        if (err) {
          return res.status(400).json({ error: err.message || "Falha ao processar imagem." });
        }
        next();
      });
    };
  };

  app.post("/api/config/logo", adminAuth, handleUploadMiddleware("logo"), (req, res) => {
    if (!req.file) {
      return res.status(400).json({ error: "Nenhum arquivo enviado." });
    }
    removeUploadFileIfConfined(appConfig.logoUrl);
    appConfig.logoUrl = `/uploads/${req.file.filename}`;
    saveConfig(appConfig);
    res.json({ success: true, logoUrl: appConfig.logoUrl });
  });

  app.delete("/api/config/logo", adminAuth, (_req, res) => {
    removeUploadFileIfConfined(appConfig.logoUrl);
    appConfig.logoUrl = null;
    saveConfig(appConfig);
    res.json({ success: true, logoUrl: null });
  });

  app.post("/api/config/favicon", adminAuth, handleUploadMiddleware("favicon"), (req, res) => {
    if (!req.file) {
      return res.status(400).json({ error: "Nenhum arquivo enviado." });
    }
    removeUploadFileIfConfined(appConfig.faviconUrl);
    appConfig.faviconUrl = `/uploads/${req.file.filename}`;
    saveConfig(appConfig);
    res.json({ success: true, faviconUrl: appConfig.faviconUrl });
  });

  app.delete("/api/config/favicon", adminAuth, (_req, res) => {
    removeUploadFileIfConfined(appConfig.faviconUrl);
    appConfig.faviconUrl = null;
    saveConfig(appConfig);
    res.json({ success: true, faviconUrl: null });
  });

  // ============ SERVER ROUTES ============
  // Public server list exposes only id & name (keeps upstream provider DNS private)
  app.get("/api/servers", (_req, res) => {
    res.json(servers.map((s) => ({ id: s.id, name: s.name })));
  });

  // Full server list with URLs (Admin only)
  app.get("/api/admin/servers", adminAuth, (_req, res) => {
    res.json(servers);
  });

  app.post("/api/admin/servers", adminAuth, async (req, res) => {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";

    if (!name || !rawUrl) {
      return res.status(400).json({ error: "Nome e URL do servidor são obrigatórios." });
    }

    try {
      const normalized = rawUrl.replace(/\/+$/, "");
      await assertSafeExternalUrl(normalized);
      const newServer: ServerRecord = { id: nextServerId++, name, url: normalized };
      servers.push(newServer);
      saveServers(servers);
      res.status(201).json(newServer);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "URL do servidor inválida." });
    }
  });

  app.put("/api/admin/servers/:id", adminAuth, async (req, res) => {
    const id = Number(req.params.id);
    const index = servers.findIndex((s) => s.id === id);
    if (index === -1) {
      return res.status(404).json({ error: "Servidor não encontrado." });
    }

    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const rawUrl = typeof req.body?.url === "string" ? req.body.url.trim() : "";
    if (!name || !rawUrl) {
      return res.status(400).json({ error: "Nome e URL do servidor são obrigatórios." });
    }

    try {
      const normalized = rawUrl.replace(/\/+$/, "");
      await assertSafeExternalUrl(normalized);
      servers[index] = { id, name, url: normalized };
      saveServers(servers);
      res.json(servers[index]);
    } catch (err: any) {
      res.status(400).json({ error: err.message || "URL do servidor inválida." });
    }
  });

  app.delete("/api/admin/servers/:id", adminAuth, (req, res) => {
    const id = Number(req.params.id);
    const before = servers.length;
    servers = servers.filter((s) => s.id !== id);
    if (servers.length !== before) {
      saveServers(servers);
    }
    res.json({ success: true });
  });

  app.post("/api/admin/servers/:id/test", adminAuth, async (req, res) => {
    const id = Number(req.params.id);
    const server = servers.find((s) => s.id === id);
    if (!server) {
      return res.status(404).json({ error: "Servidor não encontrado." });
    }

    const started = Date.now();
    try {
      const { response } = await axiosWithSafeRedirects(`${server.url}/player_api.php`, {
        method: "get",
        timeout: 8000,
        headers: { "User-Agent": STREAM_USER_AGENT },
      });
      const latencyMs = Date.now() - started;
      const reachable = response.status < 500;
      res.json({
        reachable,
        status: response.status,
        latencyMs,
      });
    } catch (err: any) {
      res.json({
        reachable: false,
        status: 0,
        latencyMs: Date.now() - started,
        error: err.message || "Falha na conexão",
      });
    }
  });

  // ============ VIEWER SESSION ROUTES ============
  app.post("/api/session", (req, res) => {
    const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId.trim() : "";
    const user = typeof req.body?.user === "string" ? req.body.user.trim() : "";
    const serverName =
      typeof req.body?.serverName === "string" ? req.body.serverName.trim() : "Desconhecido";
    const serverId = typeof req.body?.serverId === "number" ? req.body.serverId : undefined;

    if (!sessionId || !user || sessionId.length > 100 || user.length > 100) {
      return res.status(400).json({ error: "Dados de sessão inválidos." });
    }

    const existing = sessions.get(sessionId);
    const session: SessionRecord = {
      id: sessionId,
      user,
      serverName,
      serverId,
      loginTime: existing?.loginTime || Date.now(),
      lastActivity: Date.now(),
      ipAddress: getClientIp(req),
    };

    sessions.set(sessionId, session);
    saveSessions(sessions);
    res.json({ success: true });
  });

  // Heartbeat also recovers session if container restarted
  app.post("/api/session/heartbeat", (req, res) => {
    const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId.trim() : "";
    if (!sessionId) {
      return res.status(400).json({ error: "sessionId é obrigatório." });
    }

    const existing = sessions.get(sessionId);
    if (existing) {
      existing.lastActivity = Date.now();
      existing.ipAddress = getClientIp(req);
      sessions.set(sessionId, existing);
      saveSessions(sessions);
    } else if (typeof req.body?.user === "string" && req.body.user.trim()) {
      sessions.set(sessionId, {
        id: sessionId,
        user: req.body.user.trim(),
        serverName:
          typeof req.body?.serverName === "string" ? req.body.serverName.trim() : "Desconhecido",
        serverId: typeof req.body?.serverId === "number" ? req.body.serverId : undefined,
        loginTime: Date.now(),
        lastActivity: Date.now(),
        ipAddress: getClientIp(req),
      });
      saveSessions(sessions);
    }

    res.json({ success: true });
  });

  app.delete("/api/session/:sessionId", (req, res) => {
    if (sessions.delete(req.params.sessionId)) {
      saveSessions(sessions);
    }
    res.json({ success: true });
  });

  app.get("/api/sessions", adminAuth, (_req, res) => {
    const now = Date.now();
    const activeSessions = Array.from(sessions.values())
      .filter((s) => now - s.lastActivity < SESSION_TIMEOUT_MS)
      .sort((a, b) => b.lastActivity - a.lastActivity)
      .map((s) => ({
        id: s.id,
        user: s.user,
        serverName: s.serverName,
        loginTime: s.loginTime,
        lastActivity: s.lastActivity,
        duration: Math.max(0, Math.floor((now - s.loginTime) / 1000)),
        ipAddress: s.ipAddress,
      }));
    res.json(activeSessions);
  });

  app.delete("/api/admin/sessions/:sessionId", adminAuth, (req, res) => {
    if (sessions.delete(req.params.sessionId)) {
      saveSessions(sessions);
    }
    res.json({ success: true });
  });

  // ============ XTREAM API ROUTES (POST BODY - CREDENTIALS OUT OF URLS/LOGS) ============
  app.post("/api/xtream/detect", async (req, res) => {
    const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const preferredServerId =
      req.body?.serverId !== undefined && req.body?.serverId !== ""
        ? Number(req.body.serverId)
        : null;

    if (!username || !password) {
      return res.status(400).json({ error: "Usuário e senha são obrigatórios." });
    }

    if (servers.length === 0) {
      return res.status(404).json({
        error: "Nenhum servidor configurado. Contate o administrador.",
        code: "NO_SERVERS",
      });
    }

    const candidates = preferredServerId
      ? servers.filter((s) => s.id === preferredServerId)
      : servers;

    if (candidates.length === 0) {
      return res.status(404).json({ error: "Servidor selecionado não encontrado." });
    }

    // Test candidate servers in parallel for near-instant login
    const results = await Promise.allSettled(
      candidates.map(async (server) => {
        const { response } = await axiosWithSafeRedirects(`${server.url}/player_api.php`, {
          method: "get",
          params: { username, password },
          timeout: 9000,
          headers: { "User-Agent": STREAM_USER_AGENT },
        });

        const data = response.data;
        if (response.status === 200 && data?.user_info && Number(data.user_info.auth) === 1) {
          return {
            server: { id: server.id, name: server.name },
            user_info: data.user_info,
            server_info: data.server_info,
          };
        }
        throw new Error("Invalid credentials");
      })
    );

    const match = results.find((r) => r.status === "fulfilled") as
      | PromiseFulfilledResult<{
          server: { id: number; name: string };
          user_info: any;
          server_info: any;
        }>
      | undefined;

    if (match) {
      return res.json(match.value);
    }

    return res.status(401).json({
      error: "Usuário ou senha incorretos, conta expirada ou servidor indisponível.",
    });
  });

  app.post("/api/xtream/:serverId", async (req, res) => {
    const serverId = Number(req.params.serverId);
    const server = servers.find((s) => s.id === serverId);
    if (!server) {
      return res.status(404).json({ error: "Servidor não encontrado." });
    }

    const username = typeof req.body?.username === "string" ? req.body.username : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!username || !password) {
      return res.status(400).json({ error: "Credenciais são obrigatórias." });
    }

    const allowedParams: Record<string, string> = { username, password };
    const forwardKeys = ["action", "category_id", "series_id", "vod_id", "stream_id", "limit"];
    for (const key of forwardKeys) {
      if (req.body?.[key] !== undefined && req.body?.[key] !== null && req.body?.[key] !== "") {
        allowedParams[key] = String(req.body[key]);
      }
    }

    try {
      const { response } = await axiosWithSafeRedirects(`${server.url}/player_api.php`, {
        method: "get",
        params: allowedParams,
        timeout: 20000,
        headers: { "User-Agent": STREAM_USER_AGENT },
      });

      res.status(response.status).json(response.data);
    } catch (error: any) {
      console.error(`[Xtream] Upstream error for server #${serverId}:`, error.message);
      res.status(502).json({
        error: "Não foi possível comunicar com o servidor Xtream.",
      });
    }
  });

  // Safe image proxy ONLY for hosts matching configured Xtream servers (solves mixed-content HTTP channel logos on HTTPS EasyPanel!)
  app.get("/api/image", async (req, res) => {
    const rawUrl = typeof req.query.url === "string" ? req.query.url : "";
    if (!rawUrl) return res.status(400).end();

    try {
      const parsed = await assertSafeExternalUrl(rawUrl);
      if (!isHostRegistered(parsed.hostname)) {
        return res.status(403).end();
      }

      const { response } = await axiosWithSafeRedirects(rawUrl, {
        method: "get",
        responseType: "arraybuffer",
        timeout: 8000,
        maxContentLength: 3 * 1024 * 1024,
        headers: { "User-Agent": STREAM_USER_AGENT },
      });

      const contentType = String(response.headers["content-type"] || "").toLowerCase();
      if (
        response.status >= 400 ||
        !contentType.startsWith("image/") ||
        contentType.includes("svg")
      ) {
        return res.status(404).end();
      }

      res.setHeader("Content-Type", contentType);
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.send(Buffer.from(response.data));
    } catch {
      res.status(404).end();
    }
  });

  // ============ VIDEO & HLS STREAM PROXY ============
  app.get("/api/stream", async (req, res) => {
    let targetUrl = "";

    const serverIdRaw = typeof req.query.serverId === "string" ? req.query.serverId : "";
    const streamPathRaw = typeof req.query.path === "string" ? req.query.path : "";
    const signedUrlRaw = typeof req.query.url === "string" ? req.query.url : "";
    const expRaw = typeof req.query.exp === "string" ? req.query.exp : "";
    const sigRaw = typeof req.query.sig === "string" ? req.query.sig : "";

    if (serverIdRaw && streamPathRaw) {
      const server = servers.find((s) => s.id === Number(serverIdRaw));
      if (!server) {
        return res.status(404).send("Servidor não encontrado");
      }

      // Strict path check: must start with live/, movie/, or series/ and contain no traversal
      const cleanPath = streamPathRaw.replace(/^\/+/, "");
      if (
        cleanPath.includes("..") ||
        cleanPath.includes("\\") ||
        !/^(live|movie|series)\/[^?\r\n]+$/.test(cleanPath)
      ) {
        return res.status(400).send("Caminho de stream inválido");
      }

      targetUrl = `${server.url}/${cleanPath}`;
    } else if (signedUrlRaw && expRaw && sigRaw) {
      if (!verifyStreamSignature(signedUrlRaw, expRaw, sigRaw)) {
        return res.status(403).send("Assinatura de stream inválida ou expirada");
      }
      targetUrl = signedUrlRaw;
    } else {
      return res.status(400).send("Parâmetros de stream obrigatórios ausentes");
    }

    const urlWithoutQuery = targetUrl.toLowerCase().split("?")[0];
    const looksLikeM3U8 = urlWithoutQuery.endsWith(".m3u8");

    try {
      const upstreamHeaders: Record<string, string> = {
        "User-Agent": STREAM_USER_AGENT,
      };
      if (req.headers.range && !looksLikeM3U8) {
        upstreamHeaders["Range"] = req.headers.range;
      }

      const { response, finalUrl } = await axiosWithSafeRedirects(targetUrl, {
        method: "get",
        responseType: "stream",
        timeout: 30000,
        headers: upstreamHeaders,
      });

      const contentType = String(response.headers["content-type"] || "").toLowerCase();
      const isM3U8 =
        looksLikeM3U8 ||
        contentType.includes("mpegurl") ||
        contentType.includes("m3u8");

      if (isM3U8 && response.status >= 200 && response.status < 300) {
        // Read small M3U8 text playlist (cap at 5MB) and rewrite URLs against finalUrl
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        const MAX_MANIFEST_BYTES = 5 * 1024 * 1024;

        await new Promise<void>((resolve, reject) => {
          response.data.on("data", (chunk: Buffer) => {
            totalBytes += chunk.length;
            if (totalBytes > MAX_MANIFEST_BYTES) {
              response.data.destroy();
              reject(new Error("Playlist HLS excedeu o limite permitido"));
              return;
            }
            chunks.push(chunk);
          });
          response.data.on("end", resolve);
          response.data.on("error", reject);
        });

        const rawPlaylist = Buffer.concat(chunks).toString("utf-8");
        const rewritten = rewriteHlsPlaylist(rawPlaylist, finalUrl);

        res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-store");
        return res.status(200).send(rewritten);
      }

      // Binary video/TS/MP4/MKV passthrough with Range support
      res.status(response.status);

      const forwardHeaders = [
        "content-type",
        "content-length",
        "content-range",
        "accept-ranges",
        "cache-control",
      ];
      for (const header of forwardHeaders) {
        const value = response.headers[header];
        if (value) {
          res.setHeader(header, value);
        }
      }

      if (!response.headers["content-type"]) {
        if (urlWithoutQuery.endsWith(".ts")) {
          res.setHeader("Content-Type", "video/mp2t");
        } else if (urlWithoutQuery.endsWith(".mp4")) {
          res.setHeader("Content-Type", "video/mp4");
        }
      }

      response.data.on("error", (streamErr: Error) => {
        if (!res.headersSent) {
          res.status(502).end();
        } else {
          res.end();
        }
        console.error("[Stream] Upstream stream error:", streamErr.message);
      });

      req.on("close", () => {
        if (response.data && typeof response.data.destroy === "function") {
          response.data.destroy();
        }
      });

      response.data.pipe(res);
    } catch (error: any) {
      console.error("[Stream] Proxy error:", error.message);
      if (!res.headersSent) {
        const status = error.message?.includes("não permitido") ? 403 : 502;
        res.status(status).send("Erro ao carregar stream");
      }
    }
  });

  // ============ FRONTEND SERVING (DEV VITE / PROD STATIC) ============
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    if (fs.existsSync(distPath)) {
      app.use(
        express.static(distPath, {
          maxAge: "7d",
          index: false,
        })
      );
      app.get("*", (_req, res) => {
        res.sendFile(path.resolve(distPath, "index.html"));
      });
    }
  }

  const PORT = Number(process.env.PORT) || 3000;
  const httpServer = app.listen(PORT, "0.0.0.0", () => {
    console.log(`[WebTV] Running on http://0.0.0.0:${PORT}`);
    console.log(`[WebTV] Data dir: ${DATA_DIR} | Servers: ${servers.length} | App: ${appConfig.appName}`);
  });

  // Graceful shutdown for EasyPanel / Docker container stops
  const shutdown = (signal: string) => {
    console.log(`[WebTV] Received ${signal}, shutting down cleanly...`);
    clearInterval(cleanupInterval);
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

startServer();
