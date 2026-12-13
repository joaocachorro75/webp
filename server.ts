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
import {
  SigmaApiError,
  isSigmaConfigured,
  getSigmaBaseUrl,
  getSigmaRateLimit,
  getSigmaMe,
  listAllSigmaServers,
  listAllSigmaPackages,
  listSigmaCustomers,
  findSigmaCustomerByUsername,
  createSigmaCustomer,
  renewSigmaCustomer,
  addSigmaCourtesyDays,
  changeSigmaCustomerPackage,
  changeSigmaCustomerConnections,
  resyncSigmaCustomer,
  deleteSigmaCustomer,
  getSigmaCustomersCount,
  getSigmaExpiringCustomers,
} from "./server/sigmaClient.ts";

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
const SEEDED_SERVERS_FILE = path.join(DATA_DIR, "seeded-servers.json");
const SERVER_MONITOR_FILE = path.join(DATA_DIR, "server-monitor.json");
const PLAYBACK_QUALITY_FILE = path.join(DATA_DIR, "playback-quality.json");
const SESSIONS_FILE = path.join(DATA_DIR, "sessions.json");
const CONFIG_FILE = path.join(DATA_DIR, "config.json");
const ADMIN_AUTH_FILE = path.join(DATA_DIR, "admin-auth.json");
const SIGMA_SETTINGS_FILE = path.join(DATA_DIR, "sigma-settings.json");
const TRIAL_CLAIMS_FILE = path.join(DATA_DIR, "trial-claims.json");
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

function signStreamUrl(targetUrl: string, serverId?: number): { exp: string; sig: string } {
  const exp = String(Date.now() + STREAM_SIGNATURE_TTL_MS);
  const sidPart = typeof serverId === "number" && Number.isFinite(serverId) ? `|${serverId}` : "";
  const sig = crypto
    .createHmac("sha256", STREAM_SIGNING_KEY)
    .update(`${targetUrl}|${exp}${sidPart}`)
    .digest("hex");
  return { exp, sig };
}

function verifyStreamSignature(
  targetUrl: string,
  exp: string,
  sig: string,
  serverIdRaw?: string
): boolean {
  const expMs = Number(exp);
  if (!Number.isFinite(expMs) || Date.now() > expMs) return false;
  const sidPart = serverIdRaw ? `|${serverIdRaw}` : "";
  const expected = crypto
    .createHmac("sha256", STREAM_SIGNING_KEY)
    .update(`${targetUrl}|${exp}${sidPart}`)
    .digest("hex");
  const a = Buffer.from(sig, "utf-8");
  const b = Buffer.from(expected, "utf-8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function buildProxiedSignedUrl(absoluteUrl: string, serverId?: number): string {
  const { exp, sig } = signStreamUrl(absoluteUrl, serverId);
  const sidQuery =
    typeof serverId === "number" && Number.isFinite(serverId) ? `&sid=${serverId}` : "";
  return `/api/stream?url=${encodeURIComponent(absoluteUrl)}&exp=${exp}&sig=${sig}${sidQuery}`;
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

function rewriteHlsPlaylist(
  content: string,
  finalPlaylistUrl: string,
  serverId?: number
): string {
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
              return `URI="${buildProxiedSignedUrl(abs, serverId)}"`;
            } catch {
              return `URI="${uriValue}"`;
            }
          });
        }
        return line;
      }

      try {
        const absoluteUrl = new URL(trimmed, baseUrl).href;
        return buildProxiedSignedUrl(absoluteUrl, serverId);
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
  { id: 7, name: "Mega ZoFlix (Alternativa) / PRIME ZEROUM", url: "http://z1sv.site:80" },
  { id: 8, name: "PRIMELUX", url: "http://primelux.online:80" },
  { id: 9, name: "PRIMEMAX", url: "http://max.primelux.ink" },
  { id: 10, name: "PRIMEULTRA", url: "http://ultra.primelux.ink" },
  { id: 11, name: "PRIMELUX CORE", url: "http://core.primelux.lat" },
  { id: 12, name: "PRIMEONE", url: "http://one.primelux.ink:8880" },
  { id: 13, name: "PRIMEBLACK", url: "http://black.primelux.lat" },
  { id: 14, name: "PRIME ZX", url: "http://zmx.nvxx.online:80" },
  { id: 15, name: "OBIX", url: "http://obix.blog:80" },
];

function normalizeServerKey(url: string): string {
  return url.trim().replace(/\/+$/, "").toLowerCase();
}

function loadSeededServerKeys(existing: ServerRecord[]): Set<string> {
  try {
    if (fs.existsSync(SEEDED_SERVERS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SEEDED_SERVERS_FILE, "utf-8"));
      if (Array.isArray(parsed)) {
        return new Set(parsed.filter((v): v is string => typeof v === "string"));
      }
    }
  } catch (err) {
    console.error("[Storage] Error loading seeded server keys:", err);
  }
  return new Set(existing.map((s) => normalizeServerKey(s.url)));
}

