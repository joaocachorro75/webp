import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  UserPlus,
  RefreshCw,
  Search,
  RotateCcw,
  Gift,
  Trash2,
  Copy,
  Check,
  SlidersHorizontal,
  ExternalLink,
  AlertCircle,
  Loader2,
  KeyRound,
  Save,
  ChevronLeft,
  ChevronRight,
  X,
} from 'lucide-react';
import {
  SigmaCustomer,
  SigmaPackage,
  SigmaPaginationMeta,
  SigmaRateLimitInfo,
  SigmaServer,
  SigmaSettings,
} from '../types';

interface SigmaAdminTabProps {
  token: string;
  onUnauthorized: () => void;
  showToast: (type: 'success' | 'error', text: string) => void;
}

interface OverviewData {
  configured: boolean;
  baseUrl: string;
  settings: SigmaSettings;
  me?: {
    id: string;
    username: string;
    creditsBalance: number;
  } | null;
  meError?: string | null;
  customersCount?: number | null;
  expiringCount?: number | null;
  rateLimit?: SigmaRateLimitInfo;
}

type FilterMode = 'all' | 'active' | 'expired' | 'trial' | 'expiring';

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDurationUnit(duration: number, unit?: string): string {
  const u = (unit || '').toLowerCase();
  if (u.includes('hour')) return `${duration}h`;
  if (u.includes('day')) return `${duration}d`;
  if (u.includes('month')) return `${duration}m`;
  return `${duration} ${unit || ''}`.trim();
}

