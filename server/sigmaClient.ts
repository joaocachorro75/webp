import axios, { AxiosRequestConfig } from "axios";

export const DEFAULT_SIGMA_BASE_URL = "https://pmega.site/api/reseller-api/v1";

export interface SigmaRateLimitInfo {
  limit: number | null;
  remaining: number | null;
  resetAt: number | null;
  retryAfter: number | null;
  updatedAt: number;
}

export interface SigmaPaginationMeta {
  current_page: number;
  per_page: number;
  total: number;
  last_page: number;
  from: number | null;
  to: number | null;
}

export interface SigmaMe {
  id: string;
  username: string;
  creditsBalance: number;
  integrationStatus?: Array<{
    key: string;
    status: string;
    expiresAt: string | null;
  }>;
  membership?: Record<string, unknown>;
}

export interface SigmaServer {
  id: string;
  name: string;
  type: string;
  status: string;
  max_connections?: number | null;
  max_customers?: number | null;
}

export interface SigmaPackage {
  id: string;
  server_id: string;
  server: string | null;
  name: string;
  status: string;
  is_trial: "YES" | "NO" | null;
  is_adult?: boolean;
  plan_price: number;
  credits: number;
  duration: number;
  duration_in: string;
  connections: number;
}

export interface SigmaCustomer {
  id: string;
  server_id: string | null;
  package_id: string | null;
  created_at: string | null;
  expires_at: string | null;
  username: string;
  password: string | null;
  name: string | null;
  email: string | null;
  whatsapp: string | null;
  telegram: string | null;
  status: "ACTIVE" | "INACTIVE" | "EXPIRED";
  is_trial: "YES" | "NO";
  connections: number;
  server: string | null;
  package: string | null;
  note: string | null;
  plan_price: number | null;
  renew_url: string | null;
  m3u_url: string | null;
  m3u_url_short: string | null;
}

export class SigmaApiError extends Error {
  status: number;
  code?: string;
  retryAfter?: number;
  validationErrors?: Record<string, string[]>;

  constructor(
    message: string,
    status: number,
    options?: {
      code?: string;
      retryAfter?: number;
      validationErrors?: Record<string, string[]>;
    }
  ) {
    super(message);
    this.name = "SigmaApiError";
    this.status = status;
    this.code = options?.code;
    this.retryAfter = options?.retryAfter;
    this.validationErrors = options?.validationErrors;
  }
}

let lastRateLimit: SigmaRateLimitInfo = {
  limit: null,
  remaining: null,
  resetAt: null,
  retryAfter: null,
  updatedAt: 0,
};

let blockedUntilMs = 0;

export function getSigmaToken(): string {
  return (process.env.SIGMA_API_TOKEN || "").trim();
}

export function getSigmaBaseUrl(): string {
  const raw = (process.env.SIGMA_API_BASE_URL || DEFAULT_SIGMA_BASE_URL).trim();
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return DEFAULT_SIGMA_BASE_URL;
    }
    return raw.replace(/\/+$/, "");
  } catch {
    return DEFAULT_SIGMA_BASE_URL;
  }
}

export function isSigmaConfigured(): boolean {
  return getSigmaToken().length > 0;
}

export function getSigmaRateLimit(): SigmaRateLimitInfo {
  return { ...lastRateLimit };
}