function loadServers(): ServerRecord[] {
  try {
    if (fs.existsSync(SERVERS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SERVERS_FILE, "utf-8"));
      if (Array.isArray(parsed)) {
        const list: ServerRecord[] = parsed;
        const seededKeys = loadSeededServerKeys(list);
        const existingKeys = new Set(list.map((s) => normalizeServerKey(s.url)));
        let nextId = list.length > 0 ? Math.max(...list.map((s) => Number(s.id) || 0)) + 1 : 1;
        let changed = false;
        let seededChanged = !fs.existsSync(SEEDED_SERVERS_FILE);

        // Update existing z1sv.site label once if still using the previous default name
        const z1Entry = list.find(
          (s) =>
            normalizeServerKey(s.url) === "http://z1sv.site:80" &&
            s.name === "Mega ZoFlix (Alternativa)"
        );
        if (z1Entry) {
          z1Entry.name = "Mega ZoFlix (Alternativa) / PRIME ZEROUM";
          changed = true;
        }

        for (const def of DEFAULT_SERVERS) {
          const key = normalizeServerKey(def.url);
          if (!seededKeys.has(key)) {
            seededKeys.add(key);
            seededChanged = true;
            if (!existingKeys.has(key)) {
              list.push({ id: nextId++, name: def.name, url: def.url });
              existingKeys.add(key);
              changed = true;
            }
          }
        }

        if (changed) {
          writeJsonAtomic(SERVERS_FILE, list);
          console.log(`[Storage] Synced new default servers (total: ${list.length})`);
        }
        if (seededChanged) {
          writeJsonAtomic(SEEDED_SERVERS_FILE, Array.from(seededKeys));
        }
        return list;
      }
    } else {
      const seeded = DEFAULT_SERVERS.map((s) => ({ ...s }));
      writeJsonAtomic(SERVERS_FILE, seeded);
      writeJsonAtomic(
        SEEDED_SERVERS_FILE,
        seeded.map((s) => normalizeServerKey(s.url))
      );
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

interface SigmaSettings {
  publicTrialEnabled: boolean;
  trialServerId: string | null;
  trialPackageId: string | null;
  trialHours: number | null;
  trialCooldownHours: number;
  showRenewLinkInPlayer: boolean;
}

const DEFAULT_SIGMA_SETTINGS: SigmaSettings = {
  publicTrialEnabled: false,
  trialServerId: null,
  trialPackageId: null,
  trialHours: null,
  trialCooldownHours: 24,
  showRenewLinkInPlayer: true,
};

function loadSigmaSettings(): SigmaSettings {
  try {
    if (fs.existsSync(SIGMA_SETTINGS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SIGMA_SETTINGS_FILE, "utf-8"));
      if (parsed && typeof parsed === "object") {
        return {
          publicTrialEnabled: Boolean(parsed.publicTrialEnabled),
          trialServerId: typeof parsed.trialServerId === "string" ? parsed.trialServerId : null,
          trialPackageId: typeof parsed.trialPackageId === "string" ? parsed.trialPackageId : null,
          trialHours:
            typeof parsed.trialHours === "number" && parsed.trialHours > 0
              ? parsed.trialHours
              : null,
          trialCooldownHours:
            typeof parsed.trialCooldownHours === "number" && parsed.trialCooldownHours >= 1
              ? Math.min(720, Math.floor(parsed.trialCooldownHours))
              : 24,
          showRenewLinkInPlayer:
            typeof parsed.showRenewLinkInPlayer === "boolean"
              ? parsed.showRenewLinkInPlayer
              : true,
        };
      }
    }
  } catch (err) {
    console.error("[Storage] Error loading sigma settings:", err);
  }
  return { ...DEFAULT_SIGMA_SETTINGS };
}

function saveSigmaSettings(settings: SigmaSettings) {
  try {
    writeJsonAtomic(SIGMA_SETTINGS_FILE, settings);
  } catch (err) {
    console.error("[Storage] Error saving sigma settings:", err);
  }
}

function loadTrialClaims(): Map<string, number> {
  try {
    if (fs.existsSync(TRIAL_CLAIMS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(TRIAL_CLAIMS_FILE, "utf-8"));
      if (Array.isArray(parsed)) return new Map(parsed);
    }
  } catch (err) {
    console.error("[Storage] Error loading trial claims:", err);
  }
  return new Map();
}

function saveTrialClaims(map: Map<string, number>) {
  try {
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const pruned = Array.from(map.entries()).filter(([, ts]) => ts > cutoff);
    writeJsonAtomic(TRIAL_CLAIMS_FILE, pruned);
  } catch (err) {
    console.error("[Storage] Error saving trial claims:", err);
  }
}

interface ServerProbeSample {
  ts: number;
  ok: boolean;
  latencyMs: number | null;
  status: number;
  error?: string;
}

const MONITOR_HISTORY_LIMIT = 24;
const MONITOR_INTERVAL_MS = 5 * 60 * 1000;
const MONITOR_SLOW_THRESHOLD_MS = 900;
const MONITOR_CHECK_COOLDOWN_MS = 5_000;

function loadServerMonitorHistory(): Map<number, ServerProbeSample[]> {
  const map = new Map<number, ServerProbeSample[]>();
  try {
    if (fs.existsSync(SERVER_MONITOR_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SERVER_MONITOR_FILE, "utf-8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [idStr, samples] of Object.entries(parsed)) {
          const id = Number(idStr);
          if (Number.isFinite(id) && Array.isArray(samples)) {
            const clean = samples
              .filter(
                (s): s is ServerProbeSample =>
                  Boolean(s) && typeof s.ts === "number" && typeof s.ok === "boolean"
              )
              .slice(-MONITOR_HISTORY_LIMIT);
            map.set(id, clean);
          }
        }
      }
    }
  } catch (err) {
    console.error("[Monitor] Error loading server monitor history:", err);
  }
  return map;
}

function saveServerMonitorHistory(map: Map<number, ServerProbeSample[]>) {
  try {
    const obj: Record<string, ServerProbeSample[]> = {};
    map.forEach((samples, id) => {
      obj[String(id)] = samples.slice(-MONITOR_HISTORY_LIMIT);
    });
    writeJsonAtomic(SERVER_MONITOR_FILE, obj);
  } catch (err) {
    console.error("[Monitor] Error saving server monitor history:", err);
  }
}

function formatProbeError(err: any, httpStatus?: number): string {
  if (typeof httpStatus === "number" && httpStatus >= 500) {
    return `Erro HTTP ${httpStatus}`;
  }
  const code = String(err?.code || "").toUpperCase();
  const msg = String(err?.message || "");
  if (code === "ECONNABORTED" || /timeout/i.test(msg)) return "Tempo esgotado";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || /resolver/i.test(msg)) {
    return "DNS não resolvido";
  }
  if (code === "ECONNREFUSED") return "Conexão recusada";
  if (code === "ECONNRESET") return "Conexão encerrada";
  if (msg.includes("não permitido")) return "Endereço bloqueado";
  return "Inacessível";
}

interface PlaybackQualityEvent {
  ts: number;
  type: "play_start" | "rebuffer" | "play_error" | "stream_ok" | "stream_err";
  ms?: number;
}

const PLAYBACK_WINDOW_MS = 24 * 60 * 60 * 1000;
const PLAYBACK_EVENTS_LIMIT = 300;
const VALID_PLAYBACK_EVENT_TYPES = new Set([
  "play_start",
  "rebuffer",
  "play_error",
  "stream_ok",
  "stream_err",
]);