export default function SigmaAdminTab({
  token,
  onUnauthorized,
  showToast,
}: SigmaAdminTabProps) {
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [overview, setOverview] = useState<OverviewData | null>(null);

  // Catalog
  const [sigmaServers, setSigmaServers] = useState<SigmaServer[]>([]);
  const [sigmaPackages, setSigmaPackages] = useState<SigmaPackage[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(false);

  // Settings form
  const [settingsForm, setSettingsForm] = useState<SigmaSettings>({
    publicTrialEnabled: false,
    trialServerId: null,
    trialPackageId: null,
    trialHours: null,
    trialCooldownHours: 24,
    showRenewLinkInPlayer: true,
  });
  const [savingSettings, setSavingSettings] = useState(false);

  // Customers list
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [customers, setCustomers] = useState<SigmaCustomer[]>([]);
  const [meta, setMeta] = useState<SigmaPaginationMeta | null>(null);
  const [loadingCustomers, setLoadingCustomers] = useState(false);
  const [customersError, setCustomersError] = useState('');

  // Create customer / trial modal
  const [createOpen, setCreateOpen] = useState(false);
  const [createMode, setCreateMode] = useState<'trial' | 'paid'>('trial');
  const [createServerId, setCreateServerId] = useState('');
  const [createPackageId, setCreatePackageId] = useState('');
  const [createUsername, setCreateUsername] = useState('');
  const [createPassword, setCreatePassword] = useState('');
  const [createConnections, setCreateConnections] = useState('1');
  const [createTrialHours, setCreateTrialHours] = useState('');
  const [createName, setCreateName] = useState('');
  const [createWhatsapp, setCreateWhatsapp] = useState('');
  const [createNote, setCreateNote] = useState('');
  const [creating, setCreating] = useState(false);
  const [createdCustomer, setCreatedCustomer] = useState<SigmaCustomer | null>(null);

  // Action modals
  const [renewTarget, setRenewTarget] = useState<SigmaCustomer | null>(null);
  const [renewPackageId, setRenewPackageId] = useState('');
  const [renewConnections, setRenewConnections] = useState('1');
  const [actionBusy, setActionBusy] = useState(false);

  const [courtesyTarget, setCourtesyTarget] = useState<SigmaCustomer | null>(null);
  const [courtesyDays, setCourtesyDays] = useState('3');

  const [editPlanTarget, setEditPlanTarget] = useState<SigmaCustomer | null>(null);
  const [editPlanPackageId, setEditPlanPackageId] = useState('');
  const [editPlanConnections, setEditPlanConnections] = useState('1');

  const [deleteTarget, setDeleteTarget] = useState<SigmaCustomer | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const authHeaders = useCallback(
    (extra: Record<string, string> = {}) => ({
      Authorization: `Bearer ${token}`,
      ...extra,
    }),
    [token]
  );

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    try {
      const res = await fetch('/api/admin/sigma/overview', { headers: authHeaders() });
      if (res.status === 401) return onUnauthorized();
      const data: OverviewData = await res.json();
      setOverview(data);
      if (data.settings) {
        setSettingsForm(data.settings);
      }
    } catch {
      showToast('error', 'Erro ao carregar status da integração Sigma.');
    } finally {
      setLoadingOverview(false);
    }
  }, [authHeaders, onUnauthorized, showToast]);

  const loadCatalog = useCallback(async () => {
    setLoadingCatalog(true);
    try {
      const res = await fetch('/api/admin/sigma/catalog', { headers: authHeaders() });
      if (res.status === 401) return onUnauthorized();
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (err?.error) showToast('error', err.error);
        return;
      }
      const data = await res.json();
      setSigmaServers(Array.isArray(data.servers) ? data.servers : []);
      setSigmaPackages(Array.isArray(data.packages) ? data.packages : []);
    } catch {
      // ignore
    } finally {
      setLoadingCatalog(false);
    }
  }, [authHeaders, onUnauthorized, showToast]);

  const loadCustomers = useCallback(async () => {
    if (!overview?.configured) return;
    setLoadingCustomers(true);
    setCustomersError('');
    try {
      let url = '';
      if (filterMode === 'expiring') {
        url = '/api/admin/sigma/expiring';
      } else {
        const params = new URLSearchParams({
          page: String(page),
          per_page: '20',
        });
        if (appliedSearch.length >= 3) params.set('username', appliedSearch);
        if (filterMode === 'active') params.set('status', 'ACTIVE');
        if (filterMode === 'expired') params.set('status', 'EXPIRED');
        if (filterMode === 'trial') params.set('is_trial', 'YES');
        url = `/api/admin/sigma/customers?${params.toString()}`;
      }

      const res = await fetch(url, { headers: authHeaders() });
      if (res.status === 401) return onUnauthorized();
      const data = await res.json();
      if (!res.ok) {
        setCustomersError(data?.error || 'Erro ao carregar clientes Sigma.');
        setCustomers([]);
        setMeta(null);
        return;
      }

      setCustomers(Array.isArray(data.data) ? data.data : []);
      setMeta(data.meta || data.pagination || null);
      if (data.rateLimit) {
        setOverview((prev) => (prev ? { ...prev, rateLimit: data.rateLimit } : prev));
      }
    } catch {
      setCustomersError('Falha de conexão ao listar clientes.');
    } finally {
      setLoadingCustomers(false);
    }
  }, [overview?.configured, filterMode, page, appliedSearch, authHeaders, onUnauthorized]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (overview?.configured) {
      loadCatalog();
    }
  }, [overview?.configured, loadCatalog]);

  useEffect(() => {
    if (overview?.configured) {
      loadCustomers();
    }
  }, [overview?.configured, loadCustomers]);

  // Packages filtered by server
  const trialPackagesForSettings = useMemo(() => {
    if (!settingsForm.trialServerId) return [];
    return sigmaPackages.filter(
      (p) => p.server_id === settingsForm.trialServerId && p.is_trial === 'YES'
    );
  }, [sigmaPackages, settingsForm.trialServerId]);

  const packagesForCreate = useMemo(() => {
    if (!createServerId) return [];
    return sigmaPackages.filter(
      (p) =>
        p.server_id === createServerId &&
        (createMode === 'trial' ? p.is_trial === 'YES' : p.is_trial !== 'YES')
    );
  }, [sigmaPackages, createServerId, createMode]);

  const paidPackagesForRenew = useMemo(() => {
    if (!renewTarget?.server_id) return [];
    return sigmaPackages.filter(
      (p) => p.server_id === renewTarget.server_id && p.is_trial !== 'YES'
    );
  }, [sigmaPackages, renewTarget]);

  const packagesForEditPlan = useMemo(() => {
    if (!editPlanTarget?.server_id) return [];
    return sigmaPackages.filter((p) => p.server_id === editPlanTarget.server_id);
  }, [sigmaPackages, editPlanTarget]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const res = await fetch('/api/admin/sigma/settings', {
        method: 'PUT',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(settingsForm),
      });
      if (res.status === 401) return onUnauthorized();
      const data = await res.json();
      if (!res.ok) {
        showToast('error', data?.error || 'Erro ao salvar configurações.');
        return;
      }
      setSettingsForm(data.settings);
      showToast('success', 'Configurações de teste e renovação salvas.');
    } catch {
      showToast('error', 'Erro de conexão ao salvar configurações.');
    } finally {
      setSavingSettings(false);
    }
  };

  const openCreateModal = (mode: 'trial' | 'paid') => {
    setCreateMode(mode);
    setCreatedCustomer(null);
    const defaultSrv = settingsForm.trialServerId || sigmaServers[0]?.id || '';
    setCreateServerId(defaultSrv);
    const matchingPkgs = sigmaPackages.filter(
      (p) => p.server_id === defaultSrv && (mode === 'trial' ? p.is_trial === 'YES' : p.is_trial !== 'YES')
    );
    setCreatePackageId(matchingPkgs[0]?.id || '');
    setCreateUsername('');
    setCreatePassword('');
    setCreateConnections('1');
    setCreateTrialHours('');
    setCreateName('');
    setCreateWhatsapp('');
    setCreateNote('');
    setCreateOpen(true);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createServerId || !createPackageId) {
      showToast('error', 'Selecione servidor e pacote.');
      return;
    }

    setCreating(true);
    try {
      const res = await fetch('/api/admin/sigma/customers', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          server_id: createServerId,
          package_id: createPackageId,
          username: createUsername.trim() || undefined,
          password: createPassword.trim() || undefined,
          connections: Number(createConnections) || 1,
          trial_hours:
            createMode === 'trial' && createTrialHours ? Number(createTrialHours) : undefined,
          name: createName.trim() || undefined,
          whatsapp: createWhatsapp.trim() || undefined,
          note: createNote.trim() || undefined,
        }),
      });
      if (res.status === 401) return onUnauthorized();
      const data = await res.json();
      if (!res.ok) {
        showToast('error', data?.error || 'Erro ao criar conta.');
        return;
      }
      setCreatedCustomer(data.data);
      showToast(
        'success',
        createMode === 'trial' ? 'Teste criado com sucesso!' : 'Conta criada com sucesso!'
      );
      loadOverview();
      loadCustomers();
    } catch {
      showToast('error', 'Erro ao comunicar com o servidor.');
    } finally {
      setCreating(false);
    }
  };

  const handleRenewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renewTarget) return;
    setActionBusy(true);
    try {
      const res = await fetch(`/api/admin/sigma/customers/${encodeURIComponent(renewTarget.id)}/renew`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          package_id: renewPackageId || undefined,
          connections: Number(renewConnections) || undefined,
        }),
      });
      if (res.status === 401) return onUnauthorized();
      const data = await res.json();
      if (!res.ok) {
        showToast('error', data?.error || 'Erro ao renovar cliente.');
        return;
      }
      setRenewTarget(null);
      showToast('success', `Cliente "${renewTarget.username}" renovado com sucesso.`);
      loadOverview();
      loadCustomers();
    } catch {
      showToast('error', 'Erro de conexão.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleCourtesySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!courtesyTarget) return;
    setActionBusy(true);
    try {
      const res = await fetch(
        `/api/admin/sigma/customers/${encodeURIComponent(courtesyTarget.id)}/courtesy-days`,
        {
          method: 'POST',
          headers: authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ days: Number(courtesyDays) }),
        }
      );
      if (res.status === 401) return onUnauthorized();
      const data = await res.json();
      if (!res.ok) {
        showToast('error', data?.error || 'Erro ao adicionar dias de cortesia.');
        return;
      }
      setCourtesyTarget(null);
      showToast('success', `Adicionados ${courtesyDays} dia(s) de cortesia.`);
      loadCustomers();
    } catch {
      showToast('error', 'Erro de conexão.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleEditPlanSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editPlanTarget) return;
    setActionBusy(true);
    try {
      if (editPlanPackageId && editPlanPackageId !== editPlanTarget.package_id) {
        const resPkg = await fetch(
          `/api/admin/sigma/customers/${encodeURIComponent(editPlanTarget.id)}/package`,
          {
            method: 'PUT',
            headers: authHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ package_id: editPlanPackageId }),
          }
        );
        if (resPkg.status === 401) return onUnauthorized();
        const dataPkg = await resPkg.json();
        if (!resPkg.ok) {
          showToast('error', dataPkg?.error || 'Erro ao alterar pacote.');
          return;
        }
      }

      const nextConn = Number(editPlanConnections);
      if (nextConn >= 1 && nextConn !== editPlanTarget.connections) {
        const resConn = await fetch(
          `/api/admin/sigma/customers/${encodeURIComponent(editPlanTarget.id)}/connections`,
          {
            method: 'PUT',
            headers: authHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ connections: nextConn }),
          }
        );
        if (resConn.status === 401) return onUnauthorized();
        const dataConn = await resConn.json();
        if (!resConn.ok) {
          showToast('error', dataConn?.error || 'Erro ao alterar conexões.');
          return;
        }
      }

      setEditPlanTarget(null);
      showToast('success', 'Plano do cliente atualizado.');
      loadCustomers();
    } catch {
      showToast('error', 'Erro de conexão.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleResync = async (customer: SigmaCustomer) => {
    try {
      const res = await fetch(
        `/api/admin/sigma/customers/${encodeURIComponent(customer.id)}/resync`,
        {
          method: 'POST',
          headers: authHeaders(),
        }
      );
      if (res.status === 401) return onUnauthorized();
      const data = await res.json();
      if (!res.ok) {
        showToast('error', data?.error || 'Erro ao ressincronizar cliente.');
        return;
      }
      showToast('success', `Cliente "${customer.username}" ressincronizado.`);
    } catch {
      showToast('error', 'Erro ao ressincronizar.');
    }
  };

  const handleDeleteCustomer = async () => {
    if (!deleteTarget) return;
    setActionBusy(true);
    try {
      const res = await fetch(
        `/api/admin/sigma/customers/${encodeURIComponent(deleteTarget.id)}`,
        {
          method: 'DELETE',
          headers: authHeaders(),
        }
      );
      if (res.status === 401) return onUnauthorized();
      const data = await res.json();
      if (!res.ok) {
        showToast('error', data?.error || 'Erro ao excluir cliente.');
        return;
      }
      setDeleteTarget(null);
      showToast('success', `Cliente "${deleteTarget.username}" excluído.`);
      loadOverview();
      loadCustomers();
    } catch {
      showToast('error', 'Erro ao excluir cliente.');
    } finally {
      setActionBusy(false);
    }
  };

  const copyCredentialsText = (customer: SigmaCustomer) => {
    const lines = [
      `Acesso liberado!`,
      `Usuário: ${customer.username}`,
      customer.password ? `Senha: ${customer.password}` : null,
      customer.expires_at ? `Validade: ${formatDateTime(customer.expires_at)}` : null,
      customer.renew_url ? `Renovação: ${customer.renew_url}` : null,
    ].filter(Boolean);
    navigator.clipboard?.writeText(lines.join('\n'));
    setCopiedId(customer.id);
    showToast('success', 'Dados copiados para a área de transferência.');
    setTimeout(() => setCopiedId(null), 2000);
  };

  if (loadingOverview) {
    return (
      <div className="surface-panel p-12 flex items-center justify-center">
        <Loader2 className="w-7 h-7 text-brand-accent animate-spin" />
      </div>
    );
  }

  // Setup instructions if SIGMA_API_TOKEN is not configured yet
  if (!overview?.configured) {
    const requiredScopes = [
      'me.read',
      'servers.read',
      'packages.read',
      'customers.read',
      'customers.create',
      'customers.renew',
      'customers.courtesy-days',
      'customers.change-package',
      'customers.change-connections',
      'customers.resync',
      'customers.delete',
      'reports.customers-count',
      'reports.expiring',
    ];

    return (
      <section className="surface-panel p-6 md:p-8 space-y-6">
        <div className="flex items-start gap-4">
          <div className="w-11 h-11 rounded-xl bg-brand-accent/15 border border-brand-accent/25 flex items-center justify-center text-brand-accent shrink-0">
            <KeyRound className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">Conectar API de Revenda Sigma</h2>
            <p className="text-sm text-zinc-400 mt-1">
              A variável de ambiente <code className="font-mono text-zinc-200">SIGMA_API_TOKEN</code>{' '}
              ainda não foi configurada no servidor.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2 border-t border-white/[0.08]">
          <div className="space-y-3 text-sm text-zinc-300">
            <h3 className="font-semibold text-white">Passo a passo no EasyPanel</h3>
            <ol className="list-decimal list-inside space-y-2 text-zinc-400 text-xs md:text-sm leading-relaxed">
              <li>
                No painel Sigma (<span className="font-mono text-zinc-200">pmega.site</span>), abra{' '}
                <strong className="text-zinc-200">Integrações → Reseller API</strong> e gere um novo
                token.
              </li>
              <li>
                No EasyPanel, abra a aba <strong className="text-zinc-200">Environment</strong> do
                serviço e adicione:
                <div className="mt-2 p-3 rounded-xl bg-brand-elevated font-mono text-xs text-zinc-200 space-y-1">
                  <div>SIGMA_API_TOKEN=seu_token_aqui</div>
                  <div>SIGMA_API_BASE_URL={overview?.baseUrl || 'https://pmega.site/api/reseller-api/v1'}</div>
                </div>
              </li>
              <li>
                Clique em <strong className="text-zinc-200">Deploy</strong> para aplicar a variável e
                recarregue esta página.
              </li>
            </ol>
          </div>

          <div className="space-y-3">
            <h3 className="font-semibold text-sm text-white">Escopos recomendados (menor privilégio)</h3>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Marque apenas os escopos abaixo ao criar o token. O gerenciamento de webhooks é feito
              diretamente no painel Sigma.
            </p>
            <div className="p-3.5 rounded-xl bg-brand-elevated border border-white/[0.06] font-mono text-xs text-zinc-300 leading-relaxed">
              {requiredScopes.join(' · ')}
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {/* Error banner if /me failed (e.g. bad token / IP blocked / missing scope) */}
      {overview.meError && (
        <div
          role="alert"
          className="p-4 rounded-2xl bg-red-500/10 border border-red-500/25 text-red-200 text-sm flex items-start gap-3"
        >
          <AlertCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Atenção na conexão com a API Sigma</p>
            <p className="text-xs text-red-300/90 mt-0.5">{overview.meError}</p>
          </div>
        </div>
      )}

      {/* Reseller Metrics Row */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="surface-panel p-5">
          <p className="text-xs text-zinc-400">Saldo de Créditos</p>
          <p className="text-2xl font-bold text-white font-mono tabular-nums mt-1.5">
            {overview.me ? overview.me.creditsBalance : '—'}
          </p>
          <p className="text-xs text-zinc-500 mt-1 truncate">
            {overview.me ? `Conta ${overview.me.username}` : 'Escopo me.read'}
          </p>
        </div>

        <div className="surface-panel p-5">
          <p className="text-xs text-zinc-400">Total de Clientes</p>
          <p className="text-2xl font-bold text-white font-mono tabular-nums mt-1.5">
            {overview.customersCount !== null && overview.customersCount !== undefined
              ? overview.customersCount
              : '—'}
          </p>
          <p className="text-xs text-zinc-500 mt-1">Na sua revenda Sigma</p>
        </div>

        <div className="surface-panel p-5">
          <p className="text-xs text-zinc-400">Expirando em breve</p>
          <p className="text-2xl font-bold text-amber-400 font-mono tabular-nums mt-1.5">
            {overview.expiringCount !== null && overview.expiringCount !== undefined
              ? overview.expiringCount
              : '—'}
          </p>
          <p className="text-xs text-zinc-500 mt-1">Acompanhe para renovar</p>
        </div>

        <div className="surface-panel p-5">
          <p className="text-xs text-zinc-400">Cota API (req/min)</p>
          <p className="text-2xl font-bold text-white font-mono tabular-nums mt-1.5">
            {overview.rateLimit?.remaining !== null && overview.rateLimit?.remaining !== undefined
              ? `${overview.rateLimit.remaining}/${overview.rateLimit.limit || 120}`
              : '120/min'}
          </p>
          <p className="text-xs text-zinc-500 mt-1">Limite compartilhado Sigma</p>
        </div>
      </section>

      {/* Public Trial & Player Renewal Settings */}
      <section className="surface-panel p-5 md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
          <div>
            <h2 className="text-base font-semibold text-white">
              Teste Grátis Automático e Renovação no Player
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              Controle o botão de teste grátis na tela de login e o link de renovação no perfil do
              assinante.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              loadOverview();
              loadCatalog();
            }}
            disabled={loadingCatalog}
            className="btn-secondary py-1.5 px-3 text-xs flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingCatalog ? 'animate-spin' : ''}`} />
            <span>Atualizar catálogo</span>
          </button>
        </div>

        <form onSubmit={handleSaveSettings} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                Servidor Sigma (para teste)
              </label>
              <select
                value={settingsForm.trialServerId || ''}
                onChange={(e) => {
                  const nextSrv = e.target.value || null;
                  const firstTrial = sigmaPackages.find(
                    (p) => p.server_id === nextSrv && p.is_trial === 'YES'
                  );
                  setSettingsForm((prev) => ({
                    ...prev,
                    trialServerId: nextSrv,
                    trialPackageId: firstTrial?.id || null,
                  }));
                }}
                className="input-field py-2.5 text-sm cursor-pointer"
              >
                <option value="" className="bg-brand-elevated">
                  Selecione um servidor...
                </option>
                {sigmaServers.map((s) => (
                  <option key={s.id} value={s.id} className="bg-brand-elevated">
                    {s.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                Pacote de Teste (is_trial)
              </label>
              <select
                value={settingsForm.trialPackageId || ''}
                onChange={(e) =>
                  setSettingsForm((prev) => ({ ...prev, trialPackageId: e.target.value || null }))
                }
                className="input-field py-2.5 text-sm cursor-pointer"
              >
                <option value="" className="bg-brand-elevated">
                  {trialPackagesForSettings.length === 0
                    ? 'Nenhum pacote trial neste servidor'
                    : 'Selecione o pacote trial...'}
                </option>
                {trialPackagesForSettings.map((p) => (
                  <option key={p.id} value={p.id} className="bg-brand-elevated">
                    {p.name} ({formatDurationUnit(p.duration, p.duration_in)})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                Duração custom (horas, opcional)
              </label>
              <input
                type="number"
                min={1}
                max={72}
                value={settingsForm.trialHours ?? ''}
                onChange={(e) =>
                  setSettingsForm((prev) => ({
                    ...prev,
                    trialHours: e.target.value ? Number(e.target.value) : null,
                  }))
                }
                placeholder="Padrão do pacote"
                className="input-field py-2.5 text-sm font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                Bloqueio anti-abuso por IP (horas)
              </label>
              <input
                type="number"
                min={1}
                max={720}
                value={settingsForm.trialCooldownHours}
                onChange={(e) =>
                  setSettingsForm((prev) => ({
                    ...prev,
                    trialCooldownHours: Math.max(1, Number(e.target.value) || 24),
                  }))
                }
                className="input-field py-2.5 text-sm font-mono"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-white/[0.06]">
            <div className="flex flex-wrap items-center gap-6">
              <label className="inline-flex items-center gap-2.5 text-sm text-zinc-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settingsForm.publicTrialEnabled}
                  onChange={(e) =>
                    setSettingsForm((prev) => ({ ...prev, publicTrialEnabled: e.target.checked }))
                  }
                  className="w-4 h-4 accent-[#F95715] rounded cursor-pointer"
                />
                <span>Exibir botão "Gerar teste grátis" no login</span>
              </label>

              <label className="inline-flex items-center gap-2.5 text-sm text-zinc-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settingsForm.showRenewLinkInPlayer}
                  onChange={(e) =>
                    setSettingsForm((prev) => ({
                      ...prev,
                      showRenewLinkInPlayer: e.target.checked,
                    }))
                  }
                  className="w-4 h-4 accent-[#F95715] rounded cursor-pointer"
                />
                <span>Exibir botão "Renovar" na conta do Player</span>
              </label>
            </div>

            <button
              type="submit"
              disabled={savingSettings}
              className="btn-primary py-2 px-4 text-xs flex items-center gap-1.5"
            >
              {savingSettings ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              <span>Salvar regras</span>
            </button>
          </div>
        </form>
      </section>

      {/* Customers Directory & Operations */}
      <section className="surface-panel p-5 md:p-6 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-white">Clientes Sigma</h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              Crie testes, contas pagas, renove assinaturas e adicione dias de cortesia.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => openCreateModal('trial')}
              className="btn-secondary py-2 px-3.5 text-xs flex items-center gap-1.5"
            >
              <UserPlus className="w-3.5 h-3.5 text-brand-accent" />
              <span>Criar Teste</span>
            </button>
            <button
              type="button"
              onClick={() => openCreateModal('paid')}
              className="btn-primary py-2 px-3.5 text-xs flex items-center gap-1.5"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Nova Conta Paga</span>
            </button>
          </div>
        </div>

        {/* Search & Filters */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 rounded-xl bg-brand-elevated border border-white/[0.06] overflow-x-auto scrollbar-hide">
            {(
              [
                { id: 'all', label: 'Todos' },
                { id: 'active', label: 'Ativos' },
                { id: 'trial', label: 'Testes' },
                { id: 'expiring', label: 'Expirando' },
                { id: 'expired', label: 'Expirados' },
              ] as { id: FilterMode; label: string }[]
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setFilterMode(tab.id);
                  setPage(1);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  filterMode === tab.id
                    ? 'bg-brand-accent text-white'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {filterMode !== 'expiring' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setPage(1);
                setAppliedSearch(searchInput.trim());
              }}
              className="flex items-center gap-2"
            >
              <div className="relative flex-1 sm:w-64">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-500" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Buscar usuário (mín. 3 letras)"
                  className="input-field py-2 pl-8 pr-8 text-xs"
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchInput('');
                      setAppliedSearch('');
                      setPage(1);
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <button type="submit" className="btn-secondary py-2 px-3 text-xs">
                Buscar
              </button>
            </form>
          )}
        </div>

        {/* Customers Table */}
        {customersError ? (
          <div className="p-6 rounded-xl bg-red-500/10 border border-red-500/20 text-center text-sm text-red-300">
            {customersError}
          </div>
        ) : loadingCustomers ? (
          <div className="py-12 flex justify-center">
            <Loader2 className="w-6 h-6 text-brand-accent animate-spin" />
          </div>
        ) : customers.length === 0 ? (
          <p className="text-sm text-zinc-500 text-center py-8">
            Nenhum cliente encontrado para este filtro.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-white/[0.08] text-left text-xs font-medium text-zinc-400">
                  <th className="pb-3 pr-4">Usuário</th>
                  <th className="pb-3 pr-4">Servidor · Pacote</th>
                  <th className="pb-3 pr-4 text-right">Telas</th>
                  <th className="pb-3 pr-4">Validade</th>
                  <th className="pb-3 pr-4">Status</th>
                  <th className="pb-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {customers.map((c) => {
                  const statusColor =
                    c.status === 'ACTIVE'
                      ? c.is_trial === 'YES'
                        ? 'text-amber-400'
                        : 'text-emerald-400'
                      : 'text-red-400';
                  const statusLabel =
                    c.status === 'ACTIVE'
                      ? c.is_trial === 'YES'
                        ? 'Teste Ativo'
                        : 'Ativo'
                      : c.status === 'EXPIRED'
                        ? 'Expirado'
                        : 'Inativo';

                  return (
                    <tr key={c.id} className="hover:bg-white/[0.02]">
                      <td className="py-3 pr-4">
                        <div className="font-medium text-zinc-100 font-mono text-xs md:text-sm">
                          {c.username}
                        </div>
                        {(c.name || c.whatsapp) && (
                          <div className="text-xs text-zinc-500 truncate max-w-[200px]">
                            {[c.name, c.whatsapp].filter(Boolean).join(' · ')}
                          </div>
                        )}
                      </td>
                      <td className="py-3 pr-4 text-xs text-zinc-300">
                        <div className="truncate max-w-[220px]">
                          {c.server || '—'} · {c.package || '—'}
                        </div>
                      </td>
                      <td className="py-3 pr-4 text-right font-mono tabular-nums text-xs text-zinc-300">
                        {c.connections ?? 1}
                      </td>
                      <td className="py-3 pr-4 font-mono tabular-nums text-xs text-zinc-300 whitespace-nowrap">
                        {formatDateTime(c.expires_at)}
                      </td>
                      <td className={`py-3 pr-4 text-xs font-medium whitespace-nowrap ${statusColor}`}>
                        {statusLabel}
                      </td>
                      <td className="py-3 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setRenewTarget(c);
                              const paidDefault =
                                c.is_trial === 'YES'
                                  ? sigmaPackages.find(
                                      (p) => p.server_id === c.server_id && p.is_trial !== 'YES'
                                    )?.id || ''
                                  : c.package_id || '';
                              setRenewPackageId(paidDefault);
                              setRenewConnections(String(c.connections || 1));
                            }}
                            title={c.is_trial === 'YES' ? 'Ativar / Converter em pago' : 'Renovar'}
                            className="px-2.5 py-1.5 rounded-lg bg-brand-accent/15 hover:bg-brand-accent text-brand-accent hover:text-white text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
                          >
                            {c.is_trial === 'YES' ? 'Ativar' : 'Renovar'}
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setCourtesyTarget(c);
                              setCourtesyDays('3');
                            }}
                            title="Adicionar dias de cortesia"
                            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] cursor-pointer"
                          >
                            <Gift className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setEditPlanTarget(c);
                              setEditPlanPackageId(c.package_id || '');
                              setEditPlanConnections(String(c.connections || 1));
                            }}
                            title="Alterar pacote ou conexões"
                            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] cursor-pointer"
                          >
                            <SlidersHorizontal className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            onClick={() => handleResync(c)}
                            title="Ressincronizar com servidor"
                            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] cursor-pointer"
                          >
                            <RotateCcw className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            onClick={() => copyCredentialsText(c)}
                            title="Copiar dados de acesso"
                            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] cursor-pointer"
                          >
                            {copiedId === c.id ? (
                              <Check className="w-4 h-4 text-emerald-400" />
                            ) : (
                              <Copy className="w-4 h-4" />
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => setDeleteTarget(c)}
                            title="Excluir cliente"
                            className="p-1.5 rounded-lg text-zinc-500 hover:text-red-400 hover:bg-red-500/10 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination */}
        {meta && meta.last_page > 1 && filterMode !== 'expiring' && (
          <div className="flex items-center justify-between pt-3 border-t border-white/[0.06] text-xs text-zinc-400">
            <span className="font-mono tabular-nums">
              Página {meta.current_page} de {meta.last_page} · {meta.total} registros
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="btn-secondary py-1.5 px-3 text-xs flex items-center gap-1"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Anterior</span>
              </button>
              <button
                type="button"
                disabled={page >= meta.last_page}
                onClick={() => setPage((p) => p + 1)}
                className="btn-secondary py-1.5 px-3 text-xs flex items-center gap-1"
              >
                <span>Próxima</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Modal: Create Trial or Paid Customer */}
      {createOpen && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/80 backdrop-blur-xs p-4"
          onClick={() => setCreateOpen(false)}
        >
          <div
            className="surface-panel p-6 max-w-lg w-full max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-5">
              <h3 className="text-base font-semibold text-white">
                {createdCustomer
                  ? 'Conta criada com sucesso'
                  : createMode === 'trial'
                    ? 'Criar Teste Rápido'
                    : 'Criar Nova Conta Paga'}
              </h3>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="p-1.5 text-zinc-400 hover:text-white rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {createdCustomer ? (
              <div className="space-y-4">
                <div className="p-4 rounded-xl bg-brand-elevated border border-white/[0.08] space-y-2 text-sm">
                  <div className="flex justify-between gap-4">
                    <span className="text-zinc-400">Usuário</span>
                    <span className="font-mono font-semibold text-white">
                      {createdCustomer.username}
                    </span>
                  </div>
                  {createdCustomer.password && (
                    <div className="flex justify-between gap-4">
                      <span className="text-zinc-400">Senha</span>
                      <span className="font-mono font-semibold text-white">
                        {createdCustomer.password}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between gap-4">
                    <span className="text-zinc-400">Validade</span>
                    <span className="font-mono tabular-nums text-zinc-200">
                      {formatDateTime(createdCustomer.expires_at)}
                    </span>
                  </div>
                  {createdCustomer.package && (
                    <div className="flex justify-between gap-4">
                      <span className="text-zinc-400">Pacote</span>
                      <span className="text-zinc-200">{createdCustomer.package}</span>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => copyCredentialsText(createdCustomer)}
                    className="btn-primary flex-1 text-sm flex items-center justify-center gap-2"
                  >
                    <Copy className="w-4 h-4" />
                    <span>Copiar para WhatsApp</span>
                  </button>
                  {createdCustomer.renew_url && /^https?:\/\//i.test(createdCustomer.renew_url) && (
                    <a
                      href={createdCustomer.renew_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn-secondary text-sm flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-4 h-4" />
                      <span>Link renovação</span>
                    </a>
                  )}
                </div>
              </div>
            ) : (
              <form onSubmit={handleCreateSubmit} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                      Servidor Sigma
                    </label>
                    <select
                      value={createServerId}
                      onChange={(e) => {
                        const srvId = e.target.value;
                        setCreateServerId(srvId);
                        const firstPkg = sigmaPackages.find(
                          (p) =>
                            p.server_id === srvId &&
                            (createMode === 'trial' ? p.is_trial === 'YES' : p.is_trial !== 'YES')
                        );
                        setCreatePackageId(firstPkg?.id || '');
                      }}
                      className="input-field py-2.5 text-sm"
                      required
                    >
                      <option value="" className="bg-brand-elevated">
                        Selecione...
                      </option>
                      {sigmaServers.map((s) => (
                        <option key={s.id} value={s.id} className="bg-brand-elevated">
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                      Pacote ({createMode === 'trial' ? 'Teste' : 'Pago'})
                    </label>
                    <select
                      value={createPackageId}
                      onChange={(e) => setCreatePackageId(e.target.value)}
                      className="input-field py-2.5 text-sm"
                      required
                    >
                      <option value="" className="bg-brand-elevated">
                        {packagesForCreate.length === 0 ? 'Sem pacotes disponíveis' : 'Selecione...'}
                      </option>
                      {packagesForCreate.map((p) => (
                        <option key={p.id} value={p.id} className="bg-brand-elevated">
                          {p.name} ({formatDurationUnit(p.duration, p.duration_in)} · {p.credits} cr)
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                      Usuário (opcional)
                    </label>
                    <input
                      type="text"
                      value={createUsername}
                      onChange={(e) => setCreateUsername(e.target.value)}
                      placeholder="Automático se vazio"
                      className="input-field py-2.5 text-sm font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                      Senha (opcional)
                    </label>
                    <input
                      type="text"
                      value={createPassword}
                      onChange={(e) => setCreatePassword(e.target.value)}
                      placeholder="Automática se vazia"
                      className="input-field py-2.5 text-sm font-mono"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                      Conexões (telas)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={createConnections}
                      onChange={(e) => setCreateConnections(e.target.value)}
                      className="input-field py-2.5 text-sm font-mono"
                    />
                  </div>
                  {createMode === 'trial' ? (
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                        Horas do teste (opcional)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={72}
                        value={createTrialHours}
                        onChange={(e) => setCreateTrialHours(e.target.value)}
                        placeholder="Padrão do pacote"
                        className="input-field py-2.5 text-sm font-mono"
                      />
                    </div>
                  ) : (
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                        WhatsApp (opcional)
                      </label>
                      <input
                        type="text"
                        value={createWhatsapp}
                        onChange={(e) => setCreateWhatsapp(e.target.value)}
                        placeholder="Ex: 5511999999999"
                        className="input-field py-2.5 text-sm font-mono"
                      />
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                      Nome do cliente (opcional)
                    </label>
                    <input
                      type="text"
                      value={createName}
                      onChange={(e) => setCreateName(e.target.value)}
                      placeholder="Ex: João Silva"
                      className="input-field py-2.5 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                      Observação (opcional)
                    </label>
                    <input
                      type="text"
                      value={createNote}
                      onChange={(e) => setCreateNote(e.target.value)}
                      placeholder="Anotação interna"
                      className="input-field py-2.5 text-sm"
                    />
                  </div>
                </div>

                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setCreateOpen(false)}
                    className="btn-secondary flex-1 text-sm"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={creating}
                    className="btn-primary flex-1 text-sm flex items-center justify-center gap-2"
                  >
                    {creating && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>{createMode === 'trial' ? 'Gerar teste' : 'Criar conta'}</span>
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Modal: Renew / Convert Trial */}
      {renewTarget && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/80 backdrop-blur-xs p-4"
          onClick={() => setRenewTarget(null)}
        >
          <form
            onSubmit={handleRenewSubmit}
            className="surface-panel p-6 max-w-md w-full space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold text-white">
              {renewTarget.is_trial === 'YES' ? 'Ativar Teste como Pago' : 'Renovar Assinatura'}
            </h3>
            <p className="text-xs text-zinc-400">
              Cliente: <strong className="text-zinc-100 font-mono">{renewTarget.username}</strong>
              {renewTarget.is_trial === 'YES'
                ? ' · Selecione um pacote pago para converter o teste.'
                : ' · Créditos serão debitados conforme o pacote selecionado.'}
            </p>

            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1.5">Pacote pago</label>
              <select
                value={renewPackageId}
                onChange={(e) => setRenewPackageId(e.target.value)}
                className="input-field py-2.5 text-sm"
                required={renewTarget.is_trial === 'YES'}
              >
                {renewTarget.is_trial !== 'YES' && (
                  <option value="" className="bg-brand-elevated">
                    Manter pacote atual ({renewTarget.package || 'Padrão'})
                  </option>
                )}
                {paidPackagesForRenew.map((p) => (
                  <option key={p.id} value={p.id} className="bg-brand-elevated">
                    {p.name} ({formatDurationUnit(p.duration, p.duration_in)} · {p.credits} cr)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1.5">Conexões</label>
              <input
                type="number"
                min={1}
                max={10}
                value={renewConnections}
                onChange={(e) => setRenewConnections(e.target.value)}
                className="input-field py-2.5 text-sm font-mono"
              />
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setRenewTarget(null)}
                className="btn-secondary flex-1 text-sm"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={actionBusy}
                className="btn-primary flex-1 text-sm flex items-center justify-center gap-2"
              >
                {actionBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Confirmar renovação</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Courtesy Days */}
      {courtesyTarget && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/80 backdrop-blur-xs p-4"
          onClick={() => setCourtesyTarget(null)}
        >
          <form
            onSubmit={handleCourtesySubmit}
            className="surface-panel p-6 max-w-sm w-full space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold text-white">Adicionar Dias de Cortesia</h3>
            <p className="text-xs text-zinc-400">
              Cliente: <strong className="text-zinc-100 font-mono">{courtesyTarget.username}</strong>
            </p>
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                Quantidade de dias (1 a 365)
              </label>
              <input
                type="number"
                min={1}
                max={365}
                value={courtesyDays}
                onChange={(e) => setCourtesyDays(e.target.value)}
                className="input-field py-2.5 text-sm font-mono"
                required
              />
            </div>
            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setCourtesyTarget(null)}
                className="btn-secondary flex-1 text-sm"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={actionBusy}
                className="btn-primary flex-1 text-sm flex items-center justify-center gap-2"
              >
                {actionBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Aplicar cortesia</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Edit Package / Connections */}
      {editPlanTarget && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/80 backdrop-blur-xs p-4"
          onClick={() => setEditPlanTarget(null)}
        >
          <form
            onSubmit={handleEditPlanSubmit}
            className="surface-panel p-6 max-w-md w-full space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold text-white">Alterar Pacote e Conexões</h3>
            <p className="text-xs text-zinc-400">
              Cliente: <strong className="text-zinc-100 font-mono">{editPlanTarget.username}</strong>
            </p>
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1.5">Pacote</label>
              <select
                value={editPlanPackageId}
                onChange={(e) => setEditPlanPackageId(e.target.value)}
                className="input-field py-2.5 text-sm"
              >
                {packagesForEditPlan.map((p) => (
                  <option key={p.id} value={p.id} className="bg-brand-elevated">
                    {p.name} ({p.is_trial === 'YES' ? 'Trial' : `${p.credits} cr`})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1.5">Conexões</label>
              <input
                type="number"
                min={1}
                max={10}
                value={editPlanConnections}
                onChange={(e) => setEditPlanConnections(e.target.value)}
                className="input-field py-2.5 text-sm font-mono"
              />
            </div>
            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setEditPlanTarget(null)}
                className="btn-secondary flex-1 text-sm"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={actionBusy}
                className="btn-primary flex-1 text-sm flex items-center justify-center gap-2"
              >
                {actionBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Salvar alterações</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Confirm Delete Customer */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/80 backdrop-blur-xs p-4"
          onClick={() => setDeleteTarget(null)}
        >
          <div
            className="surface-panel p-6 max-w-sm w-full"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold text-white mb-2">Excluir cliente no Sigma?</h3>
            <p className="text-sm text-zinc-400 mb-6">
              A conta <strong className="text-zinc-100 font-mono">{deleteTarget.username}</strong>{' '}
              será removida do painel Sigma.
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="btn-secondary flex-1 text-sm"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={actionBusy}
                onClick={handleDeleteCustomer}
                className="flex-1 py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-500 text-white font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                {actionBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Excluir</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
