import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Tv,
  Film,
  Clapperboard,
  Heart,
  Clock,
  LogOut,
  Search,
  ChevronRight,
  Play,
  X,
  Menu,
  Download,
  User as UserIcon,
  AlertCircle,
  Loader2,
  RefreshCw,
  ExternalLink,
} from 'lucide-react';
import {
  Server,
  UserInfo,
  Category,
  Stream,
  SeriesInfo,
  VodInfo,
  Episode,
  SavedMediaItem,
  SigmaAccountStatus,
} from '../types';
import { useAppConfig } from '../hooks/useAppConfig';
import MediaPoster from './MediaPoster';
import VideoModal, { PlayableItem } from './VideoModal';

type NavTab = 'live' | 'movie' | 'series' | 'favorites' | 'recent';

interface PlayerProps {
  server: Server;
  user: string;
  pass: string;
  userInfo?: UserInfo;
  onLogout: () => void;
}

const PAGE_SIZE = 60;

function formatExpDate(expDate?: string | null): string {
  if (!expDate) return 'Ilimitado';
  const num = Number(expDate);
  if (!Number.isFinite(num) || num <= 0) return 'Ilimitado';
  return new Date(num * 1000).toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function getStreamNumericId(stream: Stream): number {
  return Number(stream.stream_id ?? stream.series_id ?? 0);
}

function getStreamIcon(stream: Stream): string | undefined {
  return stream.stream_icon || stream.cover || undefined;
}

function isSafeExternalUrl(url?: string | null): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function formatSigmaDate(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

export default function Player({ server, user, pass, userInfo, onLogout }: PlayerProps) {
  const config = useAppConfig();
  const storagePrefix = `webtv_${server.id}_${user}`;

  const [activeTab, setActiveTab] = useState<NavTab>('live');
  const [categories, setCategories] = useState<Category[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [streams, setStreams] = useState<Stream[]>([]);
  const [search, setSearch] = useState('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const [loadingCategories, setLoadingCategories] = useState(false);
  const [loadingStreams, setLoadingStreams] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [playingItem, setPlayingItem] = useState<PlayableItem | null>(null);
  const [playingQueue, setPlayingQueue] = useState<{ items: PlayableItem[]; index: number } | null>(
    null
  );

  const [infoLoading, setInfoLoading] = useState(false);
  const [selectedSeriesInfo, setSelectedSeriesInfo] = useState<{
    seriesId: number;
    data: SeriesInfo;
  } | null>(null);
  const [selectedSeason, setSelectedSeason] = useState<string>('');
  const [selectedVodInfo, setSelectedVodInfo] = useState<{
    stream: Stream;
    data: VodInfo | null;
  } | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [showAccountInfo, setShowAccountInfo] = useState(false);
  const [sigmaAccount, setSigmaAccount] = useState<SigmaAccountStatus | null>(null);
  const [loadingSigmaAccount, setLoadingSigmaAccount] = useState(false);

  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [isInstallable, setIsInstallable] = useState(false);

  const [favorites, setFavorites] = useState<SavedMediaItem[]>(() => {
    try {
      const raw = localStorage.getItem(`${storagePrefix}_favorites`);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  const [recents, setRecents] = useState<SavedMediaItem[]>(() => {
    try {
      const raw = localStorage.getItem(`${storagePrefix}_recents`);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  const loadMoreRef = useRef<HTMLDivElement>(null);
  const gridScrollRef = useRef<HTMLDivElement>(null);

  // Sync favorites & recents to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(`${storagePrefix}_favorites`, JSON.stringify(favorites));
    } catch {
      // ignore quota errors
    }
  }, [favorites, storagePrefix]);

  useEffect(() => {
    try {
      localStorage.setItem(`${storagePrefix}_recents`, JSON.stringify(recents));
    } catch {
      // ignore quota errors
    }
  }, [recents, storagePrefix]);

  // Fetch Sigma renewal info when Account modal opens
  useEffect(() => {
    if (!showAccountInfo || !config.showRenewLinkInPlayer) {
      return;
    }

    let cancelled = false;
    setLoadingSigmaAccount(true);

    fetch('/api/player/account-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serverId: server.id,
        username: user,
        password: pass,
      }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: SigmaAccountStatus | null) => {
        if (!cancelled) {
          setSigmaAccount(data?.available ? data : null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSigmaAccount(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingSigmaAccount(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [showAccountInfo, config.showRenewLinkInPlayer, server.id, user, pass]);

  // PWA Install prompt
  useEffect(() => {
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e);
      setIsInstallable(true);
    };
    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    return () => window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
  }, []);

  const handleInstallApp = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstallable(false);
    }
    setDeferredPrompt(null);
  };

  // Xtream POST helper
  const xtreamRequest = useCallback(
    async (payload: Record<string, unknown>, signal?: AbortSignal) => {
      const res = await fetch(`/api/xtream/${server.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          username: user,
          password: pass,
          ...payload,
        }),
      });
      if (!res.ok) {
        throw new Error('Falha ao carregar dados do servidor.');
      }
      return res.json();
    },
    [server.id, user, pass]
  );

  // Fetch categories when media tab changes
  useEffect(() => {
    if (activeTab === 'favorites' || activeTab === 'recent') {
      setCategories([]);
      setSelectedCategory('');
      setLoadError(null);
      setVisibleCount(PAGE_SIZE);
      return;
    }

    const controller = new AbortController();
    setLoadingCategories(true);
    setLoadError(null);
    setSearch('');
    setCategoryFilter('');
    setStreams([]);

    const action =
      activeTab === 'live'
        ? 'get_live_categories'
        : activeTab === 'movie'
          ? 'get_vod_categories'
          : 'get_series_categories';

    xtreamRequest({ action }, controller.signal)
      .then((data) => {
        const list: Category[] = Array.isArray(data) ? data : [];
        setCategories(list);
        if (list.length > 0) {
          setSelectedCategory(list[0].category_id);
        } else {
          setSelectedCategory('all');
        }
      })
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        setLoadError('Não foi possível carregar as categorias deste servidor.');
        setCategories([]);
        setSelectedCategory('');
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingCategories(false);
        }
      });

    return () => controller.abort();
  }, [activeTab, xtreamRequest]);

  // Fetch streams when selectedCategory changes
  useEffect(() => {
    if (activeTab === 'favorites' || activeTab === 'recent' || !selectedCategory) {
      return;
    }

    const controller = new AbortController();
    setLoadingStreams(true);
    setLoadError(null);
    setVisibleCount(PAGE_SIZE);
    if (gridScrollRef.current) {
      gridScrollRef.current.scrollTop = 0;
    }

    const action =
      activeTab === 'live'
        ? 'get_live_streams'
        : activeTab === 'movie'
          ? 'get_vod_streams'
          : 'get_series';

    const payload: Record<string, unknown> = { action };
    if (selectedCategory !== 'all') {
      payload.category_id = selectedCategory;
    }

    xtreamRequest(payload, controller.signal)
      .then((data) => {
        let list: Stream[] = [];
        if (Array.isArray(data)) {
          list = data;
        } else if (data && typeof data === 'object') {
          list = Object.values(data);
        }
        setStreams(list);
      })
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        setLoadError('Erro ao carregar a lista de conteúdo. Tente novamente.');
        setStreams([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingStreams(false);
        }
      });

    return () => controller.abort();
  }, [activeTab, selectedCategory, xtreamRequest]);

  // Filtered categories & streams
  const filteredCategories = useMemo(() => {
    const q = categoryFilter.trim().toLowerCase();
    if (!q) return categories;
    return categories.filter((c) => c.category_name.toLowerCase().includes(q));
  }, [categories, categoryFilter]);

  const filteredStreams = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return streams;
    return streams.filter((s) => s?.name?.toLowerCase().includes(q));
  }, [streams, search]);

  const filteredSavedItems = useMemo(() => {
    const source = activeTab === 'favorites' ? favorites : recents;
    const q = search.trim().toLowerCase();
    if (!q) return source;
    return source.filter((item) => item.name.toLowerCase().includes(q));
  }, [activeTab, favorites, recents, search]);

  // Reset pagination when search changes
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [search, activeTab, selectedCategory]);

  // Infinite scroll observer
  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (!sentinel) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisibleCount((prev) => prev + PAGE_SIZE);
        }
      },
      { rootMargin: '250px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [filteredStreams.length, filteredSavedItems.length, activeTab]);

  // Favorites helpers
  const favoriteKeySet = useMemo(() => new Set(favorites.map((f) => f.key)), [favorites]);

  const toggleFavorite = useCallback((item: Omit<SavedMediaItem, 'savedAt'>) => {
    setFavorites((prev) => {
      const exists = prev.some((f) => f.key === item.key);
      if (exists) {
        return prev.filter((f) => f.key !== item.key);
      }
      return [{ ...item, savedAt: Date.now() }, ...prev].slice(0, 100);
    });
  }, []);

  const recordRecent = useCallback((item: Omit<SavedMediaItem, 'savedAt'>) => {
    setRecents((prev) => {
      const filtered = prev.filter((r) => r.key !== item.key);
      return [{ ...item, savedAt: Date.now() }, ...filtered].slice(0, 30);
    });
  }, []);

  // Playback launchers
  const startPlayback = useCallback(
    (item: PlayableItem, queue?: { items: PlayableItem[]; index: number }, icon?: string) => {
      setPlayingItem(item);
      setPlayingQueue(queue || null);
      if (item.mediaType !== 'series') {
        const numericId = Number(item.id);
        if (Number.isFinite(numericId) && numericId > 0) {
          recordRecent({
            key: `${item.mediaType}_${numericId}`,
            mediaType: item.mediaType,
            id: numericId,
            name: item.name,
            icon,
            container_extension: item.containerExtension,
          });
        }
      }
    },
    [recordRecent]
  );

  const openSeriesDetails = useCallback(
    async (seriesId: number, fallbackName?: string, fallbackCover?: string) => {
      setInfoLoading(true);
      try {
        const data = await xtreamRequest({
          action: 'get_series_info',
          series_id: seriesId,
        });

        const episodesMap = data?.episodes && typeof data.episodes === 'object' ? data.episodes : {};
        const seasonsKeys = Object.keys(episodesMap).sort((a, b) => Number(a) - Number(b));

        setSelectedSeriesInfo({
          seriesId,
          data: {
            seasons: episodesMap,
            info: {
              name: data?.info?.name || fallbackName || 'Série',
              plot: data?.info?.plot,
              cast: data?.info?.cast,
              director: data?.info?.director,
              genre: data?.info?.genre,
              releaseDate: data?.info?.releaseDate,
              rating: data?.info?.rating,
              cover: data?.info?.cover || fallbackCover,
            },
          },
        });
        setSelectedSeason(seasonsKeys[0] || '');
      } catch (err) {
        console.error('Erro ao carregar série:', err);
      } finally {
        setInfoLoading(false);
      }
    },
    [xtreamRequest]
  );

  const openVodDetails = useCallback(
    async (stream: Stream) => {
      const streamId = getStreamNumericId(stream);
      setInfoLoading(true);
      try {
        const data: VodInfo = await xtreamRequest({
          action: 'get_vod_info',
          vod_id: streamId,
        });
        setSelectedVodInfo({ stream, data: data?.info ? data : null });
      } catch {
        setSelectedVodInfo({ stream, data: null });
      } finally {
        setInfoLoading(false);
      }
    },
    [xtreamRequest]
  );

  const handleStreamClick = (stream: Stream, indexInList: number) => {
    const id = getStreamNumericId(stream);
    if (!id) return;

    if (activeTab === 'series') {
      openSeriesDetails(id, stream.name, getStreamIcon(stream));
      return;
    }

    if (activeTab === 'movie') {
      openVodDetails(stream);
      return;
    }

    // Live TV: pass channel queue for easy Prev/Next zapping
    const queueItems: PlayableItem[] = filteredStreams.map((s) => ({
      id: getStreamNumericId(s),
      name: s.name,
      mediaType: 'live',
      subtitle: currentCategoryName,
    }));

    startPlayback(
      queueItems[indexInList],
      { items: queueItems, index: indexInList },
      getStreamIcon(stream)
    );
  };

  const handleSavedItemClick = (saved: SavedMediaItem) => {
    if (saved.mediaType === 'series') {
      openSeriesDetails(saved.id, saved.name, saved.icon);
      return;
    }
    if (saved.mediaType === 'movie') {
      openVodDetails({
        stream_id: saved.id,
        name: saved.name,
        stream_icon: saved.icon,
        container_extension: saved.container_extension,
      });
      return;
    }
    startPlayback(
      {
        id: saved.id,
        name: saved.name,
        mediaType: 'live',
      },
      undefined,
      saved.icon
    );
  };

  const handlePlayEpisode = (episodes: Episode[], epIndex: number, seriesTitle: string, cover?: string) => {
    const queueItems: PlayableItem[] = episodes.map((ep) => ({
      id: ep.id,
      name: `Ep. ${ep.episode_num} — ${ep.title || `Episódio ${ep.episode_num}`}`,
      mediaType: 'series',
      containerExtension: ep.container_extension || 'mp4',
      subtitle: `${seriesTitle} · Temporada ${selectedSeason}`,
    }));

    if (selectedSeriesInfo) {
      recordRecent({
        key: `series_${selectedSeriesInfo.seriesId}`,
        mediaType: 'series',
        id: selectedSeriesInfo.seriesId,
        name: seriesTitle,
        icon: cover,
      });
    }

    startPlayback(queueItems[epIndex], { items: queueItems, index: epIndex }, cover);
  };

  const handleQueueStep = (delta: -1 | 1) => {
    if (!playingQueue) return;
    const nextIdx = playingQueue.index + delta;
    if (nextIdx < 0 || nextIdx >= playingQueue.items.length) return;
    setPlayingQueue({ items: playingQueue.items, index: nextIdx });
    setPlayingItem(playingQueue.items[nextIdx]);
  };

  const currentCategoryName =
    selectedCategory === 'all'
      ? 'Todas as categorias'
      : categories.find((c) => c.category_id === selectedCategory)?.category_name || '';

  const isSavedView = activeTab === 'favorites' || activeTab === 'recent';
  const totalCount = isSavedView ? filteredSavedItems.length : filteredStreams.length;
  const userInitial = (user?.trim()?.[0] || 'U').toUpperCase();

  const navItems: { id: NavTab; icon: React.ComponentType<{ className?: string }>; label: string; shortLabel: string; count?: number }[] = [
    { id: 'live', icon: Tv, label: 'Canais ao Vivo', shortLabel: 'Canais' },
    { id: 'movie', icon: Film, label: 'Filmes', shortLabel: 'Filmes' },
    { id: 'series', icon: Clapperboard, label: 'Séries', shortLabel: 'Séries' },
    { id: 'favorites', icon: Heart, label: 'Favoritos', shortLabel: 'Favoritos', count: favorites.length },
    { id: 'recent', icon: Clock, label: 'Recentes', shortLabel: 'Recentes', count: recents.length },
  ];

  return (
    <div
      id="player-container"
      className="flex flex-col h-screen h-[100dvh] overflow-hidden bg-brand-bg text-zinc-100"
    >
      {/* Mobile Header (compact 52px) */}
      <header className="md:hidden h-13 border-b border-white/[0.08] bg-brand-surface flex items-center justify-between px-3 shrink-0 safe-area-top">
        <button
          type="button"
          onClick={() => setSidebarOpen(true)}
          aria-label="Abrir menu"
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-white/[0.05] text-zinc-200 cursor-pointer"
        >
          <Menu className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-2 min-w-0">
          {config.logoUrl && (
            <img src={config.logoUrl} alt="" className="h-5 w-auto object-contain shrink-0" />
          )}
          <span className="font-bold text-base tracking-tight text-white truncate">
            {config.appName}
          </span>
        </div>

        <button
          type="button"
          onClick={() => setShowAccountInfo(true)}
          aria-label="Informações da conta"
          className="min-h-[44px] min-w-[44px] flex items-center justify-center cursor-pointer"
        >
          <span className="w-8 h-8 rounded-full bg-brand-accent text-white text-xs font-bold flex items-center justify-center">
            {userInitial}
          </span>
        </button>
      </header>

      {/* Main Workspace */}
      <div className="flex-1 flex overflow-hidden">
        {/* Desktop Primary Navigation Sidebar (240px) */}
        <aside
          id="sidebar-desktop"
          className="hidden md:flex w-60 bg-brand-surface border-r border-white/[0.08] flex-col shrink-0"
        >
          <div className="h-16 px-5 border-b border-white/[0.08] flex items-center gap-2.5">
            {config.logoUrl ? (
              <img src={config.logoUrl} alt="" className="h-7 w-auto object-contain shrink-0" />
            ) : (
              <div className="w-8 h-8 rounded-lg bg-brand-accent flex items-center justify-center shrink-0">
                <Play className="w-4 h-4 text-white fill-current" />
              </div>
            )}
            <span id="app-logo" className="font-bold text-base tracking-tight text-white truncate">
              {config.appName}
            </span>
          </div>

          <nav id="sidebar-nav" className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
            {navItems.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  id={`tab-${tab.id}`}
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-brand-accent text-white'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05]'
                  }`}
                >
                  <span className="flex items-center gap-3 whitespace-nowrap">
                    <tab.icon className="w-4 h-4 shrink-0" />
                    <span>{tab.label}</span>
                  </span>
                  {typeof tab.count === 'number' && tab.count > 0 && (
                    <span
                      className={`text-xs font-mono tabular-nums ${
                        active ? 'text-white/90' : 'text-zinc-500'
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="p-3 border-t border-white/[0.08] space-y-1">
            {isInstallable && (
              <button
                type="button"
                onClick={handleInstallApp}
                className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium text-emerald-400 hover:bg-emerald-500/10 transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span>Instalar App</span>
              </button>
            )}
            <button
              id="logout-button"
              type="button"
              onClick={() => setShowLogoutConfirm(true)}
              className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium text-zinc-400 hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4 shrink-0" />
              <span>Sair da conta</span>
            </button>
          </div>
        </aside>

        {/* Main Content Viewport */}
        <main id="main-content" className="flex-1 flex flex-col overflow-hidden min-w-0">
          {/* Desktop Top Bar */}
          <header
            id="top-bar"
            className="hidden md:flex h-16 border-b border-white/[0.08] bg-brand-bg items-center justify-between gap-6 px-6 shrink-0"
          >
            <div className="flex items-center gap-4 flex-1 max-w-xl">
              <div className="relative w-full">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500 pointer-events-none" />
                <input
                  id="search-input"
                  type="text"
                  placeholder={
                    isSavedView
                      ? 'Filtrar na sua lista...'
                      : `Pesquisar em ${currentCategoryName || 'conteúdo'}...`
                  }
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full bg-brand-surface border border-white/[0.08] rounded-xl pl-10 pr-9 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-brand-accent/70 transition-colors"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    aria-label="Limpar busca"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200 p-1 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowAccountInfo(true)}
              className="flex items-center gap-3 py-1.5 px-2.5 rounded-xl hover:bg-white/[0.04] transition-colors shrink-0 cursor-pointer"
            >
              <div className="text-right">
                <p id="user-display-name" className="text-sm font-semibold text-zinc-100 leading-tight">
                  {user}
                </p>
                <p id="server-display-name" className="text-xs text-zinc-500 leading-tight">
                  {server.name}
                </p>
              </div>
              <div
                id="user-avatar"
                className="w-9 h-9 rounded-full bg-brand-accent text-white flex items-center justify-center text-sm font-bold"
              >
                {userInitial}
              </div>
            </button>
          </header>

          {/* Mobile Controls Bar (scrolls away cleanly or compact) */}
          <div className="md:hidden px-3 py-2.5 border-b border-white/[0.08] bg-brand-bg space-y-2 shrink-0">
            {!isSavedView && (
              <button
                type="button"
                onClick={() => setCategoriesOpen(true)}
                className="w-full min-h-[44px] flex items-center justify-between px-3.5 py-2 rounded-xl bg-brand-surface border border-white/[0.08] text-sm cursor-pointer"
              >
                <span className="font-medium text-zinc-100 truncate">
                  {currentCategoryName || 'Selecionar categoria'}
                </span>
                <span className="flex items-center gap-1 text-xs text-zinc-400 shrink-0 ml-2">
                  <span className="font-mono tabular-nums">{categories.length}</span>
                  <ChevronRight className="w-4 h-4" />
                </span>
              </button>
            )}

            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500 pointer-events-none" />
              <input
                type="text"
                placeholder="Pesquisar..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full bg-brand-surface border border-white/[0.08] rounded-xl pl-9 pr-9 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-brand-accent/70"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Limpar busca"
                  className="absolute right-2 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center text-zinc-400 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {/* Content Split: Categories Rail + Media Grid */}
          <div id="content-area" className="flex-1 flex overflow-hidden">
            {/* Desktop Categories Rail */}
            {!isSavedView && (
              <div
                id="categories-sidebar"
                className="hidden md:flex w-64 border-r border-white/[0.08] bg-brand-bg flex-col shrink-0"
              >
                <div className="p-3.5 border-b border-white/[0.06] space-y-2.5">
                  <div className="flex items-center justify-between px-1">
                    <h3 className="text-xs font-semibold text-zinc-400">Categorias</h3>
                    <span className="text-xs font-mono tabular-nums text-zinc-500">
                      {categories.length}
                    </span>
                  </div>
                  {categories.length > 10 && (
                    <input
                      type="text"
                      value={categoryFilter}
                      onChange={(e) => setCategoryFilter(e.target.value)}
                      placeholder="Filtrar categorias..."
                      className="w-full bg-brand-surface border border-white/[0.08] rounded-lg px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-brand-accent/60"
                    />
                  )}
                </div>

                <div className="flex-1 overflow-y-auto p-2.5 space-y-0.5">
                  {loadingCategories ? (
                    <div className="space-y-1.5 p-1">
                      {Array.from({ length: 10 }).map((_, idx) => (
                        <div
                          key={idx}
                          className="h-9 rounded-lg bg-white/[0.04] animate-pulse"
                        />
                      ))}
                    </div>
                  ) : (
                    <>
                      {categories.length > 0 && !categoryFilter && (
                        <button
                          type="button"
                          onClick={() => setSelectedCategory('all')}
                          className={`w-full text-left px-3 py-2 rounded-lg text-sm transition-colors truncate cursor-pointer ${
                            selectedCategory === 'all'
                              ? 'bg-white/[0.09] text-white font-medium'
                              : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04]'
                          }`}
                        >
                          Todas as categorias
                        </button>
                      )}
                      {filteredCategories.map((cat) => (
                        <button
                          id={`category-${cat.category_id}`}
                          key={cat.category_id}
                          type="button"
                          onClick={() => setSelectedCategory(cat.category_id)}
                          className={`w-full text-left px-3 py-2 rounded-lg text-sm transition-colors truncate cursor-pointer ${
                            selectedCategory === cat.category_id
                              ? 'bg-white/[0.09] text-white font-medium'
                              : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.04]'
                          }`}
                        >
                          {cat.category_name}
                        </button>
                      ))}
                    </>
                  )}
                </div>
              </div>
            )}

            {/* Main Media Grid */}
            <div
              ref={gridScrollRef}
              id="streams-grid-container"
              className="flex-1 overflow-y-auto p-4 md:p-6"
            >
              {/* Section Sub-Header */}
              <div className="flex items-center justify-between gap-4 mb-5">
                <div className="min-w-0">
                  <h2 className="text-lg md:text-xl font-semibold text-white truncate">
                    {activeTab === 'favorites'
                      ? 'Seus Favoritos'
                      : activeTab === 'recent'
                        ? 'Assistidos Recentemente'
                        : currentCategoryName ||
                          (activeTab === 'live'
                            ? 'Canais ao Vivo'
                            : activeTab === 'movie'
                              ? 'Filmes'
                              : 'Séries')}
                  </h2>
                  <p className="text-xs text-zinc-500 mt-0.5 font-mono tabular-nums">
                    {loadingStreams || loadingCategories
                      ? 'Carregando...'
                      : `${totalCount} ${totalCount === 1 ? 'título' : 'títulos'}`}
                  </p>
                </div>

                {activeTab === 'recent' && recents.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setRecents([])}
                    className="text-xs font-medium text-zinc-400 hover:text-red-400 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Limpar histórico
                  </button>
                )}
              </div>

              {/* Error State */}
              {loadError && !loadingStreams && !loadingCategories ? (
                <div className="surface-panel p-8 max-w-md mx-auto my-12 text-center">
                  <AlertCircle className="w-8 h-8 text-red-400 mx-auto mb-3" />
                  <p className="text-sm font-medium text-zinc-200 mb-2">{loadError}</p>
                  <button
                    type="button"
                    onClick={() => {
                      const prev = selectedCategory;
                      setSelectedCategory('');
                      setTimeout(() => setSelectedCategory(prev || 'all'), 10);
                    }}
                    className="btn-secondary mt-3 inline-flex items-center gap-2 text-xs"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Tentar novamente</span>
                  </button>
                </div>
              ) : loadingStreams || loadingCategories ? (
                <div
                  className={
                    activeTab === 'live'
                      ? 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 md:gap-4'
                      : 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-3 md:gap-5'
                  }
                >
                  {Array.from({ length: 18 }).map((_, idx) => (
                    <div key={idx} className="space-y-2">
                      <div
                        className={`${
                          activeTab === 'live' ? 'aspect-[16/10]' : 'aspect-[2/3]'
                        } rounded-xl bg-brand-surface border border-white/[0.06] animate-pulse`}
                      />
                      <div className="h-3.5 w-3/4 rounded bg-white/[0.05] animate-pulse" />
                    </div>
                  ))}
                </div>
              ) : isSavedView ? (
                filteredSavedItems.length === 0 ? (
                  <div className="surface-panel p-10 max-w-md mx-auto my-12 text-center">
                    {activeTab === 'favorites' ? (
                      <Heart className="w-8 h-8 text-zinc-600 mx-auto mb-3" />
                    ) : (
                      <Clock className="w-8 h-8 text-zinc-600 mx-auto mb-3" />
                    )}
                    <p className="text-sm font-medium text-zinc-200">
                      {activeTab === 'favorites'
                        ? 'Nenhum favorito salvo ainda'
                        : 'Nenhum título assistido recentemente'}
                    </p>
                    <p className="text-xs text-zinc-500 mt-1.5">
                      {activeTab === 'favorites'
                        ? 'Clique no ícone de coração em qualquer canal, filme ou série para salvar aqui.'
                        : 'Os canais, filmes e séries que você assistir aparecerão aqui automaticamente.'}
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-3 md:gap-5">
                    {filteredSavedItems.slice(0, visibleCount).map((saved) => {
                      const isFav = favoriteKeySet.has(saved.key);
                      const typeLabel =
                        saved.mediaType === 'live'
                          ? 'Ao vivo'
                          : saved.mediaType === 'movie'
                            ? 'Filme'
                            : 'Série';
                      return (
                        <div key={saved.key} className="group">
                          <div
                            onClick={() => handleSavedItemClick(saved)}
                            className={`${
                              saved.mediaType === 'live' ? 'aspect-[16/10]' : 'aspect-[2/3]'
                            } rounded-xl overflow-hidden relative bg-brand-surface border border-white/[0.08] group-hover:border-brand-accent/60 transition-colors cursor-pointer`}
                          >
                            <MediaPoster
                              src={saved.icon}
                              title={saved.name}
                              variant={saved.mediaType}
                            />
                            <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                              <div className="w-11 h-11 rounded-full bg-brand-accent flex items-center justify-center shadow-lg">
                                <Play className="w-5 h-5 text-white fill-current ml-0.5" />
                              </div>
                            </div>
                            <button
                              type="button"
                              aria-label={isFav ? 'Remover dos favoritos' : 'Salvar nos favoritos'}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleFavorite(saved);
                              }}
                              className={`absolute top-2 right-2 w-8 h-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                                isFav
                                  ? 'bg-brand-accent text-white'
                                  : 'bg-black/60 text-zinc-300 opacity-0 group-hover:opacity-100 hover:bg-black/80'
                              }`}
                            >
                              <Heart className={`w-4 h-4 ${isFav ? 'fill-current' : ''}`} />
                            </button>
                          </div>
                          <h4 className="mt-2 text-xs md:text-sm font-medium text-zinc-200 line-clamp-2 group-hover:text-white">
                            {saved.name}
                          </h4>
                          <p className="text-[11px] text-zinc-500 mt-0.5">{typeLabel}</p>
                        </div>
                      );
                    })}
                  </div>
                )
              ) : filteredStreams.length === 0 ? (
                <div className="surface-panel p-10 max-w-md mx-auto my-12 text-center">
                  <Search className="w-8 h-8 text-zinc-600 mx-auto mb-3" />
                  <p className="text-sm font-medium text-zinc-200">Nenhum resultado encontrado</p>
                  <p className="text-xs text-zinc-500 mt-1.5">
                    {search
                      ? `Nenhum item corresponde a "${search}".`
                      : 'Esta categoria não possui conteúdo disponível.'}
                  </p>
                </div>
              ) : (
                <>
                  <div
                    id="streams-grid"
                    className={
                      activeTab === 'live'
                        ? 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 md:gap-4'
                        : 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-3 md:gap-5'
                    }
                  >
                    {filteredStreams.slice(0, visibleCount).map((stream, index) => {
                      const id = getStreamNumericId(stream);
                      const mediaKey = `${activeTab}_${id}`;
                      const isFav = favoriteKeySet.has(mediaKey);
                      const icon = getStreamIcon(stream);

                      return (
                        <div
                          id={`stream-card-${id}`}
                          key={`${id}-${index}`}
                          className="group"
                        >
                          <div
                            onClick={() => handleStreamClick(stream, index)}
                            className={`${
                              activeTab === 'live' ? 'aspect-[16/10]' : 'aspect-[2/3]'
                            } rounded-xl overflow-hidden relative bg-brand-surface border border-white/[0.08] group-hover:border-brand-accent/60 transition-transform duration-150 group-hover:-translate-y-0.5 cursor-pointer`}
                          >
                            <MediaPoster
                              src={icon}
                              title={stream.name}
                              variant={activeTab}
                            />

                            <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                              <div className="w-11 h-11 rounded-full bg-brand-accent flex items-center justify-center shadow-lg">
                                <Play className="w-5 h-5 text-white fill-current ml-0.5" />
                              </div>
                            </div>

                            <button
                              type="button"
                              aria-label={isFav ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleFavorite({
                                  key: mediaKey,
                                  mediaType: activeTab,
                                  id,
                                  name: stream.name,
                                  icon,
                                  container_extension: stream.container_extension,
                                });
                              }}
                              className={`absolute top-2 right-2 w-8 h-8 rounded-lg flex items-center justify-center transition-opacity cursor-pointer ${
                                isFav
                                  ? 'bg-brand-accent text-white opacity-100'
                                  : 'bg-black/65 text-zinc-200 opacity-0 group-hover:opacity-100 hover:bg-black/85'
                              }`}
                            >
                              <Heart className={`w-4 h-4 ${isFav ? 'fill-current' : ''}`} />
                            </button>
                          </div>

                          <h4
                            onClick={() => handleStreamClick(stream, index)}
                            className="mt-2 text-xs md:text-sm font-medium text-zinc-200 line-clamp-2 group-hover:text-white cursor-pointer"
                          >
                            {stream.name}
                          </h4>
                          {stream.rating && Number(stream.rating) > 0 && (
                            <p className="text-[11px] text-zinc-500 mt-0.5 font-mono tabular-nums">
                              Nota {Number(stream.rating).toFixed(1)}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Pagination sentinel & manual button */}
                  {visibleCount < filteredStreams.length && (
                    <div ref={loadMoreRef} className="py-8 flex justify-center">
                      <button
                        type="button"
                        onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
                        className="btn-secondary text-xs"
                      >
                        Carregar mais ({filteredStreams.length - visibleCount} restantes)
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </main>
      </div>

      {/* Mobile Bottom Navigation (compact 58px + safe area) */}
      <nav className="md:hidden h-15 border-t border-white/[0.08] bg-brand-surface grid grid-cols-5 items-center shrink-0 pb-safe">
        {navItems.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                active ? 'text-brand-accent' : 'text-zinc-500'
              }`}
            >
              <tab.icon className="w-5 h-5" />
              <span className="text-[10px] font-medium whitespace-nowrap">{tab.shortLabel}</span>
            </button>
          );
        })}
      </nav>

      {/* Mobile Sidebar Drawer */}
      {sidebarOpen && (
        <div
          className="md:hidden fixed inset-0 z-50 bg-black/75 backdrop-blur-xs"
          onClick={() => setSidebarOpen(false)}
        >
          <aside
            className="w-72 h-full bg-brand-surface border-r border-white/[0.08] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="h-14 px-4 border-b border-white/[0.08] flex items-center justify-between">
              <div className="flex items-center gap-2.5 min-w-0">
                {config.logoUrl ? (
                  <img src={config.logoUrl} alt="" className="h-6 w-auto object-contain" />
                ) : (
                  <div className="w-7 h-7 rounded-lg bg-brand-accent flex items-center justify-center">
                    <Play className="w-3.5 h-3.5 text-white fill-current" />
                  </div>
                )}
                <span className="font-bold text-base truncate">{config.appName}</span>
              </div>
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-white/[0.05] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 border-b border-white/[0.08]">
              <p className="text-sm font-semibold text-white">{user}</p>
              <p className="text-xs text-zinc-400 mt-0.5">
                {server.name}
                {userInfo?.exp_date ? ` · Vence ${formatExpDate(userInfo.exp_date)}` : ''}
              </p>
            </div>

            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {navItems.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(tab.id);
                    setSidebarOpen(false);
                  }}
                  className={`w-full min-h-[44px] flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-medium cursor-pointer ${
                    activeTab === tab.id
                      ? 'bg-brand-accent text-white'
                      : 'text-zinc-300 hover:bg-white/[0.05]'
                  }`}
                >
                  <span className="flex items-center gap-3">
                    <tab.icon className="w-4 h-4" />
                    <span>{tab.label}</span>
                  </span>
                  {typeof tab.count === 'number' && tab.count > 0 && (
                    <span className="text-xs font-mono tabular-nums opacity-80">{tab.count}</span>
                  )}
                </button>
              ))}
            </nav>

            <div className="p-3 border-t border-white/[0.08] space-y-1">
              {isInstallable && (
                <button
                  type="button"
                  onClick={handleInstallApp}
                  className="w-full min-h-[44px] flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium text-emerald-400 hover:bg-emerald-500/10 cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Instalar App</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setSidebarOpen(false);
                  setShowLogoutConfirm(true);
                }}
                className="w-full min-h-[44px] flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium text-red-400 hover:bg-red-500/10 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>Sair</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Mobile Categories Bottom Sheet */}
      {categoriesOpen && (
        <div
          className="md:hidden fixed inset-0 z-50 bg-black/75 backdrop-blur-xs"
          onClick={() => setCategoriesOpen(false)}
        >
          <div
            className="absolute bottom-0 left-0 right-0 max-h-[82vh] bg-brand-surface border-t border-white/[0.1] rounded-t-3xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 bg-white/20 rounded-full mx-auto mt-3" />
            <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between">
              <h3 className="font-semibold text-base">Categorias</h3>
              <button
                type="button"
                onClick={() => setCategoriesOpen(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-zinc-400 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {categories.length > 10 && (
              <div className="px-4 pt-3">
                <input
                  type="text"
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  placeholder="Filtrar categorias..."
                  className="input-field py-2 text-sm"
                />
              </div>
            )}
            <div className="flex-1 overflow-y-auto p-3 space-y-1 pb-safe">
              {!categoryFilter && categories.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCategory('all');
                    setCategoriesOpen(false);
                  }}
                  className={`w-full min-h-[44px] text-left px-4 py-2.5 rounded-xl text-sm cursor-pointer ${
                    selectedCategory === 'all'
                      ? 'bg-brand-accent text-white font-medium'
                      : 'text-zinc-300 hover:bg-white/[0.05]'
                  }`}
                >
                  Todas as categorias
                </button>
              )}
              {filteredCategories.map((cat) => (
                <button
                  key={cat.category_id}
                  type="button"
                  onClick={() => {
                    setSelectedCategory(cat.category_id);
                    setCategoriesOpen(false);
                  }}
                  className={`w-full min-h-[44px] text-left px-4 py-2.5 rounded-xl text-sm cursor-pointer ${
                    selectedCategory === cat.category_id
                      ? 'bg-brand-accent text-white font-medium'
                      : 'text-zinc-300 hover:bg-white/[0.05]'
                  }`}
                >
                  {cat.category_name}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Info Loading Overlay */}
      {infoLoading && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 backdrop-blur-xs">
          <Loader2 className="w-9 h-9 text-brand-accent animate-spin" />
        </div>
      )}

      {/* VOD (Movie) Details Modal */}
      {selectedVodInfo && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-xs p-4"
          onClick={() => setSelectedVodInfo(null)}
        >
          <div
            className="w-full max-w-3xl surface-panel max-h-[90vh] overflow-y-auto relative"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setSelectedVodInfo(null)}
              aria-label="Fechar detalhes"
              className="absolute top-4 right-4 z-10 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl bg-black/50 hover:bg-white/10 text-zinc-200 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="grid grid-cols-1 md:grid-cols-[220px_1fr] gap-6 p-6 md:p-8">
              <div className="aspect-[2/3] w-44 md:w-full mx-auto rounded-xl overflow-hidden border border-white/[0.08]">
                <MediaPoster
                  src={
                    selectedVodInfo.data?.info?.cover_big ||
                    selectedVodInfo.data?.info?.movie_image ||
                    getStreamIcon(selectedVodInfo.stream)
                  }
                  title={selectedVodInfo.stream.name}
                  variant="movie"
                />
              </div>

              <div className="flex flex-col justify-between min-w-0">
                <div>
                  <h2 className="text-xl md:text-2xl font-bold text-white pr-10">
                    {selectedVodInfo.data?.info?.name || selectedVodInfo.stream.name}
                  </h2>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400 mt-2">
                    {selectedVodInfo.data?.info?.releasedate && (
                      <span className="font-mono tabular-nums">
                        {selectedVodInfo.data.info.releasedate}
                      </span>
                    )}
                    {selectedVodInfo.data?.info?.duration && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {selectedVodInfo.data.info.duration}
                        </span>
                      </>
                    )}
                    {selectedVodInfo.data?.info?.rating &&
                      Number(selectedVodInfo.data.info.rating) > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-brand-accent font-mono tabular-nums font-medium">
                            Nota {Number(selectedVodInfo.data.info.rating).toFixed(1)}
                          </span>
                        </>
                      )}
                    {selectedVodInfo.data?.info?.genre && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{selectedVodInfo.data.info.genre}</span>
                      </>
                    )}
                  </div>

                  {selectedVodInfo.data?.info?.plot && (
                    <p className="text-sm text-zinc-300 leading-relaxed mt-4">
                      {selectedVodInfo.data.info.plot}
                    </p>
                  )}

                  {(selectedVodInfo.data?.info?.director || selectedVodInfo.data?.info?.cast) && (
                    <div className="mt-4 pt-4 border-t border-white/[0.08] space-y-1.5 text-xs text-zinc-400">
                      {selectedVodInfo.data.info.director && (
                        <p>
                          <span className="text-zinc-500">Direção: </span>
                          {selectedVodInfo.data.info.director}
                        </p>
                      )}
                      {selectedVodInfo.data.info.cast && (
                        <p>
                          <span className="text-zinc-500">Elenco: </span>
                          {selectedVodInfo.data.info.cast}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3 mt-6">
                  <button
                    type="button"
                    onClick={() => {
                      const s = selectedVodInfo.stream;
                      const ext =
                        selectedVodInfo.data?.movie_data?.container_extension ||
                        s.container_extension ||
                        'mp4';
                      const id = getStreamNumericId(s);
                      setSelectedVodInfo(null);
                      startPlayback(
                        {
                          id,
                          name: s.name,
                          mediaType: 'movie',
                          containerExtension: ext,
                        },
                        undefined,
                        getStreamIcon(s)
                      );
                    }}
                    className="btn-primary flex items-center gap-2 text-sm"
                  >
                    <Play className="w-4 h-4 fill-current" />
                    <span>Assistir filme</span>
                  </button>

                  {(() => {
                    const id = getStreamNumericId(selectedVodInfo.stream);
                    const key = `movie_${id}`;
                    const isFav = favoriteKeySet.has(key);
                    return (
                      <button
                        type="button"
                        onClick={() =>
                          toggleFavorite({
                            key,
                            mediaType: 'movie',
                            id,
                            name: selectedVodInfo.stream.name,
                            icon: getStreamIcon(selectedVodInfo.stream),
                            container_extension: selectedVodInfo.stream.container_extension,
                          })
                        }
                        className="btn-secondary flex items-center gap-2 text-sm"
                      >
                        <Heart
                          className={`w-4 h-4 ${isFav ? 'fill-brand-accent text-brand-accent' : ''}`}
                        />
                        <span>{isFav ? 'Nos favoritos' : 'Favoritar'}</span>
                      </button>
                    );
                  })()}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Series Info Modal */}
      {selectedSeriesInfo && (
        <div
          id="series-info-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-xs p-3 md:p-6"
          onClick={() => setSelectedSeriesInfo(null)}
        >
          <div
            className="w-full max-w-5xl surface-panel max-h-[90vh] overflow-hidden flex flex-col relative"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setSelectedSeriesInfo(null)}
              aria-label="Fechar série"
              className="absolute top-4 right-4 z-10 min-h-[40px] min-w-[40px] flex items-center justify-center bg-black/50 hover:bg-white/10 rounded-xl text-zinc-200 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex flex-col md:flex-row h-full overflow-hidden">
              {/* Series Metadata Column */}
              <div className="w-full md:w-80 p-5 md:p-6 border-b md:border-b-0 md:border-r border-white/[0.08] overflow-y-auto shrink-0">
                <div className="w-36 md:w-full aspect-[2/3] mx-auto rounded-xl overflow-hidden border border-white/[0.08] mb-4">
                  <MediaPoster
                    src={selectedSeriesInfo.data.info.cover}
                    title={selectedSeriesInfo.data.info.name}
                    variant="series"
                  />
                </div>
                <h2 className="text-lg md:text-xl font-bold text-white">
                  {selectedSeriesInfo.data.info.name}
                </h2>
                <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400 mt-1.5">
                  {selectedSeriesInfo.data.info.rating &&
                    Number(selectedSeriesInfo.data.info.rating) > 0 && (
                      <span className="text-brand-accent font-mono tabular-nums font-medium">
                        Nota {Number(selectedSeriesInfo.data.info.rating).toFixed(1)}
                      </span>
                    )}
                  {selectedSeriesInfo.data.info.genre && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{selectedSeriesInfo.data.info.genre}</span>
                    </>
                  )}
                </div>
                {selectedSeriesInfo.data.info.plot && (
                  <p className="text-xs md:text-sm text-zinc-300 leading-relaxed mt-3">
                    {selectedSeriesInfo.data.info.plot}
                  </p>
                )}
                {(selectedSeriesInfo.data.info.cast || selectedSeriesInfo.data.info.director) && (
                  <div className="mt-4 pt-3 border-t border-white/[0.08] space-y-1.5 text-xs text-zinc-400">
                    {selectedSeriesInfo.data.info.director && (
                      <p>
                        <span className="text-zinc-500">Direção: </span>
                        {selectedSeriesInfo.data.info.director}
                      </p>
                    )}
                    {selectedSeriesInfo.data.info.cast && (
                      <p>
                        <span className="text-zinc-500">Elenco: </span>
                        {selectedSeriesInfo.data.info.cast}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Seasons & Episodes Column */}
              <div className="flex-1 flex flex-col overflow-hidden min-h-0">
                <div className="p-4 md:p-6 border-b border-white/[0.08] shrink-0">
                  <h3 className="text-sm font-semibold text-zinc-300 mb-3">Temporadas</h3>
                  <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-hide">
                    {Object.keys(selectedSeriesInfo.data.seasons)
                      .sort((a, b) => Number(a) - Number(b))
                      .map((seasonNum) => (
                        <button
                          key={seasonNum}
                          type="button"
                          onClick={() => setSelectedSeason(seasonNum)}
                          className={`px-3.5 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            selectedSeason === seasonNum
                              ? 'bg-brand-accent text-white'
                              : 'bg-brand-elevated text-zinc-300 hover:bg-white/[0.1]'
                          }`}
                        >
                          Temporada {seasonNum}
                        </button>
                      ))}
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto p-4 md:p-6 space-y-2">
                  {(selectedSeriesInfo.data.seasons[selectedSeason] || []).length === 0 ? (
                    <p className="text-sm text-zinc-500 py-8 text-center">
                      Nenhum episódio disponível para esta temporada.
                    </p>
                  ) : (
                    (selectedSeriesInfo.data.seasons[selectedSeason] || []).map(
                      (episode, epIndex, allEpisodes) => (
                        <button
                          key={episode.id}
                          type="button"
                          onClick={() =>
                            handlePlayEpisode(
                              allEpisodes,
                              epIndex,
                              selectedSeriesInfo.data.info.name,
                              selectedSeriesInfo.data.info.cover
                            )
                          }
                          className="w-full text-left flex items-center gap-3.5 p-3.5 rounded-xl bg-brand-elevated/70 hover:bg-brand-elevated border border-white/[0.06] hover:border-brand-accent/40 group transition-colors cursor-pointer"
                        >
                          <div className="w-10 h-10 rounded-lg bg-brand-accent/15 group-hover:bg-brand-accent text-brand-accent group-hover:text-white flex items-center justify-center transition-colors shrink-0">
                            <Play className="w-4 h-4 fill-current ml-0.5" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2">
                              <p className="font-medium text-sm text-zinc-100 truncate">
                                Ep. {episode.episode_num} — {episode.title || `Episódio ${episode.episode_num}`}
                              </p>
                              {episode.info?.duration && (
                                <span className="text-xs font-mono tabular-nums text-zinc-500 shrink-0">
                                  {episode.info.duration}
                                </span>
                              )}
                            </div>
                            {episode.info?.plot && (
                              <p className="text-xs text-zinc-400 line-clamp-1 mt-0.5">
                                {episode.info.plot}
                              </p>
                            )}
                          </div>
                        </button>
                      )
                    )
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Crash-Free Video Player Modal */}
      {playingItem && (
        <VideoModal
          server={server}
          user={user}
          pass={pass}
          item={playingItem}
          onClose={() => {
            setPlayingItem(null);
            setPlayingQueue(null);
          }}
          hasPrev={Boolean(playingQueue && playingQueue.index > 0)}
          hasNext={Boolean(
            playingQueue && playingQueue.index < playingQueue.items.length - 1
          )}
          onPrev={() => handleQueueStep(-1)}
          onNext={() => handleQueueStep(1)}
        />
      )}

      {/* Account Info Modal */}
      {showAccountInfo && (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-black/80 backdrop-blur-xs p-4"
          onClick={() => setShowAccountInfo(false)}
        >
          <div
            className="surface-panel p-6 max-w-sm w-full"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-5">
              <div className="flex items-center gap-2.5">
                <UserIcon className="w-5 h-5 text-brand-accent" />
                <h3 className="text-base font-semibold text-white">Detalhes da Conta</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowAccountInfo(false)}
                className="p-1.5 text-zinc-400 hover:text-white rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <dl className="space-y-3 text-sm">
              <div className="flex items-center justify-between py-2 border-b border-white/[0.06]">
                <dt className="text-zinc-400">Usuário</dt>
                <dd className="font-medium text-zinc-100">{user}</dd>
              </div>
              <div className="flex items-center justify-between py-2 border-b border-white/[0.06]">
                <dt className="text-zinc-400">Servidor</dt>
                <dd className="font-medium text-zinc-100">{server.name}</dd>
              </div>
              {userInfo && (
                <>
                  <div className="flex items-center justify-between py-2 border-b border-white/[0.06]">
                    <dt className="text-zinc-400">Status</dt>
                    <dd className="font-medium text-emerald-400">{userInfo.status || 'Ativo'}</dd>
                  </div>
                  <div className="flex items-center justify-between py-2 border-b border-white/[0.06]">
                    <dt className="text-zinc-400">Validade</dt>
                    <dd className="font-mono tabular-nums text-zinc-100">
                      {formatExpDate(userInfo.exp_date)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2">
                    <dt className="text-zinc-400">Conexões</dt>
                    <dd className="font-mono tabular-nums text-zinc-100">
                      {userInfo.active_cons || '0'} / {userInfo.max_connections || '1'}
                    </dd>
                  </div>
                </>
              )}
              {sigmaAccount?.available && (
                <>
                  {sigmaAccount.package && (
                    <div className="flex items-center justify-between py-2 border-t border-white/[0.06]">
                      <dt className="text-zinc-400">Plano</dt>
                      <dd className="font-medium text-zinc-100 text-right">
                        {sigmaAccount.package}
                        {sigmaAccount.is_trial === 'YES' ? ' (Teste)' : ''}
                      </dd>
                    </div>
                  )}
                  {!userInfo && formatSigmaDate(sigmaAccount.expires_at) && (
                    <div className="flex items-center justify-between py-2 border-t border-white/[0.06]">
                      <dt className="text-zinc-400">Validade</dt>
                      <dd className="font-mono tabular-nums text-zinc-100">
                        {formatSigmaDate(sigmaAccount.expires_at)}
                      </dd>
                    </div>
                  )}
                </>
              )}
            </dl>

            {config.showRenewLinkInPlayer && (
              <div className="mt-5">
                {loadingSigmaAccount ? (
                  <div className="flex items-center justify-center gap-2 py-2.5 text-xs text-zinc-400">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Verificando link de renovação...</span>
                  </div>
                ) : isSafeExternalUrl(sigmaAccount?.renew_url) ? (
                  <a
                    href={sigmaAccount.renew_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-primary w-full py-2.5 px-4 text-sm flex items-center justify-center gap-2"
                  >
                    <span>Renovar assinatura</span>
                    <ExternalLink className="w-4 h-4 shrink-0" />
                  </a>
                ) : null}
              </div>
            )}

            <div className="mt-4 flex gap-3">
              <button
                type="button"
                onClick={() => setShowAccountInfo(false)}
                className="btn-secondary flex-1 text-sm"
              >
                Fechar
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAccountInfo(false);
                  setShowLogoutConfirm(true);
                }}
                className="flex-1 py-2.5 px-4 rounded-xl bg-red-500/15 hover:bg-red-500/25 text-red-400 font-semibold text-sm transition-colors cursor-pointer"
              >
                Sair
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Logout Confirmation Modal */}
      {showLogoutConfirm && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 backdrop-blur-xs p-4"
          onClick={() => setShowLogoutConfirm(false)}
        >
          <div
            className="surface-panel p-6 max-w-sm w-full"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-lg font-semibold text-white mb-2">Encerrar sessão?</h3>
            <p className="text-sm text-zinc-400 mb-6">
              Você precisará informar seu usuário e senha novamente para acessar a programação.
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setShowLogoutConfirm(false)}
                className="btn-secondary flex-1 text-sm"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowLogoutConfirm(false);
                  onLogout();
                }}
                className="flex-1 py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-500 text-white font-semibold text-sm transition-colors cursor-pointer"
              >
                Sair
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