function loadPlaybackQualityEvents(): Map<number, PlaybackQualityEvent[]> {
  const map = new Map<number, PlaybackQualityEvent[]>();
  const cutoff = Date.now() - PLAYBACK_WINDOW_MS;
  try {
    if (fs.existsSync(PLAYBACK_QUALITY_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PLAYBACK_QUALITY_FILE, "utf-8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [idStr, events] of Object.entries(parsed)) {
          const id = Number(idStr);
          if (Number.isFinite(id) && Array.isArray(events)) {
            const clean = events
              .filter(
                (e): e is PlaybackQualityEvent =>
                  Boolean(e) &&
                  typeof e.ts === "number" &&
                  e.ts >= cutoff &&
                  VALID_PLAYBACK_EVENT_TYPES.has(e.type)
              )
              .slice(-PLAYBACK_EVENTS_LIMIT);
            if (clean.length > 0) {
              map.set(id, clean);
            }
          }
        }
      }
    }
  } catch (err) {
    console.error("[Monitor] Error loading playback quality data:", err);
  }
  return map;
}

let playbackQualityDirty = false;
let playbackQualitySaveTimer: ReturnType<typeof setTimeout> | null = null;

function flushPlaybackQuality(map: Map<number, PlaybackQualityEvent[]>) {
  if (playbackQualitySaveTimer) {
    clearTimeout(playbackQualitySaveTimer);
    playbackQualitySaveTimer = null;
  }
  playbackQualityDirty = false;
  try {
    const cutoff = Date.now() - PLAYBACK_WINDOW_MS;
    const obj: Record<string, PlaybackQualityEvent[]> = {};
    map.forEach((events, id) => {
      const recent = events.filter((e) => e.ts >= cutoff).slice(-PLAYBACK_EVENTS_LIMIT);
      if (recent.length > 0) {
        obj[String(id)] = recent;
      }
    });
    writeJsonAtomic(PLAYBACK_QUALITY_FILE, obj);
  } catch (err) {
    console.error("[Monitor] Error saving playback quality data:", err);
  }
}

function schedulePlaybackQualitySave(map: Map<number, PlaybackQualityEvent[]>) {
  playbackQualityDirty = true;
  if (playbackQualitySaveTimer) return;
  playbackQualitySaveTimer = setTimeout(() => {
    playbackQualitySaveTimer = null;
    if (playbackQualityDirty) {
      flushPlaybackQuality(map);
    }
  }, 10_000);
  playbackQualitySaveTimer.unref();
}

// ============ INITIALIZE STATE ============
let servers = loadServers();
const sessions = loadSessions();
let appConfig = loadConfig();
let sigmaSettings = loadSigmaSettings();
const trialClaims = loadTrialClaims();
const serverMonitorHistory = loadServerMonitorHistory();
const playbackQualityMap = loadPlaybackQualityEvents();
const playbackRateLimiter = new Map<string, { count: number; resetAt: number }>();
let nextServerId = servers.length > 0 ? Math.max(...servers.map((s) => s.id)) + 1 : 1;
let monitorProbeInFlight: Promise<void> | null = null;
let lastFullMonitorCheckAt: number | null = null;

function recordPlaybackEvent(
  serverId: number,
  type: PlaybackQualityEvent["type"],
  ms?: number
) {
  if (!Number.isFinite(serverId)) return;
  const now = Date.now();
  const cutoff = now - PLAYBACK_WINDOW_MS;
  const list = playbackQualityMap.get(serverId) || [];

  // Prune expired events lazily
  while (list.length > 0 && list[0].ts < cutoff) {
    list.shift();
  }

  const event: PlaybackQualityEvent = { ts: now, type };
  if (typeof ms === "number" && Number.isFinite(ms)) {
    event.ms = Math.max(0, Math.min(60_000, Math.round(ms)));
  }
  list.push(event);
  if (list.length > PLAYBACK_EVENTS_LIMIT) {
    list.splice(0, list.length - PLAYBACK_EVENTS_LIMIT);
  }
  playbackQualityMap.set(serverId, list);
  schedulePlaybackQualitySave(playbackQualityMap);
}

function computeServerPlaybackQuality(serverId: number) {
  const cutoff = Date.now() - PLAYBACK_WINDOW_MS;
  const raw = playbackQualityMap.get(serverId) || [];
  const events = raw.filter((e) => e.ts >= cutoff);

  let plays = 0;
  let errors = 0;
  let rebuffers = 0;
  let streamOk = 0;
  let streamErrors = 0;
  let startupSum = 0;
  let startupCount = 0;
  let ttfbSum = 0;
  let ttfbCount = 0;
  let lastEventAt: number | null = null;

  for (const ev of events) {
    if (lastEventAt === null || ev.ts > lastEventAt) lastEventAt = ev.ts;
    if (ev.type === "play_start") {
      plays += 1;
      if (typeof ev.ms === "number" && ev.ms > 0) {
        startupSum += ev.ms;
        startupCount += 1;
      }
    } else if (ev.type === "play_error") {
      errors += 1;
    } else if (ev.type === "rebuffer") {
      rebuffers += 1;
    } else if (ev.type === "stream_ok") {
      streamOk += 1;
      if (typeof ev.ms === "number" && ev.ms > 0) {
        ttfbSum += ev.ms;
        ttfbCount += 1;
      }
    } else if (ev.type === "stream_err") {
      streamErrors += 1;
    }
  }

  const streamRequests = streamOk + streamErrors;
  const totalAttempts = plays + errors;
  const avgStartupMs = startupCount > 0 ? Math.round(startupSum / startupCount) : null;
  const avgStreamTtfbMs = ttfbCount > 0 ? Math.round(ttfbSum / ttfbCount) : null;
  const rebuffersPerPlay =
    plays > 0 ? Math.round((rebuffers / plays) * 10) / 10 : null;

  let successRate: number | null = null;
  if (totalAttempts > 0) {
    successRate = Math.round((plays / totalAttempts) * 1000) / 10;
  } else if (streamRequests > 0) {
    successRate = Math.round((streamOk / streamRequests) * 1000) / 10;
  }

  let qualityScore: number | null = null;
  let qualityLabel: "Excelente" | "Boa" | "Instável" | "Ruim" | "Sem dados" = "Sem dados";

  if (successRate !== null) {
    let score = successRate;
    if (rebuffersPerPlay !== null && rebuffersPerPlay > 0) {
      score -= Math.min(35, rebuffersPerPlay * 12);
    }
    if (avgStartupMs !== null && avgStartupMs > 2500) {
      score -= Math.min(18, ((avgStartupMs - 2500) / 1000) * 3.5);
    }
    if (streamRequests >= 5 && streamErrors > 0) {
      const segErrPct = (streamErrors / streamRequests) * 100;
      score -= Math.min(20, segErrPct * 0.5);
    }
    qualityScore = Math.max(0, Math.min(100, Math.round(score)));
    if (qualityScore >= 85) qualityLabel = "Excelente";
    else if (qualityScore >= 70) qualityLabel = "Boa";
    else if (qualityScore >= 50) qualityLabel = "Instável";
    else qualityLabel = "Ruim";
  }

  return {
    plays,
    errors,
    rebuffers,
    rebuffersPerPlay,
    avgStartupMs,
    avgStreamTtfbMs,
    streamRequests,
    streamErrors,
    successRate,
    qualityLabel,
    qualityScore,
    lastEventAt,
  };
}

