import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Activity,
  RefreshCw,
  Search,
  Trophy,
  Loader2,
  AlertCircle,
  ArrowUpDown,
  PlayCircle,
  RotateCcw,
} from 'lucide-react';
import {
  ServerMonitorItem,
  ServerMonitorResponse,
  ServerPlaybackQuality,
  ServerProbeSample,
} from '../types';

interface ServerMonitorTabProps {
  token: string;
  onUnauthorized: () => void;
  showToast: (type: 'success' | 'error', text: string) => void;
}

type StatusFilter = 'all' | 'online' | 'slow' | 'offline';
type SortMode = 'rank' | 'playback' | 'latency' | 'uptime' | 'users' | 'name';

const HISTORY_SLOTS = 24;

function formatClock(ts?: number | null): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatShortClock(ts: number): string {
  return new Date(ts).toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatLatency(ms?: number | null): string {
  if (ms === null || ms === undefined) return '—';
  return `${ms} ms`;
}

function formatSeconds(ms?: number | null): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatPercent(pct?: number | null): string {
  if (pct === null || pct === undefined) return '—';
  return `${pct % 1 === 0 ? pct.toFixed(0) : pct.toFixed(1)}%`;
}

function getStatusDisplay(status: ServerMonitorItem['status']): {
  label: string;
  textClass: string;
} {
  switch (status) {
    case 'online':
      return { label: 'Online', textClass: 'text-emerald-400' };
    case 'slow':
      return { label: 'Lento', textClass: 'text-amber-400' };
    case 'offline':
      return { label: 'Offline', textClass: 'text-red-400' };
    default:
      return { label: 'Pendente', textClass: 'text-zinc-500' };
  }
}

function getPlaybackQualityColor(label: ServerPlaybackQuality['qualityLabel']): string {
  switch (label) {
    case 'Excelente':
      return 'text-emerald-400';
    case 'Boa':
      return 'text-sky-400';
    case 'Instável':
      return 'text-amber-400';
    case 'Ruim':
      return 'text-red-400';
    default:
      return 'text-zinc-500';
  }
}

function getLatencyColor(ms: number | null): string {
  if (ms === null) return 'text-zinc-500';
  if (ms <= 350) return 'text-emerald-400';
  if (ms <= 900) return 'text-zinc-100';
  return 'text-amber-400';
}

function HistorySparkBars({ history }: { history: ServerProbeSample[] }) {
  const padded: Array<ServerProbeSample | null> = [];
  const missing = Math.max(0, HISTORY_SLOTS - history.length);
  for (let i = 0; i < missing; i++) {
    padded.push(null);
  }
  for (const sample of history.slice(-HISTORY_SLOTS)) {
    padded.push(sample);
  }

  return (
    <div
      className="flex items-end gap-[2px] h-6"
      aria-label={`Histórico das últimas ${history.length} verificações`}
    >
      {padded.map((sample, idx) => {
        if (!sample) {
          return (
            <span
              key={idx}
              className="w-1.5 h-2 rounded-[2px] bg-white/[0.06]"
              title="Sem medição"
            />
          );
        }

        let barColor = 'bg-emerald-500/85';
        let heightClass = 'h-4';
        if (!sample.ok) {
          barColor = 'bg-red-500/85';
          heightClass = 'h-6';
        } else if ((sample.latencyMs ?? 0) > 900) {
          barColor = 'bg-amber-400/90';
          heightClass = 'h-5';
        } else if ((sample.latencyMs ?? 0) <= 300) {
          heightClass = 'h-3';
        }

        const tooltip = sample.ok
          ? `${formatShortClock(sample.ts)} · ${sample.latencyMs ?? 0} ms`
          : `${formatShortClock(sample.ts)} · Offline (${sample.error || 'Falha'})`;

        return (
          <span
            key={idx}
            className={`w-1.5 rounded-[2px] transition-opacity hover:opacity-100 opacity-90 ${barColor} ${heightClass}`}
            title={tooltip}
          />
        );
      })}
    </div>
  );
}

export default function ServerMonitorTab({
  token,
  onUnauthorized,
  showToast,
}: ServerMonitorTabProps) {
  const [data, setData] = useState<ServerMonitorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [checkingAll, setCheckingAll] = useState(false);
  const [resettingPlayback, setResettingPlayback] = useState(false);
  const [testingServerId, setTestingServerId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sortMode, setSortMode] = useState<SortMode>('rank');
  const [search, setSearch] = useState('');

  const authHeaders = useCallback(
    () => ({
      Authorization: `Bearer ${token}`,
    }),
    [token]
  );

  const fetchMonitor = useCallback(
    async (silent = false) => {
      if (!token) return;
      if (!silent) setLoading(true);
      setError(null);
      try {
        const res = await fetch('/api/admin/servers/monitor', {
          headers: authHeaders(),
        });
        if (res.status === 401) {
          onUnauthorized();
          return;
        }
        if (!res.ok) {
          throw new Error('Não foi possível carregar o monitoramento.');
        }
        const payload: ServerMonitorResponse = await res.json();
        setData(payload);
      } catch (err: any) {
        if (!silent) {
          setError(err?.message || 'Erro ao carregar o monitoramento.');
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [token, authHeaders, onUnauthorized]
  );

  useEffect(() => {
    fetchMonitor(false);
    const timer = setInterval(() => fetchMonitor(true), 30_000);
    return () => clearInterval(timer);
  }, [fetchMonitor]);

  const handleCheckAll = async () => {
    setCheckingAll(true);
    try {
      const res = await fetch('/api/admin/servers/monitor/check', {
        method: 'POST',
        headers: authHeaders(),
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      if (!res.ok) {
        throw new Error('Falha ao testar servidores.');
      }
      const payload: ServerMonitorResponse = await res.json();
      setData(payload);
      showToast(
        'success',
        `Verificação concluída: ${payload.summary.onlineCount + payload.summary.slowCount} de ${payload.summary.totalServers} online.`
      );
    } catch (err: any) {
      showToast('error', err?.message || 'Erro ao verificar servidores.');
    } finally {
      setCheckingAll(false);
    }
  };

  const handleResetPlayback = async () => {
    setResettingPlayback(true);
    try {
      const res = await fetch('/api/admin/servers/monitor/reset-playback', {
        method: 'POST',
        headers: authHeaders(),
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      if (!res.ok) {
        throw new Error('Não foi possível zerar as métricas de reprodução.');
      }
      const payload: ServerMonitorResponse = await res.json();
      setData(payload);
      showToast('success', 'Métricas de reprodução (24h) zeradas.');
    } catch (err: any) {
      showToast('error', err?.message || 'Erro ao zerar métricas.');
    } finally {
      setResettingPlayback(false);
    }
  };

  const handleTestSingle = async (srv: ServerMonitorItem) => {
    setTestingServerId(srv.id);
    try {
      const res = await fetch(`/api/admin/servers/${srv.id}/test`, {
        method: 'POST',
        headers: authHeaders(),
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      const result = await res.json();
      if (result.reachable) {
        showToast('success', `${srv.name}: respondeu em ${result.latencyMs} ms.`);
      } else {
        showToast('error', `${srv.name}: ${result.error || 'Inacessível'}.`);
      }
      await fetchMonitor(true);
    } catch {
      showToast('error', `Erro ao testar ${srv.name}.`);
    } finally {
      setTestingServerId(null);
    }
  };

  const filteredServers = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();

    const filtered = data.servers.filter((srv) => {
      if (statusFilter !== 'all' && srv.status !== statusFilter) return false;
      if (q && !srv.name.toLowerCase().includes(q) && !srv.url.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    const sorted = [...filtered];
    if (sortMode === 'playback') {
      sorted.sort((a, b) => {
        const sa = a.playback.qualityScore ?? -1;
        const sb = b.playback.qualityScore ?? -1;
        if (sa !== sb) return sb - sa;
        const ta = a.playback.avgStartupMs ?? Number.MAX_SAFE_INTEGER;
        const tb = b.playback.avgStartupMs ?? Number.MAX_SAFE_INTEGER;
        if (ta !== tb) return ta - tb;
        return b.playback.plays - a.playback.plays;
      });
    } else if (sortMode === 'latency') {
      sorted.sort((a, b) => {
        const la = a.lastLatencyMs ?? Number.MAX_SAFE_INTEGER;
        const lb = b.lastLatencyMs ?? Number.MAX_SAFE_INTEGER;
        return la - lb;
      });
    } else if (sortMode === 'uptime') {
      sorted.sort((a, b) => (b.uptimePercent ?? -1) - (a.uptimePercent ?? -1));
    } else if (sortMode === 'users') {
      sorted.sort((a, b) => b.activeUsers - a.activeUsers);
    } else if (sortMode === 'name') {
      sorted.sort((a, b) => a.name.localeCompare(b.name));
    }
    return sorted;
  }, [data, statusFilter, sortMode, search]);

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="surface-panel p-5 h-28 animate-pulse" />
          ))}
        </div>
        <div className="surface-panel p-6 h-80 animate-pulse" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="surface-panel p-8 text-center space-y-4">
        <AlertCircle className="w-8 h-8 text-red-400 mx-auto" />
        <p className="text-sm text-zinc-300">{error}</p>
        <button
          type="button"
          onClick={() => fetchMonitor(false)}
          className="btn-primary text-sm inline-flex items-center gap-2"
        >
          <RefreshCw className="w-4 h-4" />
          <span>Tentar novamente</span>
        </button>
      </div>
    );
  }

  const summary = data?.summary;
  const reachableCount = (summary?.onlineCount ?? 0) + (summary?.slowCount ?? 0);
  const bestPlayback = summary?.bestPlaybackServer;

  return (
    <div className="space-y-6">
      {/* Top KPI Summary Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="surface-panel p-5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-zinc-400">Melhor lista (reprodução 24h)</p>
            <PlayCircle className="w-4 h-4 text-brand-accent shrink-0" />
          </div>
          <p
            className="text-lg font-bold text-white mt-1.5 truncate"
            title={bestPlayback?.name}
          >
            {bestPlayback ? bestPlayback.name : 'Aguardando acessos'}
          </p>
          <p className="text-xs text-zinc-400 font-mono tabular-nums mt-1">
            {bestPlayback
              ? `${bestPlayback.qualityLabel} (${formatPercent(bestPlayback.successRate)}) · ${bestPlayback.plays > 0 ? `abertura ${formatSeconds(bestPlayback.avgStartupMs)}` : 'stream ativo'}`
              : 'Medido automaticamente ao assistir'}
          </p>
        </div>

        <div className="surface-panel p-5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-zinc-400">Servidor mais rápido</p>
            <Trophy className="w-4 h-4 text-zinc-400 shrink-0" />
          </div>
          <p
            className="text-lg font-bold text-white mt-1.5 truncate"
            title={summary?.bestServer?.name}
          >
            {summary?.bestServer ? summary.bestServer.name : 'Aguardando medição'}
          </p>
          <p className="text-xs text-zinc-400 font-mono tabular-nums mt-1">
            {summary?.bestServer
              ? `${formatLatency(summary.bestServer.avgLatencyMs ?? summary.bestServer.lastLatencyMs)} média · ${formatPercent(summary.bestServer.uptimePercent)} uptime`
              : 'Execute uma verificação'}
          </p>
        </div>

        <div className="surface-panel p-5">
          <p className="text-xs font-medium text-zinc-400">Servidores online</p>
          <p className="text-2xl font-bold text-white font-mono tabular-nums mt-1.5">
            {reachableCount}
            <span className="text-sm font-normal text-zinc-500">
              {' '}
              / {summary?.totalServers ?? 0}
            </span>
          </p>
          <p className="text-xs text-zinc-400 mt-1 font-mono tabular-nums">
            <span className="text-emerald-400">{summary?.onlineCount ?? 0} rápidos</span>
            {' · '}
            <span className="text-amber-400">{summary?.slowCount ?? 0} lentos</span>
            {' · '}
            <span className="text-red-400">{summary?.offlineCount ?? 0} offline</span>
          </p>
        </div>

        <div className="surface-panel p-5">
          <p className="text-xs font-medium text-zinc-400">Reproduções (24h) / Ping</p>
          <p className="text-2xl font-bold text-white font-mono tabular-nums mt-1.5">
            {summary?.totalPlays24h ?? 0}
            <span className="text-sm font-normal text-zinc-500">
              {' '}
              · {formatLatency(summary?.avgLatencyMs)}
            </span>
          </p>
          <p className="text-xs text-zinc-500 mt-1 font-mono tabular-nums">
            Verificado às {formatClock(summary?.lastFullCheckAt)}
          </p>
        </div>
      </section>

      {/* Main Ranking & Playback Quality Table */}
      <section className="surface-panel p-5 md:p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Activity className="w-5 h-5 text-brand-accent shrink-0" />
            <div>
              <h2 className="text-base font-semibold text-white">
                Ranking de servidores e qualidade real das listas
              </h2>
              <p className="text-xs text-zinc-400">
                Combina ping/uptime automático com taxa de erro, tempo de abertura e travamentos reais dos assinantes (últimas 24h).
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleResetPlayback}
              disabled={resettingPlayback}
              className="btn-secondary py-2.5 px-3.5 text-xs inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              title="Zerar estatísticas de reprodução das últimas 24h"
            >
              {resettingPlayback ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RotateCcw className="w-3.5 h-3.5" />
              )}
              <span>Zerar 24h</span>
            </button>

            <button
              type="button"
              onClick={handleCheckAll}
              disabled={checkingAll || summary?.isChecking}
              className="btn-primary py-2.5 px-4 text-xs sm:text-sm inline-flex items-center justify-center gap-2 whitespace-nowrap"
            >
              {checkingAll || summary?.isChecking ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <RefreshCw className="w-4 h-4" />
              )}
              <span>
                {checkingAll || summary?.isChecking
                  ? 'Verificando todos...'
                  : 'Verificar todos agora'}
              </span>
            </button>
          </div>
        </div>

        {/* Filters, Search & Sort Toolbar */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-brand-elevated border border-white/[0.06] w-fit">
            {(
              [
                { id: 'all', label: `Todos (${summary?.totalServers ?? 0})` },
                { id: 'online', label: `Online (${summary?.onlineCount ?? 0})` },
                { id: 'slow', label: `Lentos (${summary?.slowCount ?? 0})` },
                { id: 'offline', label: `Offline (${summary?.offlineCount ?? 0})` },
              ] as Array<{ id: StatusFilter; label: string }>
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setStatusFilter(item.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  statusFilter === item.id
                    ? 'bg-white/[0.12] text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <div className="relative">
              <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar servidor ou DNS..."
                className="input-field pl-9 py-2 text-xs sm:w-56"
              />
            </div>

            <div className="relative flex items-center">
              <ArrowUpDown className="w-3.5 h-3.5 text-zinc-500 absolute left-3 pointer-events-none" />
              <select
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as SortMode)}
                aria-label="Ordenar servidores"
                className="input-field pl-8 pr-8 py-2 text-xs bg-brand-elevated cursor-pointer"
              >
                <option value="rank">Melhor desempenho geral</option>
                <option value="playback">Melhor qualidade de reprodução</option>
                <option value="latency">Menor latência atual</option>
                <option value="uptime">Maior uptime</option>
                <option value="users">Mais usuários online</option>
                <option value="name">Nome (A–Z)</option>
              </select>
            </div>
          </div>
        </div>

        {/* Table */}
        {filteredServers.length === 0 ? (
          <div className="py-12 text-center space-y-2 border-t border-white/[0.06]">
            <p className="text-sm text-zinc-400">
              Nenhum servidor encontrado com os filtros selecionados.
            </p>
            {statusFilter !== 'all' || search ? (
              <button
                type="button"
                onClick={() => {
                  setStatusFilter('all');
                  setSearch('');
                }}
                className="text-xs text-brand-accent hover:underline cursor-pointer"
              >
                Limpar filtros
              </button>
            ) : null}
          </div>
        ) : (
          <div className="overflow-x-auto -mx-5 md:-mx-6 px-5 md:px-6">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="border-b border-white/[0.08] text-left text-xs font-medium text-zinc-400">
                  <th className="py-3 pr-3 w-11">Pos.</th>
                  <th className="py-3 pr-4">Servidor</th>
                  <th className="py-3 pr-4">Status</th>
                  <th className="py-3 pr-4">Qualidade (24h)</th>
                  <th className="py-3 pr-4 text-right hidden md:table-cell">Abertura / Travam.</th>
                  <th className="py-3 pr-4 text-right">Ping</th>
                  <th className="py-3 pr-4 text-right hidden sm:table-cell">Uptime</th>
                  <th className="py-3 pr-4 hidden xl:table-cell">Histórico</th>
                  <th className="py-3 pr-3 text-right hidden md:table-cell">Online</th>
                  <th className="py-3 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {filteredServers.map((srv) => {
                  const statusInfo = getStatusDisplay(srv.status);
                  const isTop = srv.rank === 1;
                  const pb = srv.playback;
                  const hasPlaybackData = pb.qualityScore !== null;

                  return (
                    <tr
                      key={srv.id}
                      className="hover:bg-white/[0.02] transition-colors"
                    >
                      <td className="py-3.5 pr-3 font-mono tabular-nums text-xs">
                        {srv.rank !== null ? (
                          <span className={isTop ? 'text-brand-accent font-bold' : 'text-zinc-400'}>
                            #{srv.rank}
                          </span>
                        ) : (
                          <span className="text-zinc-600">—</span>
                        )}
                      </td>

                      <td className="py-3.5 pr-4 min-w-[190px]">
                        <div className="font-medium text-zinc-100 leading-snug">
                          {srv.name}
                          {isTop && (
                            <span className="ml-2 text-xs font-medium text-brand-accent">
                              Melhor
                            </span>
                          )}
                        </div>
                        <div className="text-xs font-mono text-zinc-500 truncate max-w-[240px]">
                          {srv.url}
                        </div>
                      </td>

                      <td className="py-3.5 pr-4 whitespace-nowrap">
                        <div className={`text-xs font-semibold ${statusInfo.textClass}`}>
                          {statusInfo.label}
                        </div>
                        {srv.lastError ? (
                          <div className="text-[11px] text-zinc-500 truncate max-w-[130px]">
                            {srv.lastError}
                          </div>
                        ) : srv.httpStatus ? (
                          <div className="text-[11px] font-mono tabular-nums text-zinc-500">
                            HTTP {srv.httpStatus}
                          </div>
                        ) : null}
                      </td>

                      <td className="py-3.5 pr-4 whitespace-nowrap">
                        <div
                          className={`text-xs font-semibold ${getPlaybackQualityColor(pb.qualityLabel)}`}
                        >
                          {hasPlaybackData ? pb.qualityLabel : 'Sem acessos'}
                        </div>
                        {hasPlaybackData ? (
                          <div className="text-[11px] font-mono tabular-nums text-zinc-400">
                            {formatPercent(pb.successRate)} ok
                            {' · '}
                            {pb.plays > 0
                              ? `${pb.plays} ${pb.plays === 1 ? 'play' : 'plays'}`
                              : `${pb.streamRequests} req`}
                            {pb.errors > 0 ? ` · ${pb.errors} erro${pb.errors > 1 ? 's' : ''}` : ''}
                          </div>
                        ) : (
                          <div className="text-[11px] text-zinc-600">Aguardando reprodução</div>
                        )}
                      </td>

                      <td className="py-3.5 pr-4 text-right font-mono tabular-nums text-xs hidden md:table-cell whitespace-nowrap">
                        {hasPlaybackData ? (
                          <>
                            <div className="text-zinc-200">
                              {pb.avgStartupMs !== null
                                ? formatSeconds(pb.avgStartupMs)
                                : pb.avgStreamTtfbMs !== null
                                  ? formatSeconds(pb.avgStreamTtfbMs)
                                  : '—'}
                            </div>
                            <div
                              className={`text-[11px] ${
                                pb.rebuffers === 0
                                  ? 'text-zinc-500'
                                  : (pb.rebuffersPerPlay ?? 0) >= 1
                                    ? 'text-amber-400'
                                    : 'text-zinc-400'
                              }`}
                            >
                              {pb.rebuffers} {pb.rebuffers === 1 ? 'trav.' : 'travs.'}
                            </div>
                          </>
                        ) : (
                          <span className="text-zinc-600">—</span>
                        )}
                      </td>

                      <td className="py-3.5 pr-4 text-right font-mono tabular-nums whitespace-nowrap">
                        <div className={`text-xs font-semibold ${getLatencyColor(srv.lastLatencyMs)}`}>
                          {formatLatency(srv.lastLatencyMs)}
                        </div>
                        {srv.avgLatencyMs !== null && (
                          <div className="text-[11px] text-zinc-500">
                            méd {formatLatency(srv.avgLatencyMs)}
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 pr-4 text-right font-mono tabular-nums hidden sm:table-cell whitespace-nowrap">
                        <span
                          className={
                            srv.uptimePercent === null
                              ? 'text-zinc-500 text-xs'
                              : srv.uptimePercent >= 95
                                ? 'text-emerald-400 text-xs font-semibold'
                                : srv.uptimePercent >= 70
                                  ? 'text-amber-400 text-xs font-semibold'
                                  : 'text-red-400 text-xs font-semibold'
                          }
                        >
                          {formatPercent(srv.uptimePercent)}
                        </span>
                        <div className="text-[11px] text-zinc-500">
                          {srv.checksCount} {srv.checksCount === 1 ? 'teste' : 'testes'}
                        </div>
                      </td>

                      <td className="py-3.5 pr-4 hidden xl:table-cell">
                        <HistorySparkBars history={srv.history} />
                      </td>

                      <td className="py-3.5 pr-3 text-right font-mono tabular-nums text-xs text-zinc-300 hidden md:table-cell">
                        {srv.activeUsers}
                      </td>

                      <td className="py-3.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleTestSingle(srv)}
                          disabled={testingServerId === srv.id || checkingAll}
                          className="py-1.5 px-3 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs font-medium text-zinc-200 inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {testingServerId === srv.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <RefreshCw className="w-3.5 h-3.5" />
                          )}
                          <span>Testar</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Legend Footer */}
        <div className="pt-3 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500">
          <div className="flex flex-wrap items-center gap-4">
            <span>Barras de ping:</span>
            <span className="inline-flex items-center gap-1.5 text-zinc-400">
              <span className="w-2 h-2 rounded-[2px] bg-emerald-500/85 inline-block" />
              Rápido (&le; 900 ms)
            </span>
            <span className="inline-flex items-center gap-1.5 text-zinc-400">
              <span className="w-2 h-2 rounded-[2px] bg-amber-400/90 inline-block" />
              Lento (&gt; 900 ms)
            </span>
            <span className="inline-flex items-center gap-1.5 text-zinc-400">
              <span className="w-2 h-2 rounded-[2px] bg-red-500/85 inline-block" />
              Offline
            </span>
          </div>
          <span>Qualidade real calculada automaticamente nos últimos acessos (janela de 24h)</span>
        </div>
      </section>
    </div>
  );
}