function parseIntHeader(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value.trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function formatFriendlyError(
  status: number,
  data: any,
  retryAfter: number | null
): { message: string; code?: string; validationErrors?: Record<string, string[]> } {
  const errCode = typeof data?.error === "string" ? data.error : undefined;
  const rawMessage = typeof data?.message === "string" ? data.message : "";

  if (status === 401) {
    return {
      code: "unauthorized",
      message: "Token da API Sigma inválido ou revogado. Verifique SIGMA_API_TOKEN no EasyPanel.",
    };
  }
  if (status === 402) {
    return {
      code: "integration_required",
      message: "A integração Reseller API não está ativa nesta conta do painel Sigma.",
    };
  }
  if (status === 403) {
    if (errCode === "insufficient_scope") {
      return {
        code: errCode,
        message: `O token Sigma não possui o escopo necessário para esta operação. (${rawMessage || "insufficient_scope"})`,
      };
    }
    if (errCode === "ip_not_allowed") {
      return {
        code: errCode,
        message: "O IP deste servidor não está liberado na lista de IPs do token Sigma.",
      };
    }
    return {
      code: errCode || "permission_denied",
      message: `Permissão negada no painel Sigma. Verifique as permissões da sua conta de revenda. (${rawMessage || "permission_denied"})`,
    };
  }
  if (status === 404) {
    return {
      code: "not_found",
      message: rawMessage || "Registro não encontrado no painel Sigma.",
    };
  }
  if (status === 422) {
    const validationErrors =
      data?.errors && typeof data.errors === "object"
        ? (data.errors as Record<string, string[]>)
        : undefined;
    const firstFieldErr = validationErrors
      ? Object.values(validationErrors).flat().find(Boolean)
      : undefined;
    return {
      code: "validation_error",
      message: firstFieldErr || rawMessage || "Dados inválidos enviados para a API Sigma.",
      validationErrors,
    };
  }
  if (status === 429) {
    const wait = retryAfter ? `${retryAfter}s` : "alguns instantes";
    return {
      code: "rate_limited",
      message: `Limite de requisições da API Sigma atingido. Aguarde ${wait} e tente novamente.`,
    };
  }
  return {
    code: errCode,
    message: rawMessage || `Erro na API Sigma (HTTP ${status}).`,
  };
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sigmaRequest<T>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  endpointPath: string,
  options?: {
    params?: Record<string, string | number | undefined>;
    data?: Record<string, unknown>;
    timeoutMs?: number;
  }
): Promise<T> {
  const token = getSigmaToken();
  if (!token) {
    throw new SigmaApiError(
      "SIGMA_API_TOKEN não configurado nas variáveis de ambiente do servidor.",
      503,
      { code: "not_configured" }
    );
  }

  const now = Date.now();
  if (blockedUntilMs > now) {
    const waitSec = Math.ceil((blockedUntilMs - now) / 1000);
    throw new SigmaApiError(
      `Limite de requisições da API Sigma ativo. Aguarde ${waitSec}s.`,
      429,
      { code: "rate_limited", retryAfter: waitSec }
    );
  }

  const baseUrl = getSigmaBaseUrl();
  const url = `${baseUrl}${endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`}`;

  const cleanParams: Record<string, string | number> = {};
  if (options?.params) {
    for (const [k, v] of Object.entries(options.params)) {
      if (v !== undefined && v !== null && v !== "") {
        cleanParams[k] = v;
      }
    }
  }

  const reqConfig: AxiosRequestConfig = {
    method,
    url,
    params: Object.keys(cleanParams).length > 0 ? cleanParams : undefined,
    data: options?.data,
    timeout: options?.timeoutMs ?? 15_000,
    validateStatus: () => true,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(options?.data ? { "Content-Type": "application/json" } : {}),
      "User-Agent": "XtreamWebPlayer-SigmaIntegration/1.0",
    },
  };

  // Safe single retry with Retry-After ONLY for idempotent GET requests
  const maxAttempts = method === "GET" ? 2 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const response = await axios(reqConfig);

    const limit = parseIntHeader(response.headers?.["x-ratelimit-limit"]);
    const remaining = parseIntHeader(response.headers?.["x-ratelimit-remaining"]);
    const retryAfter = parseIntHeader(response.headers?.["retry-after"]);
    const resetAt = parseIntHeader(response.headers?.["x-ratelimit-reset"]);

    if (limit !== null || remaining !== null || retryAfter !== null) {
      lastRateLimit = {
        limit: limit ?? lastRateLimit.limit,
        remaining: remaining ?? lastRateLimit.remaining,
        resetAt: resetAt ?? lastRateLimit.resetAt,
        retryAfter,
        updatedAt: Date.now(),
      };
    }

    if (response.status >= 200 && response.status < 300) {
      return response.data as T;
    }

    if (response.status === 429) {
      const waitSec = retryAfter ?? 3;
      blockedUntilMs = Date.now() + Math.min(waitSec, 60) * 1000;
      if (attempt < maxAttempts && waitSec <= 5) {
        const jitter = Math.floor(Math.random() * 250);
        await sleep(waitSec * 1000 + jitter);
        blockedUntilMs = 0;
        continue;
      }
    }

    const formatted = formatFriendlyError(response.status, response.data, retryAfter);
    throw new SigmaApiError(formatted.message, response.status, {
      code: formatted.code,
      retryAfter: retryAfter ?? undefined,
      validationErrors: formatted.validationErrors,
    });
  }

  throw new SigmaApiError("Falha ao comunicar com a API Sigma.", 502);
}

// ============ DOCUMENTED SIGMA RESELLER API v1 METHODS ============

export async function getSigmaMe(): Promise<SigmaMe> {
  const res = await sigmaRequest<{ data: SigmaMe }>("GET", "/me");
  return res.data;
}

export async function listAllSigmaServers(): Promise<SigmaServer[]> {
  const all: SigmaServer[] = [];
  let page = 1;
  while (page <= 10) {
    const res = await sigmaRequest<{ data: SigmaServer[]; meta?: SigmaPaginationMeta }>(
      "GET",
      "/servers",
      { params: { page, per_page: 100 } }
    );
    if (Array.isArray(res?.data)) {
      all.push(...res.data);
    }
    const lastPage = res?.meta?.last_page ?? 1;
    if (page >= lastPage) break;
    page += 1;
  }
  return all;
}

export async function listAllSigmaPackages(): Promise<SigmaPackage[]> {
  const all: SigmaPackage[] = [];
  let page = 1;
  while (page <= 15) {
    const res = await sigmaRequest<{ data: SigmaPackage[]; meta?: SigmaPaginationMeta }>(
      "GET",
      "/packages",
      { params: { page, per_page: 100 } }
    );
    if (Array.isArray(res?.data)) {
      all.push(...res.data);
    }
    const lastPage = res?.meta?.last_page ?? 1;
    if (page >= lastPage) break;
    page += 1;
  }
  return all;
}

export async function listSigmaCustomers(params: {
  page?: number;
  per_page?: number;
  username?: string;
  status?: string;
  is_trial?: string;
}): Promise<{ data: SigmaCustomer[]; meta: SigmaPaginationMeta }> {
  return sigmaRequest<{ data: SigmaCustomer[]; meta: SigmaPaginationMeta }>(
    "GET",
    "/customers",
    { params }
  );
}

export async function findSigmaCustomerByUsername(username: string): Promise<SigmaCustomer> {
  const res = await sigmaRequest<{ data: SigmaCustomer }>(
    "GET",
    `/customers/by-username/${encodeURIComponent(username)}`
  );
  return res.data;
}

export async function createSigmaCustomer(payload: {
  server_id: string;
  package_id: string;
  username?: string;
  password?: string;
  trial_hours?: number | null;
  connections?: number;
  name?: string | null;
  email?: string | null;
  whatsapp?: string | null;
  telegram?: string | null;
  note?: string | null;
}): Promise<SigmaCustomer> {
  const cleanPayload: Record<string, unknown> = {
    server_id: payload.server_id,
    package_id: payload.package_id,
  };
  if (payload.username?.trim()) cleanPayload.username = payload.username.trim();
  if (payload.password?.trim()) cleanPayload.password = payload.password.trim();
  if (typeof payload.trial_hours === "number" && payload.trial_hours > 0) {
    cleanPayload.trial_hours = payload.trial_hours;
  }
  if (typeof payload.connections === "number" && payload.connections >= 1) {
    cleanPayload.connections = Math.floor(payload.connections);
  }
  if (payload.name?.trim()) cleanPayload.name = payload.name.trim();
  if (payload.email?.trim()) cleanPayload.email = payload.email.trim();
  if (payload.whatsapp?.trim()) cleanPayload.whatsapp = payload.whatsapp.trim();
  if (payload.telegram?.trim()) cleanPayload.telegram = payload.telegram.trim();
  if (payload.note?.trim()) cleanPayload.note = payload.note.trim();

  const res = await sigmaRequest<{ data: SigmaCustomer }>("POST", "/customers", {
    data: cleanPayload,
    timeoutMs: 25_000,
  });
  return res.data;
}

export async function renewSigmaCustomer(
  customerId: string,
  payload?: { package_id?: string; connections?: number }
): Promise<SigmaCustomer> {
  const body: Record<string, unknown> = {};
  if (payload?.package_id) body.package_id = payload.package_id;
  if (typeof payload?.connections === "number" && payload.connections >= 1) {
    body.connections = Math.floor(payload.connections);
  }
  const res = await sigmaRequest<{ data: SigmaCustomer }>(
    "POST",
    `/customers/${encodeURIComponent(customerId)}/renew`,
    { data: body, timeoutMs: 25_000 }
  );
  return res.data;
}

export async function addSigmaCourtesyDays(
  customerId: string,
  days: number
): Promise<SigmaCustomer> {
  const res = await sigmaRequest<{ data: SigmaCustomer }>(
    "POST",
    `/customers/${encodeURIComponent(customerId)}/courtesy-days`,
    { data: { days: Math.max(1, Math.min(365, Math.floor(days))) } }
  );
  return res.data;
}

export async function changeSigmaCustomerPackage(
  customerId: string,
  packageId: string
): Promise<SigmaCustomer> {
  const res = await sigmaRequest<{ data: SigmaCustomer }>(
    "PUT",
    `/customers/${encodeURIComponent(customerId)}/package`,
    { data: { package_id: packageId } }
  );
  return res.data;
}

export async function changeSigmaCustomerConnections(
  customerId: string,
  connections: number
): Promise<SigmaCustomer> {
  const res = await sigmaRequest<{ data: SigmaCustomer }>(
    "PUT",
    `/customers/${encodeURIComponent(customerId)}/connections`,
    { data: { connections: Math.max(1, Math.floor(connections)) } }
  );
  return res.data;
}

export async function resyncSigmaCustomer(customerId: string): Promise<SigmaCustomer> {
  const res = await sigmaRequest<{ data: SigmaCustomer }>(
    "POST",
    `/customers/${encodeURIComponent(customerId)}/resync`
  );
  return res.data;
}

export async function deleteSigmaCustomer(customerId: string): Promise<{ deleted_at: string }> {
  const res = await sigmaRequest<{ data: { deleted_at: string } }>(
    "DELETE",
    `/customers/${encodeURIComponent(customerId)}`
  );
  return res.data;
}

export async function getSigmaCustomersCount(): Promise<number> {
  const res = await sigmaRequest<{ data: { count: number } }>("GET", "/reports/customers-count");
  return res.data?.count ?? 0;
}

export async function getSigmaExpiringCustomers(): Promise<{
  data: SigmaCustomer[];
  pagination?: SigmaPaginationMeta;
}> {
  return sigmaRequest<{ data: SigmaCustomer[]; pagination?: SigmaPaginationMeta }>(
    "GET",
    "/reports/expiring"
  );
}