function recordServerProbe(serverId: number, sample: ServerProbeSample) {
  const existing = serverMonitorHistory.get(serverId) || [];
  existing.push(sample);
  if (existing.length > MONITOR_HISTORY_LIMIT) {
    existing.splice(0, existing.length - MONITOR_HISTORY_LIMIT);
  }
  serverMonitorHistory.set(serverId, existing);
}

async function probeSingleServer(server: ServerRecord): Promise<ServerProbeSample> {
  const started = Date.now();
  try {
    const { response } = await axiosWithSafeRedirects(`${server.url}/player_api.php`, {
      method: "get",
      timeout: 6000,
      headers: { "User-Agent": STREAM_USER_AGENT },
    });
    const latencyMs = Date.now() - started;
    const ok = response.status < 500;
    const sample: ServerProbeSample = {
      ts: Date.now(),
      ok,
      latencyMs: ok ? latencyMs : null,
      status: response.status,
      ...(ok ? {} : { error: formatProbeError(null, response.status) }),
    };
    recordServerProbe(server.id, sample);
    return sample;
  } catch (err: any) {
    const sample: ServerProbeSample = {
      ts: Date.now(),
      ok: false,
      latencyMs: null,
      status: 0,
      error: formatProbeError(err),
    };
    recordServerProbe(server.id, sample);
    return sample;
  }
}

async function probeAllServers(force = false): Promise<void> {
  if (monitorProbeInFlight) {
    return monitorProbeInFlight;
  }
  if (
    !force &&
    lastFullMonitorCheckAt !== null &&
    Date.now() - lastFullMonitorCheckAt < MONITOR_CHECK_COOLDOWN_MS
  ) {
    return;
  }

  monitorProbeInFlight = (async () => {
    const snapshot = [...servers];
    const concurrency = 5;
    let cursor = 0;

    const worker = async () => {
      while (cursor < snapshot.length) {
        const current = snapshot[cursor++];
        if (current) {
          await probeSingleServer(current);
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, snapshot.length) }, () => worker())
    );

    // Prune monitor entries for removed servers
    const activeIds = new Set(servers.map((s) => s.id));
    serverMonitorHistory.forEach((_val, id) => {
      if (!activeIds.has(id)) {
        serverMonitorHistory.delete(id);
      }
    });

    lastFullMonitorCheckAt = Date.now();
    saveServerMonitorHistory(serverMonitorHistory);
  })().finally(() => {
    monitorProbeInFlight = null;
  });

  return monitorProbeInFlight;
}

