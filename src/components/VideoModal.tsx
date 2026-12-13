import React, { useEffect, useRef, useState, useCallback } from 'react';
import Hls from 'hls.js';
import {
  X,
  AlertTriangle,
  RefreshCw,
  Volume2,
  VolumeX,
  Maximize,
  Minimize,
  SkipBack,
  SkipForward,
  Loader2,
  SlidersHorizontal,
} from 'lucide-react';
import { Server, EpgListing } from '../types';

export interface PlayableItem {
  id: number | string;
  name: string;
  mediaType: 'live' | 'movie' | 'series';
  containerExtension?: string;
  subtitle?: string;
}

interface VideoModalProps {
  server: Server;
  user: string;
  pass: string;
  item: PlayableItem;
  onClose: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  hasPrev?: boolean;
  hasNext?: boolean;
}

function decodeBase64Utf8(str?: string): string {
  if (!str) return '';
  try {
    const binary = atob(str);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder('utf-8').decode(bytes);
  } catch {
    return str;
  }
}

export default function VideoModal({
  server,
  user,
  pass,
  item,
  onClose,
  onPrev,
  onNext,
  hasPrev = false,
  hasNext = false,
}: VideoModalProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);

  const [status, setStatus] = useState<'loading' | 'playing' | 'error'>('loading');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [needsUnmute, setNeedsUnmute] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [retrySeed, setRetrySeed] = useState(0);
  const [levels, setLevels] = useState<{ index: number; label: string }[]>([]);
  const [currentLevel, setCurrentLevel] = useState<number>(-1);
  const [showQualityMenu, setShowQualityMenu] = useState(false);
  const [epgNow, setEpgNow] = useState<EpgListing | null>(null);

  const buildStreamUrl = useCallback(
    (forceExt?: string) => {
      const safeUser = encodeURIComponent(user);
      const safePass = encodeURIComponent(pass);
      const safeId = encodeURIComponent(String(item.id));
      let streamPath = '';

      if (item.mediaType === 'live') {
        const ext = forceExt || 'm3u8';
        streamPath = `live/${safeUser}/${safePass}/${safeId}.${ext}`;
      } else if (item.mediaType === 'movie') {
        const ext = forceExt || item.containerExtension || 'mp4';
        streamPath = `movie/${safeUser}/${safePass}/${safeId}.${ext}`;
      } else {
        const ext = forceExt || item.containerExtension || 'mp4';
        streamPath = `series/${safeUser}/${safePass}/${safeId}.${ext}`;
      }

      return `/api/stream?serverId=${server.id}&path=${encodeURIComponent(streamPath)}`;
    },
    [server.id, user, pass, item.id, item.mediaType, item.containerExtension]
  );

  const attemptPlay = useCallback(async (video: HTMLVideoElement) => {
    try {
      video.muted = false;
      setIsMuted(false);
      await video.play();
      setNeedsUnmute(false);
      setStatus('playing');
    } catch (err: any) {
      if (err?.name === 'NotAllowedError') {
        try {
          video.muted = true;
          setIsMuted(true);
          await video.play();
          setNeedsUnmute(true);
          setStatus('playing');
        } catch {
          setStatus('playing');
        }
      }
    }
  }, []);

  // Fetch Short EPG for Live TV channels
  useEffect(() => {
    setEpgNow(null);
    if (item.mediaType !== 'live') return;

    const controller = new AbortController();
    fetch(`/api/xtream/${server.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        username: user,
        password: pass,
        action: 'get_short_epg',
        stream_id: item.id,
        limit: 2,
      }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const first = data?.epg_listings?.[0];
        if (first?.title) {
          setEpgNow({
            ...first,
            title: decodeBase64Utf8(first.title),
            description: decodeBase64Utf8(first.description),
          });
        }
      })
      .catch(() => {});

    return () => controller.abort();
  }, [item.id, item.mediaType, server.id, user, pass]);

  // Core playback lifecycle
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    let cancelled = false;
    let mediaRecoveryAttempts = 0;
    let networkRecoveryAttempts = 0;
    const loadStartedAt = performance.now();
    let hasPlayedOnce = false;
    let hasReportedFatalError = false;
    let isSeeking = false;
    let waitingStartedAt: number | null = null;
    let lastRebufferSentAt = 0;

    const reportMetric = (event: 'play_start' | 'rebuffer' | 'play_error', ms?: number) => {
      fetch('/api/playback/quality', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({
          serverId: server.id,
          event,
          ...(typeof ms === 'number' ? { ms: Math.round(ms) } : {}),
        }),
      }).catch(() => {});
    };

    setStatus('loading');
    setErrorMessage('');
    setLevels([]);
    setCurrentLevel(-1);
    setShowQualityMenu(false);

    const cleanup = () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      video.pause();
      video.removeAttribute('src');
      video.load();
    };

    const primaryExt =
      item.mediaType === 'live' ? 'm3u8' : (item.containerExtension || 'mp4').toLowerCase();
    const useHls = primaryExt === 'm3u8';
    const streamUrl = buildStreamUrl(primaryExt);

    const onSeeking = () => {
      isSeeking = true;
      waitingStartedAt = null;
    };
    const onSeeked = () => {
      isSeeking = false;
    };
    const onPlaying = () => {
      if (cancelled) return;
      setStatus('playing');
      const now = performance.now();
      if (!hasPlayedOnce) {
        hasPlayedOnce = true;
        reportMetric('play_start', now - loadStartedAt);
      } else if (waitingStartedAt !== null) {
        const stallMs = now - waitingStartedAt;
        waitingStartedAt = null;
        if (stallMs >= 700 && now - lastRebufferSentAt > 4000) {
          lastRebufferSentAt = now;
          reportMetric('rebuffer', stallMs);
        }
      }
    };
    const onWaiting = () => {
      if (cancelled) return;
      setStatus('loading');
      if (hasPlayedOnce && !isSeeking && waitingStartedAt === null) {
        waitingStartedAt = performance.now();
      }
    };
    const onNativeError = () => {
      if (cancelled) return;
      if (item.mediaType === 'live' && video.src.includes('.m3u8')) {
        // Fallback to direct MPEG-TS if browser supports it
        video.src = buildStreamUrl('ts');
        attemptPlay(video);
        return;
      }
      if (!hasReportedFatalError) {
        hasReportedFatalError = true;
        reportMetric('play_error');
      }
      setStatus('error');
      setErrorMessage(
        'Não foi possível reproduzir este conteúdo no navegador. O formato ou servidor pode estar indisponível.'
      );
    };

    video.addEventListener('seeking', onSeeking);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('error', onNativeError);

    if (useHls && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: item.mediaType === 'live',
        backBufferLength: 60,
        maxBufferLength: 30,
        manifestLoadingMaxRetry: 3,
        levelLoadingMaxRetry: 3,
        fragLoadingMaxRetry: 4,
      });
      hlsRef.current = hls;

      hls.loadSource(streamUrl);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        if (cancelled) return;
        if (data.levels && data.levels.length > 1) {
          const parsedLevels = data.levels.map((lvl, idx) => ({
            index: idx,
            label: lvl.height ? `${lvl.height}p` : `Nível ${idx + 1}`,
          }));
          setLevels(parsedLevels);
        }
        attemptPlay(video);
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (cancelled || !data.fatal) return;

        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRecoveryAttempts < 2) {
          networkRecoveryAttempts += 1;
          hls.startLoad();
          return;
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveryAttempts < 2) {
          mediaRecoveryAttempts += 1;
          hls.recoverMediaError();
          return;
        }

        hls.destroy();
        hlsRef.current = null;
        if (!hasReportedFatalError) {
          hasReportedFatalError = true;
          reportMetric('play_error');
        }
        setStatus('error');
        setErrorMessage(
          'Não foi possível carregar a transmissão ao vivo. Verifique sua conexão ou tente novamente.'
        );
      });
    } else if (useHls && video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = streamUrl;
      attemptPlay(video);
    } else {
      video.src = streamUrl;
      attemptPlay(video);
    }

    return () => {
      cancelled = true;
      video.removeEventListener('seeking', onSeeking);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('error', onNativeError);
      cleanup();
    };
  }, [buildStreamUrl, item.mediaType, item.containerExtension, attemptPlay, retrySeed, server.id]);

  // Keyboard shortcuts & Fullscreen listener
  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === ' ' && videoRef.current) {
        e.preventDefault();
        if (videoRef.current.paused) {
          videoRef.current.play().catch(() => {});
        } else {
          videoRef.current.pause();
        }
      } else if ((e.key === 'm' || e.key === 'M') && videoRef.current) {
        videoRef.current.muted = !videoRef.current.muted;
        setIsMuted(videoRef.current.muted);
        if (!videoRef.current.muted) setNeedsUnmute(false);
      } else if (e.key === 'f' || e.key === 'F') {
        toggleFullscreen();
      }
    };

    document.addEventListener('fullscreenchange', onFullscreenChange);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  const toggleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      el.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  };

  const handleUnmute = () => {
    if (!videoRef.current) return;
    videoRef.current.muted = false;
    setIsMuted(false);
    setNeedsUnmute(false);
  };

  const handleQualityChange = (levelIndex: number) => {
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelIndex;
      setCurrentLevel(levelIndex);
    }
    setShowQualityMenu(false);
  };

  return (
    <div
      id="player-modal-overlay"
      className="fixed inset-0 z-50 flex flex-col bg-black/95 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={item.name}
    >
      {/* Top Player Bar */}
      <div className="h-14 md:h-16 px-4 md:px-6 border-b border-white/[0.08] bg-[#0B0C10]/95 flex items-center justify-between gap-4 shrink-0">
        <div className="min-w-0 flex-1">
          <h2 id="playing-stream-name" className="text-sm md:text-base font-semibold text-zinc-100 truncate">
            {item.name}
          </h2>
          <div className="flex items-center gap-2 text-xs text-zinc-400 truncate">
            <span id="playing-server-name">{server.name}</span>
            {item.subtitle && (
              <>
                <span aria-hidden="true">·</span>
                <span className="truncate">{item.subtitle}</span>
              </>
            )}
            {epgNow?.title && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-zinc-300 truncate">Agora: {epgNow.title}</span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
          {hasPrev && onPrev && (
            <button
              type="button"
              onClick={onPrev}
              title="Anterior"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-zinc-200 transition-colors cursor-pointer"
            >
              <SkipBack className="w-4 h-4" />
            </button>
          )}
          {hasNext && onNext && (
            <button
              type="button"
              onClick={onNext}
              title="Próximo"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-zinc-200 transition-colors cursor-pointer"
            >
              <SkipForward className="w-4 h-4" />
            </button>
          )}

          {levels.length > 1 && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowQualityMenu((v) => !v)}
                className="min-h-[40px] px-3 flex items-center gap-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs font-medium text-zinc-200 transition-colors cursor-pointer whitespace-nowrap"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>
                  {currentLevel === -1
                    ? 'Auto'
                    : levels.find((l) => l.index === currentLevel)?.label || 'Auto'}
                </span>
              </button>

              {showQualityMenu && (
                <div className="absolute right-0 mt-2 w-32 rounded-xl bg-[#181B23] border border-white/[0.1] shadow-2xl py-1 z-30">
                  <button
                    type="button"
                    onClick={() => handleQualityChange(-1)}
                    className={`w-full text-left px-3 py-2 text-xs transition-colors cursor-pointer ${
                      currentLevel === -1
                        ? 'text-brand-accent font-semibold bg-white/[0.04]'
                        : 'text-zinc-300 hover:bg-white/[0.05]'
                    }`}
                  >
                    Automático
                  </button>
                  {levels.map((lvl) => (
                    <button
                      type="button"
                      key={lvl.index}
                      onClick={() => handleQualityChange(lvl.index)}
                      className={`w-full text-left px-3 py-2 text-xs transition-colors cursor-pointer ${
                        currentLevel === lvl.index
                          ? 'text-brand-accent font-semibold bg-white/[0.04]'
                          : 'text-zinc-300 hover:bg-white/[0.05]'
                      }`}
                    >
                      {lvl.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => setRetrySeed((n) => n + 1)}
            title="Recarregar transmissão"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-zinc-200 transition-colors cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            title="Tela cheia (F)"
            className="hidden sm:flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-zinc-200 transition-colors cursor-pointer"
          >
            {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
          </button>

          <button
            id="close-player-button"
            type="button"
            onClick={onClose}
            title="Fechar (Esc)"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg bg-white/[0.08] hover:bg-red-500/80 text-white transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Video Stage */}
      <div
        ref={containerRef}
        id="player-modal-content"
        className="flex-1 relative flex items-center justify-center bg-black overflow-hidden"
      >
        <video
          id="main-video-element"
          ref={videoRef}
          className="w-full h-full max-h-full object-contain"
          controls
          playsInline
        />

        {/* Loading indicator */}
        {status === 'loading' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/50 pointer-events-none">
            <Loader2 className="w-10 h-10 text-brand-accent animate-spin mb-3" />
            <p className="text-sm text-zinc-300 font-medium">Conectando ao stream...</p>
          </div>
        )}

        {/* Unmute prompt if browser autoplay blocked audio */}
        {needsUnmute && status === 'playing' && isMuted && (
          <button
            type="button"
            onClick={handleUnmute}
            className="absolute top-4 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 px-4 py-2.5 rounded-xl bg-brand-accent hover:bg-brand-accent-hover text-white text-sm font-semibold shadow-xl transition-colors cursor-pointer"
          >
            <VolumeX className="w-4 h-4" />
            <span>Toque para ativar o áudio</span>
          </button>
        )}

        {/* Mute quick toggle on mobile/desktop corner */}
        {status === 'playing' && !needsUnmute && isMuted && (
          <button
            type="button"
            onClick={handleUnmute}
            className="absolute top-4 right-4 z-20 flex items-center gap-1.5 px-3 py-2 rounded-lg bg-black/75 border border-white/15 text-xs text-zinc-200 hover:text-white cursor-pointer"
          >
            <Volume2 className="w-4 h-4" />
            <span>Ativar som</span>
          </button>
        )}

        {/* Error Overlay */}
        {status === 'error' && (
          <div
            id="player-error-display"
            className="absolute inset-0 z-20 flex items-center justify-center bg-black/90 p-6"
          >
            <div className="max-w-md w-full surface-panel p-6 md:p-8 text-center">
              <div className="w-12 h-12 rounded-2xl bg-red-500/10 border border-red-500/20 flex items-center justify-center mx-auto mb-4 text-red-400">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <h3 className="text-lg font-semibold text-white mb-2">Erro na reprodução</h3>
              <p className="text-sm text-zinc-400 leading-relaxed mb-6">{errorMessage}</p>
              <div className="flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => setRetrySeed((n) => n + 1)}
                  className="btn-primary flex items-center gap-2 text-sm"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>Tentar novamente</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="btn-secondary text-sm"
                >
                  Fechar
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
