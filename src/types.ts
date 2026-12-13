export interface Server {
  id: number;
  name: string;
}

export interface AdminServer extends Server {
  url: string;
}

export interface ServerProbeSample {
  ts: number;
  ok: boolean;
  latencyMs: number | null;
  status: number;
  error?: string;
}

export interface ServerPlaybackQuality {
  plays: number;
  errors: number;
  rebuffers: number;
  rebuffersPerPlay: number | null;
  avgStartupMs: number | null;
  avgStreamTtfbMs: number | null;
  streamRequests: number;
  streamErrors: number;
  successRate: number | null;
  qualityLabel: 'Excelente' | 'Boa' | 'Instável' | 'Ruim' | 'Sem dados';
  qualityScore: number | null;
  lastEventAt: number | null;
}

export interface ServerMonitorItem {
  id: number;
  name: string;
  url: string;
  rank: number | null;
  status: 'online' | 'slow' | 'offline' | 'pending';
  lastLatencyMs: number | null;
  avgLatencyMs: number | null;
  minLatencyMs: number | null;
  maxLatencyMs: number | null;
  uptimePercent: number | null;
  checksCount: number;
  activeUsers: number;
  httpStatus: number | null;
  lastError: string | null;
  lastCheckedAt: number | null;
  history: ServerProbeSample[];
  playback: ServerPlaybackQuality;
}

export interface ServerMonitorResponse {
  servers: ServerMonitorItem[];
  summary: {
    totalServers: number;
    onlineCount: number;
    slowCount: number;
    offlineCount: number;
    pendingCount: number;
    avgLatencyMs: number | null;
    bestServer: {
      id: number;
      name: string;
      avgLatencyMs: number | null;
      lastLatencyMs: number | null;
      uptimePercent: number | null;
    } | null;
    bestPlaybackServer: {
      id: number;
      name: string;
      qualityLabel: ServerPlaybackQuality['qualityLabel'];
      qualityScore: number | null;
      successRate: number | null;
      avgStartupMs: number | null;
      plays: number;
    } | null;
    totalPlays24h: number;
    isChecking: boolean;
    lastFullCheckAt: number | null;
    intervalSeconds: number;
  };
}

export interface UserInfo {
  username: string;
  password?: string;
  message?: string;
  auth: number | string;
  status: string;
  exp_date: string | null;
  is_trial: string;
  active_cons: string;
  max_connections: string;
  allowed_output_formats?: string[];
}

export interface XtreamResponse {
  user_info: UserInfo;
  server_info: {
    url: string;
    port: string;
    https_port: string;
    server_protocol: string;
    rtmp_port: string;
    timezone: string;
    timestamp_now: number;
    time_now: string;
  };
}

export interface AuthSession {
  server: Server;
  user: string;
  pass: string;
  sessionId: string;
  userInfo?: UserInfo;
}

export interface Category {
  category_id: string;
  category_name: string;
  parent_id: number;
}

export interface Stream {
  num?: number;
  name: string;
  stream_type?: string;
  stream_id?: number;
  series_id?: number;
  stream_icon?: string;
  cover?: string;
  epg_channel_id?: string;
  added?: string;
  category_id?: string;
  custom_sid?: string;
  tv_archive?: number;
  direct_source?: string;
  tv_archive_duration?: number;
  container_extension?: string;
  rating?: string | number;
  year?: string;
}

export interface VodInfo {
  info: {
    movie_image?: string;
    cover_big?: string;
    name?: string;
    o_name?: string;
    plot?: string;
    cast?: string;
    director?: string;
    genre?: string;
    releasedate?: string;
    duration?: string;
    rating?: string | number;
  };
  movie_data?: {
    stream_id: number;
    name: string;
    container_extension?: string;
  };
}

export interface Episode {
  id: string;
  episode_num: number;
  title: string;
  container_extension: string;
  info?: {
    movie_image?: string;
    plot?: string;
    duration?: string;
    rating?: string | number;
  };
}

export interface SeriesInfo {
  seasons: {
    [key: string]: Episode[];
  };
  info: {
    name: string;
    plot?: string;
    cast?: string;
    director?: string;
    genre?: string;
    releaseDate?: string;
    last_modified?: string;
    rating?: string | number;
    cover?: string;
  };
}

export interface EpgListing {
  id?: string;
  title: string;
  description?: string;
  start?: string;
  end?: string;
  start_timestamp?: number;
  stop_timestamp?: number;
}

export interface AppConfig {
  appName: string;
  logoUrl: string | null;
  faviconUrl: string | null;
  publicTrialEnabled?: boolean;
  showRenewLinkInPlayer?: boolean;
}

export interface SigmaSettings {
  publicTrialEnabled: boolean;
  trialServerId: string | null;
  trialPackageId: string | null;
  trialHours: number | null;
  trialCooldownHours: number;
  showRenewLinkInPlayer: boolean;
}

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

export interface SigmaServer {
  id: string;
  name: string;
  type: string;
  status: string;
  max_connections?: number | null;
}

export interface SigmaPackage {
  id: string;
  server_id: string;
  server: string | null;
  name: string;
  status: string;
  is_trial: 'YES' | 'NO' | null;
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
  status: 'ACTIVE' | 'INACTIVE' | 'EXPIRED';
  is_trial: 'YES' | 'NO';
  connections: number;
  server: string | null;
  package: string | null;
  note: string | null;
  plan_price: number | null;
  renew_url: string | null;
  m3u_url: string | null;
  m3u_url_short: string | null;
}

export interface SigmaAccountStatus {
  available: boolean;
  status?: string;
  is_trial?: 'YES' | 'NO';
  expires_at?: string | null;
  package?: string | null;
  connections?: number;
  renew_url?: string | null;
}

export interface OnlineUser {
  id: string;
  user: string;
  serverName: string;
  loginTime: number;
  lastActivity: number;
  duration: number;
  ipAddress?: string;
}

export interface SavedMediaItem {
  key: string;
  mediaType: 'live' | 'movie' | 'series';
  id: number;
  name: string;
  icon?: string;
  container_extension?: string;
  savedAt: number;
}