function buildMonitorPayload() {
  const now = Date.now();
  const activeCountById = new Map<number, number>();
  const activeCountByName = new Map<string, number>();

  sessions.forEach((session) => {
    if (now - session.lastActivity <= SESSION_TIMEOUT_MS) {
      if (typeof session.serverId === "number") {
        activeCountById.set(session.serverId, (activeCountById.get(session.serverId) || 0) + 1);
      } else if (session.serverName) {
        activeCountByName.set(
          session.serverName,
          (activeCountByName.get(session.serverName) || 0) + 1
        );
      }
    }
  });

  const items = servers.map((srv) => {
    const history = serverMonitorHistory.get(srv.id) || [];
    const latest = history.length > 0 ? history[history.length - 1] : null;
    const okSamples = history.filter((h) => h.ok && typeof h.latencyMs === "number");
    const latencies = okSamples.map((h) => h.latencyMs as number);

    const avgLatencyMs =
      latencies.length > 0
        ? Math.round(latencies.reduce((acc, n) => acc + n, 0) / latencies.length)
        : null;
    const minLatencyMs = latencies.length > 0 ? Math.min(...latencies) : null;
    const maxLatencyMs = latencies.length > 0 ? Math.max(...latencies) : null;
    const uptimePercent =
      history.length > 0
        ? Math.round((history.filter((h) => h.ok).length / history.length) * 1000) / 10
        : null;

    let status: "online" | "slow" | "offline" | "pending" = "pending";
    if (latest) {
      if (!latest.ok) {
        status = "offline";
      } else if ((latest.latencyMs ?? 0) > MONITOR_SLOW_THRESHOLD_MS) {
        status = "slow";
      } else {
        status = "online";
      }
    }

    const activeUsers =
      (activeCountById.get(srv.id) || 0) + (activeCountByName.get(srv.name) || 0);

    return {
      id: srv.id,
      name: srv.name,
      url: srv.url,
      rank: null as number | null,
      status,
      lastLatencyMs: latest?.ok ? latest.latencyMs : null,
      avgLatencyMs,
      minLatencyMs,
      maxLatencyMs,
      uptimePercent,
      checksCount: history.length,
      activeUsers,
      httpStatus: latest ? latest.status : null,
      lastError: latest && !latest.ok ? latest.error || "Inacessível" : null,
      lastCheckedAt: latest ? latest.ts : null,
      history,
      playback: computeServerPlaybackQuality(srv.id),
    };
  });

  // Rank servers: reachable first, higher uptime (>= 5% diff), real playback quality when available, then lower latency
  const statusWeight = (s: "online" | "slow" | "offline" | "pending") => {
    if (s === "online") return 0;
    if (s === "slow") return 1;
    if (s === "offline") return 2;
    return 3;
  };

  items.sort((a, b) => {
    const wa = statusWeight(a.status);
    const wb = statusWeight(b.status);
    if (wa !== wb) return wa - wb;

    if (a.uptimePercent !== null && b.uptimePercent !== null) {
      if (Math.abs(a.uptimePercent - b.uptimePercent) >= 5) {
        return b.uptimePercent - a.uptimePercent;
      }
    }

    if (
      a.playback.qualityScore !== null &&
      b.playback.qualityScore !== null &&
      Math.abs(a.playback.qualityScore - b.playback.qualityScore) >= 8
    ) {
      return b.playback.qualityScore - a.playback.qualityScore;
    }

    const latA = a.avgLatencyMs ?? a.lastLatencyMs ?? Number.MAX_SAFE_INTEGER;
    const latB = b.avgLatencyMs ?? b.lastLatencyMs ?? Number.MAX_SAFE_INTEGER;
    if (latA !== latB) return latA - latB;

    return a.name.localeCompare(b.name);
  });

  let rankCounter = 1;
  for (const item of items) {
    if (item.status === "online" || item.status === "slow") {
      item.rank = rankCounter++;
    }
  }

  const onlineCount = items.filter((i) => i.status === "online").length;
  const slowCount = items.filter((i) => i.status === "slow").length;
  const offlineCount = items.filter((i) => i.status === "offline").length;
  const pendingCount = items.filter((i) => i.status === "pending").length;

  const reachableLatencies = items
    .filter((i) => (i.status === "online" || i.status === "slow") && i.lastLatencyMs !== null)
    .map((i) => i.lastLatencyMs as number);

  const overallAvgLatency =
    reachableLatencies.length > 0
      ? Math.round(reachableLatencies.reduce((acc, n) => acc + n, 0) / reachableLatencies.length)
      : null;

  const topServer = items.find((i) => i.rank === 1) || null;
  const latestTimestamp = items.reduce<number | null>((maxTs, item) => {
    if (!item.lastCheckedAt) return maxTs;
    return maxTs === null || item.lastCheckedAt > maxTs ? item.lastCheckedAt : maxTs;
  }, lastFullMonitorCheckAt);

  const playbackCandidates = items
    .filter((i) => i.playback.qualityScore !== null)
    .sort((a, b) => {
      const scoreDiff = (b.playback.qualityScore ?? -1) - (a.playback.qualityScore ?? -1);
      if (scoreDiff !== 0) return scoreDiff;
      const startA = a.playback.avgStartupMs ?? Number.MAX_SAFE_INTEGER;
      const startB = b.playback.avgStartupMs ?? Number.MAX_SAFE_INTEGER;
      if (startA !== startB) return startA - startB;
      return b.playback.plays - a.playback.plays;
    });
  const bestPlayback = playbackCandidates[0] || null;
  const totalPlays24h = items.reduce((sum, i) => sum + i.playback.plays, 0);

  return {
    servers: items,
    summary: {
      totalServers: items.length,
      onlineCount,
      slowCount,
      offlineCount,
      pendingCount,
      avgLatencyMs: overallAvgLatency,
      bestServer: topServer
        ? {
            id: topServer.id,
            name: topServer.name,
            avgLatencyMs: topServer.avgLatencyMs,
            lastLatencyMs: topServer.lastLatencyMs,
            uptimePercent: topServer.uptimePercent,
          }
        : null,
      bestPlaybackServer: bestPlayback
        ? {
            id: bestPlayback.id,
            name: bestPlayback.name,
            qualityLabel: bestPlayback.playback.qualityLabel,
            qualityScore: bestPlayback.playback.qualityScore,
            successRate: bestPlayback.playback.successRate,
            avgStartupMs: bestPlayback.playback.avgStartupMs,
            plays: bestPlayback.playback.plays,
          }
        : null,
      totalPlays24h,
      isChecking: monitorProbeInFlight !== null,
      lastFullCheckAt: latestTimestamp,
      intervalSeconds: Math.round(MONITOR_INTERVAL_MS / 1000),
    },
  };
}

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
    const sigmaReady = isSigmaConfigured();
    res.json({
      appName: appConfig.appName,
      logoUrl: appConfig.logoUrl,
      faviconUrl: appConfig.faviconUrl,
      publicTrialEnabled: Boolean(
        sigmaReady &&
          sigmaSettings.publicTrialEnabled &&
          sigmaSettings.trialServerId &&
          sigmaSettings.trialPackageId
      ),
      showRenewLinkInPlayer: Boolean(sigmaReady && sigmaSettings.showRenewLinkInPlayer),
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
      if (serverMonitorHistory.delete(id)) {
        saveServerMonitorHistory(serverMonitorHistory);
      }
      if (playbackQualityMap.delete(id)) {
        flushPlaybackQuality(playbackQualityMap);
      }
    }
    res.json({ success: true });
  });

  app.get("/api/admin/servers/monitor", adminAuth, (_req, res) => {
    res.json(buildMonitorPayload());
  });

  app.post("/api/admin/servers/monitor/check", adminAuth, async (_req, res) => {
    await probeAllServers(false);
    res.json(buildMonitorPayload());
  });

  app.post("/api/admin/servers/monitor/reset-playback", adminAuth, (_req, res) => {
    playbackQualityMap.clear();
    flushPlaybackQuality(playbackQualityMap);
    res.json(buildMonitorPayload());
  });

  // Silent anonymous playback quality metrics from viewer player (rate-limited, no PII stored)
  app.post("/api/playback/quality", (req, res) => {
    const ip = getClientIp(req);
    const now = Date.now();
    const bucket = playbackRateLimiter.get(ip);
    if (!bucket || now > bucket.resetAt) {
      playbackRateLimiter.set(ip, { count: 1, resetAt: now + 60_000 });
    } else if (bucket.count >= 60) {
      return res.status(429).json({ ok: false });
    } else {
      bucket.count += 1;
    }

    const serverId = Number(req.body?.serverId);
    const event = typeof req.body?.event === "string" ? req.body.event : "";
    const msRaw = req.body?.ms;

    if (
      !Number.isFinite(serverId) ||
      !servers.some((s) => s.id === serverId) ||
      (event !== "play_start" && event !== "rebuffer" && event !== "play_error")
    ) {
      return res.status(400).json({ ok: false });
    }

    const ms = typeof msRaw === "number" && Number.isFinite(msRaw) ? msRaw : undefined;
    recordPlaybackEvent(serverId, event, ms);
    return res.status(204).end();
  });

  app.post("/api/admin/servers/:id/test", adminAuth, async (req, res) => {
    const id = Number(req.params.id);
    const server = servers.find((s) => s.id === id);
    if (!server) {
      return res.status(404).json({ error: "Servidor não encontrado." });
    }

    const sample = await probeSingleServer(server);
    saveServerMonitorHistory(serverMonitorHistory);

    res.json({
      reachable: sample.ok,
      status: sample.status,
      latencyMs: sample.latencyMs ?? 0,
      ...(sample.error ? { error: sample.error } : {}),
    });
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
    let trackedServerId: number | undefined;

    const serverIdRaw = typeof req.query.serverId === "string" ? req.query.serverId : "";
    const streamPathRaw = typeof req.query.path === "string" ? req.query.path : "";
    const signedUrlRaw = typeof req.query.url === "string" ? req.query.url : "";
    const expRaw = typeof req.query.exp === "string" ? req.query.exp : "";
    const sigRaw = typeof req.query.sig === "string" ? req.query.sig : "";
    const sidRaw = typeof req.query.sid === "string" ? req.query.sid : "";

    if (serverIdRaw && streamPathRaw) {
      const server = servers.find((s) => s.id === Number(serverIdRaw));
      if (!server) {
        return res.status(404).send("Servidor não encontrado");
      }
      trackedServerId = server.id;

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
      if (!verifyStreamSignature(signedUrlRaw, expRaw, sigRaw, sidRaw || undefined)) {
        return res.status(403).send("Assinatura de stream inválida ou expirada");
      }
      if (sidRaw && Number.isFinite(Number(sidRaw))) {
        trackedServerId = Number(sidRaw);
      }
      targetUrl = signedUrlRaw;
    } else {
      return res.status(400).send("Parâmetros de stream obrigatórios ausentes");
    }

    const urlWithoutQuery = targetUrl.toLowerCase().split("?")[0];
    const looksLikeM3U8 = urlWithoutQuery.endsWith(".m3u8");
    const streamStartMs = Date.now();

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

      const upstreamTtfbMs = Date.now() - streamStartMs;
      if (trackedServerId !== undefined) {
        if (response.status >= 200 && response.status < 400) {
          recordPlaybackEvent(trackedServerId, "stream_ok", upstreamTtfbMs);
        } else if (response.status >= 400) {
          recordPlaybackEvent(trackedServerId, "stream_err", upstreamTtfbMs);
        }
      }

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
        const rewritten = rewriteHlsPlaylist(rawPlaylist, finalUrl, trackedServerId);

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
        if (trackedServerId !== undefined) {
          recordPlaybackEvent(trackedServerId, "stream_err");
        }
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
      if (trackedServerId !== undefined) {
        recordPlaybackEvent(trackedServerId, "stream_err", Date.now() - streamStartMs);
      }
      console.error("[Stream] Proxy error:", error.message);
      if (!res.headersSent) {
        const status = error.message?.includes("não permitido") ? 403 : 502;
        res.status(status).send("Erro ao carregar stream");
      }
    }
  });

  // ============ SIGMA RESELLER API ROUTES ============
  const sendSigmaError = (res: express.Response, err: unknown) => {
    if (err instanceof SigmaApiError) {
      if (err.retryAfter) {
        res.setHeader("Retry-After", String(err.retryAfter));
      }
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        retryAfter: err.retryAfter,
        validationErrors: err.validationErrors,
      });
    }
    const message = err instanceof Error ? err.message : "Erro ao comunicar com a API Sigma.";
    return res.status(502).json({ error: message });
  };

  // Public self-service trial creation (anti-abuse IP cooldown + instant Xtream server match)
  app.post("/api/trial/request", async (req, res) => {
    if (
      !isSigmaConfigured() ||
      !sigmaSettings.publicTrialEnabled ||
      !sigmaSettings.trialServerId ||
      !sigmaSettings.trialPackageId
    ) {
      return res.status(403).json({
        error: "O gerador de teste grátis não está habilitado no momento.",
      });
    }

    const ip = getClientIp(req);
    const cooldownMs = sigmaSettings.trialCooldownHours * 60 * 60 * 1000;
    const lastClaimAt = trialClaims.get(ip) || 0;
    const now = Date.now();
    if (now - lastClaimAt < cooldownMs) {
      const remainingMinutes = Math.max(1, Math.ceil((cooldownMs - (now - lastClaimAt)) / 60_000));
      const remainingHours = Math.ceil(remainingMinutes / 60);
      return res.status(429).json({
        error:
          remainingMinutes >= 60
            ? `Você já gerou um teste recentemente. Tente novamente em cerca de ${remainingHours}h.`
            : `Você já gerou um teste recentemente. Tente novamente em ${remainingMinutes} minutos.`,
      });
    }

    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 80) : "";
    const whatsapp =
      typeof req.body?.whatsapp === "string"
        ? req.body.whatsapp.replace(/[^\d+\s()-]/g, "").trim().slice(0, 30)
        : "";

    try {
      const customer = await createSigmaCustomer({
        server_id: sigmaSettings.trialServerId,
        package_id: sigmaSettings.trialPackageId,
        trial_hours: sigmaSettings.trialHours,
        name: name || null,
        whatsapp: whatsapp || null,
        note: "Teste automático via WebTV",
      });

      trialClaims.set(ip, now);
      saveTrialClaims(trialClaims);

      // Try matching the generated credentials against configured Xtream servers for 1-click login
      let matchedServer: { id: number; name: string } | null = null;
      let userInfo: any = null;

      if (customer.username && customer.password && servers.length > 0) {
        const checks = await Promise.allSettled(
          servers.map(async (srv) => {
            const { response } = await axiosWithSafeRedirects(`${srv.url}/player_api.php`, {
              method: "get",
              params: { username: customer.username, password: customer.password },
              timeout: 7000,
              headers: { "User-Agent": STREAM_USER_AGENT },
            });
            const data = response.data;
            if (response.status === 200 && data?.user_info && Number(data.user_info.auth) === 1) {
              return { server: { id: srv.id, name: srv.name }, user_info: data.user_info };
            }
            throw new Error("Not on this server");
          })
        );
        const match = checks.find((c) => c.status === "fulfilled") as
          | PromiseFulfilledResult<{ server: { id: number; name: string }; user_info: any }>
          | undefined;
        if (match) {
          matchedServer = match.value.server;
          userInfo = match.value.user_info;
        }
      }

      const safeRenewUrl =
        customer.renew_url && /^https?:\/\//i.test(customer.renew_url) ? customer.renew_url : null;

      return res.status(201).json({
        username: customer.username,
        password: customer.password,
        expires_at: customer.expires_at,
        package: customer.package,
        renew_url: safeRenewUrl,
        server: matchedServer,
        user_info: userInfo,
      });
    } catch (err) {
      return sendSigmaError(res, err);
    }
  });

  // Subscriber-authenticated account & renewal URL lookup for Player
  app.post("/api/player/account-status", async (req, res) => {
    if (!isSigmaConfigured() || !sigmaSettings.showRenewLinkInPlayer) {
      return res.json({ available: false });
    }

    const serverId = Number(req.body?.serverId);
    const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const srv = servers.find((s) => s.id === serverId);

    if (!srv || !username || !password) {
      return res.status(400).json({ available: false });
    }

    // Verify caller owns this Xtream account before querying Sigma
    try {
      const { response } = await axiosWithSafeRedirects(`${srv.url}/player_api.php`, {
        method: "get",
        params: { username, password },
        timeout: 8000,
        headers: { "User-Agent": STREAM_USER_AGENT },
      });
      if (response.status !== 200 || Number(response.data?.user_info?.auth) !== 1) {
        return res.status(401).json({ available: false });
      }
    } catch {
      return res.json({ available: false });
    }

    try {
      const customer = await findSigmaCustomerByUsername(username);
      const safeRenewUrl =
        customer.renew_url && /^https?:\/\//i.test(customer.renew_url) ? customer.renew_url : null;
      return res.json({
        available: true,
        status: customer.status,
        is_trial: customer.is_trial,
        expires_at: customer.expires_at,
        package: customer.package,
        connections: customer.connections,
        renew_url: safeRenewUrl,
      });
    } catch {
      return res.json({ available: false });
    }
  });

  // Admin: Sigma overview (me, counts, settings, rate limit)
  app.get("/api/admin/sigma/overview", adminAuth, async (_req, res) => {
    if (!isSigmaConfigured()) {
      return res.json({
        configured: false,
        baseUrl: getSigmaBaseUrl(),
        settings: sigmaSettings,
        rateLimit: getSigmaRateLimit(),
      });
    }

    const [meRes, countRes, expiringRes] = await Promise.allSettled([
      getSigmaMe(),
      getSigmaCustomersCount(),
      getSigmaExpiringCustomers(),
    ]);

    const me = meRes.status === "fulfilled" ? meRes.value : null;
    const meError =
      meRes.status === "rejected"
        ? meRes.reason instanceof Error
          ? meRes.reason.message
          : "Erro ao consultar /me"
        : null;

    const customersCount = countRes.status === "fulfilled" ? countRes.value : null;
    const expiringCount =
      expiringRes.status === "fulfilled"
        ? expiringRes.value.pagination?.total ?? expiringRes.value.data?.length ?? 0
        : null;

    return res.json({
      configured: true,
      baseUrl: getSigmaBaseUrl(),
      settings: sigmaSettings,
      me,
      meError,
      customersCount,
      expiringCount,
      rateLimit: getSigmaRateLimit(),
    });
  });

  // Admin: Update Sigma trial/player settings
  app.put("/api/admin/sigma/settings", adminAuth, (req, res) => {
    const body = req.body || {};
    const next: SigmaSettings = {
      publicTrialEnabled: Boolean(body.publicTrialEnabled),
      trialServerId:
        typeof body.trialServerId === "string" && body.trialServerId.trim()
          ? body.trialServerId.trim()
          : null,
      trialPackageId:
        typeof body.trialPackageId === "string" && body.trialPackageId.trim()
          ? body.trialPackageId.trim()
          : null,
      trialHours:
        body.trialHours !== null && body.trialHours !== "" && Number(body.trialHours) > 0
          ? Number(body.trialHours)
          : null,
      trialCooldownHours:
        Number(body.trialCooldownHours) >= 1
          ? Math.min(720, Math.floor(Number(body.trialCooldownHours)))
          : 24,
      showRenewLinkInPlayer:
        typeof body.showRenewLinkInPlayer === "boolean"
          ? body.showRenewLinkInPlayer
          : sigmaSettings.showRenewLinkInPlayer,
    };

    if (next.publicTrialEnabled && (!next.trialServerId || !next.trialPackageId)) {
      return res.status(400).json({
        error: "Selecione um servidor e um pacote de teste antes de ativar o teste público.",
      });
    }

    sigmaSettings = next;
    saveSigmaSettings(sigmaSettings);
    return res.json({ settings: sigmaSettings });
  });

  // Admin: Fetch Sigma servers & packages catalog
  app.get("/api/admin/sigma/catalog", adminAuth, async (_req, res) => {
    try {
      const [sigmaServers, sigmaPackages] = await Promise.all([
        listAllSigmaServers(),
        listAllSigmaPackages(),
      ]);
      return res.json({
        servers: sigmaServers,
        packages: sigmaPackages,
        rateLimit: getSigmaRateLimit(),
      });
    } catch (err) {
      return sendSigmaError(res, err);
    }
  });

  // Admin: Paginated customers list with filters
  app.get("/api/admin/sigma/customers", adminAuth, async (req, res) => {
    try {
      const page = Math.max(1, Number(req.query.page) || 1);
      const per_page = Math.min(100, Math.max(5, Number(req.query.per_page) || 20));
      const username = typeof req.query.username === "string" ? req.query.username.trim() : "";
      const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
      const is_trial = typeof req.query.is_trial === "string" ? req.query.is_trial.trim() : "";

      const result = await listSigmaCustomers({
        page,
        per_page,
        username: username.length >= 3 ? username : undefined,
        status: ["ACTIVE", "INACTIVE", "EXPIRED"].includes(status) ? status : undefined,
        is_trial: ["YES", "NO"].includes(is_trial) ? is_trial : undefined,
      });

      return res.json({
        data: result.data || [],
        meta: result.meta || {
          current_page: page,
          per_page,
          total: result.data?.length || 0,
          last_page: 1,
          from: null,
          to: null,
        },
        rateLimit: getSigmaRateLimit(),
      });
    } catch (err) {
      return sendSigmaError(res, err);
    }
  });

  // Admin: Expiring customers report
  app.get("/api/admin/sigma/expiring", adminAuth, async (_req, res) => {
    try {
      const result = await getSigmaExpiringCustomers();
      return res.json({
        data: result.data || [],
        pagination: result.pagination || null,
        rateLimit: getSigmaRateLimit(),
      });
    } catch (err) {
      return sendSigmaError(res, err);
    }
  });

  // Admin: Create customer (trial or paid)
  app.post("/api/admin/sigma/customers", adminAuth, async (req, res) => {
    const server_id = typeof req.body?.server_id === "string" ? req.body.server_id.trim() : "";
    const package_id = typeof req.body?.package_id === "string" ? req.body.package_id.trim() : "";

    if (!server_id || !package_id) {
      return res.status(400).json({ error: "Servidor e pacote são obrigatórios." });
    }

    try {
      const customer = await createSigmaCustomer({
        server_id,
        package_id,
        username: typeof req.body?.username === "string" ? req.body.username : undefined,
        password: typeof req.body?.password === "string" ? req.body.password : undefined,
        trial_hours:
          req.body?.trial_hours !== undefined &&
          req.body?.trial_hours !== "" &&
          Number(req.body.trial_hours) > 0
            ? Number(req.body.trial_hours)
            : undefined,
        connections:
          req.body?.connections !== undefined && Number(req.body.connections) >= 1
            ? Number(req.body.connections)
            : undefined,
        name: typeof req.body?.name === "string" ? req.body.name : undefined,
        email: typeof req.body?.email === "string" ? req.body.email : undefined,
        whatsapp: typeof req.body?.whatsapp === "string" ? req.body.whatsapp : undefined,
        note: typeof req.body?.note === "string" ? req.body.note : undefined,
      });

      return res.status(201).json({ data: customer, rateLimit: getSigmaRateLimit() });
    } catch (err) {
      return sendSigmaError(res, err);
    }
  });

  // Admin: Renew customer (or convert trial -> paid)
  app.post("/api/admin/sigma/customers/:id/renew", adminAuth, async (req, res) => {
    try {
      const customer = await renewSigmaCustomer(req.params.id, {
        package_id:
          typeof req.body?.package_id === "string" && req.body.package_id.trim()
            ? req.body.package_id.trim()
            : undefined,
        connections:
          req.body?.connections !== undefined && Number(req.body.connections) >= 1
            ? Number(req.body.connections)
            : undefined,
      });
      return res.json({ data: customer, rateLimit: getSigmaRateLimit() });
    } catch (err) {
      return sendSigmaError(res, err);
    }
  });

  // Admin: Add courtesy days
  app.post("/api/admin/sigma/customers/:id/courtesy-days", adminAuth, async (req, res) => {
    const days = Number(req.body?.days);
    if (!Number.isFinite(days) || days < 1 || days > 365) {
      return res.status(400).json({ error: "Informe um número de dias entre 1 e 365." });
    }
    try {
      const customer = await addSigmaCourtesyDays(req.params.id, days);
      return res.json({ data: customer, rateLimit: getSigmaRateLimit() });
    } catch (err) {
      return sendSigmaError(res, err);
    }
  });

  // Admin: Change package
  app.put("/api/admin/sigma/customers/:id/package", adminAuth, async (req, res) => {
    const packageId = typeof req.body?.package_id === "string" ? req.body.package_id.trim() : "";
    if (!packageId) {
      return res.status(400).json({ error: "Selecione o novo pacote." });
    }
    try {
      const customer = await changeSigmaCustomerPackage(req.params.id, packageId);
      return res.json({ data: customer, rateLimit: getSigmaRateLimit() });
    } catch (err) {
      return sendSigmaError(res, err);
    }
  });

  // Admin: Change connections
  app.put("/api/admin/sigma/customers/:id/connections", adminAuth, async (req, res) => {
    const connections = Number(req.body?.connections);
    if (!Number.isFinite(connections) || connections < 1) {
      return res.status(400).json({ error: "Informe pelo menos 1 conexão." });
    }
    try {
      const customer = await changeSigmaCustomerConnections(req.params.id, connections);
      return res.json({ data: customer, rateLimit: getSigmaRateLimit() });
    } catch (err) {
      return sendSigmaError(res, err);
    }
  });

  // Admin: Resync customer
  app.post("/api/admin/sigma/customers/:id/resync", adminAuth, async (req, res) => {
    try {
      const customer = await resyncSigmaCustomer(req.params.id);
      return res.json({ data: customer, rateLimit: getSigmaRateLimit() });
    } catch (err) {
      return sendSigmaError(res, err);
    }
  });

  // Admin: Delete customer
  app.delete("/api/admin/sigma/customers/:id", adminAuth, async (req, res) => {
    try {
      const result = await deleteSigmaCustomer(req.params.id);
      return res.json({ data: result, rateLimit: getSigmaRateLimit() });
    } catch (err) {
      return sendSigmaError(res, err);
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

  // Periodic background health probes (initial check after 3s, then every 5 min)
  const initialMonitorTimer = setTimeout(() => {
    probeAllServers(true).catch((err) => console.error("[Monitor] Initial probe error:", err));
  }, 3000);
  initialMonitorTimer.unref();

  const monitorInterval = setInterval(() => {
    probeAllServers(true).catch((err) => console.error("[Monitor] Periodic probe error:", err));
  }, MONITOR_INTERVAL_MS);
  monitorInterval.unref();

  // Graceful shutdown for EasyPanel / Docker container stops
  const shutdown = (signal: string) => {
    console.log(`[WebTV] Received ${signal}, shutting down cleanly...`);
    clearTimeout(initialMonitorTimer);
    clearInterval(monitorInterval);
    clearInterval(cleanupInterval);
    if (playbackQualityDirty) {
      flushPlaybackQuality(playbackQualityMap);
    }
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

startServer();
