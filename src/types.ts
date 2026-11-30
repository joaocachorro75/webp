export interface Server {
  id: number;
  name: string;
}

export interface AdminServer extends Server {
  url: string;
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
