import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  Plus,
  Trash2,
  Server as ServerIcon,
  Shield,
  Users,
  Upload,
  Image as ImageIcon,
  Settings,
  Save,
  LogOut,
  ArrowLeft,
  RefreshCw,
  Pencil,
  Check,
  X,
  Wifi,
  AlertCircle,
  CheckCircle2,
  Loader2,
  KeyRound,
  Activity,
} from 'lucide-react';
import { AdminServer, AppConfig, OnlineUser } from '../types';
import SigmaAdminTab from './SigmaAdminTab';
import ServerMonitorTab from './ServerMonitorTab';

interface ToastMessage {
  id: number;
  type: 'success' | 'error';
  text: string;
}

interface ConfirmState {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => Promise<void> | void;
}

interface TestResult {
  loading: boolean;
  reachable?: boolean;
  latencyMs?: number;
  status?: number;
  error?: string;
}

export default function Admin() {
  const [authStatus, setAuthStatus] = useState<'loading' | 'setup' | 'login' | 'authenticated'>(
    'loading'
  );
  const [authSource, setAuthSource] = useState<'env' | 'claimed' | 'none'>('none');
  const [token, setToken] = useState<string>('');
  const [passwordInput, setPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [activeSection, setActiveSection] = useState<'general' | 'monitor' | 'sigma'>('general');

  const [servers, setServers] = useState<AdminServer[]>([]);
  const [onlineUsers, setOnlineUsers] = useState<OnlineUser[]>([]);
  const [config, setConfig] = useState<AppConfig>({
    appName: 'WebTV',
    logoUrl: null,
    faviconUrl: null,
  });

  // Add server form
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [addingServer, setAddingServer] = useState(false);

  // Edit server inline
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Server connection test results
  const [testResults, setTestResults] = useState<Record<number, TestResult>>({});

  // Config loading & uploads
  const [configLoading, setConfigLoading] = useState(false);
  const [refreshingUsers, setRefreshingUsers] = useState(false);

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmState | null>(null);

  const logoInputRef = useRef<HTMLInputElement>(null);
  const faviconInputRef = useRef<HTMLInputElement>(null);

  const showToast = useCallback((type: 'success' | 'error', text: string) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, type, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const authHeaders = useCallback(
    (extra: Record<string, string> = {}) => ({
      Authorization: `Bearer ${token}`,
      ...extra,
    }),
    [token]
  );

  const handleUnauthorized = useCallback(() => {
    setToken('');
    setAuthStatus('login');
    setAuthError('Sessão expirada. Faça login novamente.');
  }, []);

  // Check admin auth setup status on mount
  useEffect(() => {
    fetch('/api/admin/auth/status')
      .then((res) => res.json())
      .then((data) => {
        setAuthSource(data.source || 'none');
        setAuthStatus(data.configured ? 'login' : 'setup');
      })
      .catch(() => {
        setAuthStatus('login');
      });
  }, []);

  const fetchServers = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch('/api/admin/servers', { headers: authHeaders() });
      if (res.status === 401) return handleUnauthorized();
      if (res.ok) {
        const data = await res.json();
        setServers(Array.isArray(data) ? data : []);
      }
    } catch {
      showToast('error', 'Erro ao carregar servidores.');
    }
  }, [token, authHeaders, handleUnauthorized, showToast]);

  const fetchConfig = useCallback(async () => {
    try {
      const res = await fetch('/api/config');
      if (res.ok) {
        const data = await res.json();
        setConfig(data);
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchOnlineUsers = useCallback(
    async (manual = false) => {
      if (!token) return;
      if (manual) setRefreshingUsers(true);
      try {
        const res = await fetch('/api/sessions', { headers: authHeaders() });
        if (res.status === 401) return handleUnauthorized();
        if (res.ok) {
          const data = await res.json();
          setOnlineUsers(Array.isArray(data) ? data : []);
        }
      } catch {
        // ignore transient polling error
      } finally {
        if (manual) setRefreshingUsers(false);
      }
    },
    [token, authHeaders, handleUnauthorized]
  );

  // Load dashboard data once authenticated
  useEffect(() => {
    if (authStatus !== 'authenticated' || !token) return;
    fetchServers();
    fetchConfig();
    fetchOnlineUsers();
    const interval = setInterval(() => fetchOnlineUsers(false), 10_000);
    return () => clearInterval(interval);
  }, [authStatus, token, fetchServers, fetchConfig, fetchOnlineUsers]);

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');

    if (passwordInput.trim().length < 6) {
      setAuthError('A senha deve ter pelo menos 6 caracteres.');
      return;
    }
    if (passwordInput !== confirmPasswordInput) {
      setAuthError('As senhas não coincidem.');
      return;
    }

    setAuthSubmitting(true);
    try {
      const res = await fetch('/api/admin/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passwordInput }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data?.error || 'Não foi possível criar a senha.');
        return;
      }
      setToken(data.token);
      setAuthSource('claimed');
      setAuthStatus('authenticated');
      setPasswordInput('');
      setConfirmPasswordInput('');
      showToast('success', 'Senha de administrador configurada.');
    } catch {
      setAuthError('Erro de conexão com o servidor.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setAuthSubmitting(true);

    try {
      const res = await fetch('/api/admin/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passwordInput }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data?.error || 'Senha incorreta.');
        return;
      }
      setToken(data.token);
      setAuthStatus('authenticated');
      setPasswordInput('');
    } catch {
      setAuthError('Erro ao conectar ao servidor.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleAdminLogout = async () => {
    if (token) {
      await fetch('/api/admin/auth/logout', {
        method: 'POST',
        headers: authHeaders(),
      }).catch(() => {});
    }
    setToken('');
    setAuthStatus('login');
  };

  const handleAddServer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !url.trim()) return;

    setAddingServer(true);
    try {
      const res = await fetch('/api/admin/servers', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ name: name.trim(), url: url.trim() }),
      });
      const data = await res.json();
      if (res.status === 401) return handleUnauthorized();
      if (!res.ok) {
        showToast('error', data?.error || 'Erro ao adicionar servidor.');
        return;
      }
      setName('');
      setUrl('');
      await fetchServers();
      showToast('success', `Servidor "${data.name}" adicionado.`);
    } catch {
      showToast('error', 'Erro de conexão ao adicionar servidor.');
    } finally {
      setAddingServer(false);
    }
  };

  const startEditServer = (srv: AdminServer) => {
    setEditingId(srv.id);
    setEditName(srv.name);
    setEditUrl(srv.url);
  };

  const handleSaveEditServer = async (id: number) => {
    if (!editName.trim() || !editUrl.trim()) return;
    setSavingEdit(true);
    try {
      const res = await fetch(`/api/admin/servers/${id}`, {
        method: 'PUT',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ name: editName.trim(), url: editUrl.trim() }),
      });
      const data = await res.json();
      if (res.status === 401) return handleUnauthorized();
      if (!res.ok) {
        showToast('error', data?.error || 'Erro ao atualizar servidor.');
        return;
      }
      setEditingId(null);
      await fetchServers();
      showToast('success', 'Servidor atualizado.');
    } catch {
      showToast('error', 'Erro ao atualizar servidor.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteServer = (srv: AdminServer) => {
    setConfirmDialog({
      title: 'Remover servidor?',
      message: `O servidor "${srv.name}" será removido imediatamente e deixará de aceitar novos logins.`,
      confirmLabel: 'Remover',
      onConfirm: async () => {
        const res = await fetch(`/api/admin/servers/${srv.id}`, {
          method: 'DELETE',
          headers: authHeaders(),
        });
        if (res.status === 401) return handleUnauthorized();
        if (res.ok) {
          await fetchServers();
          showToast('success', `Servidor "${srv.name}" removido.`);
        } else {
          showToast('error', 'Erro ao remover servidor.');
        }
      },
    });
  };

  const handleTestServer = async (id: number) => {
    setTestResults((prev) => ({ ...prev, [id]: { loading: true } }));
    try {
      const res = await fetch(`/api/admin/servers/${id}/test`, {
        method: 'POST',
        headers: authHeaders(),
      });
      if (res.status === 401) return handleUnauthorized();
      const data = await res.json();
      setTestResults((prev) => ({
        ...prev,
        [id]: {
          loading: false,
          reachable: Boolean(data.reachable),
          latencyMs: data.latencyMs,
          status: data.status,
          error: data.error,
        },
      }));
    } catch {
      setTestResults((prev) => ({
        ...prev,
        [id]: { loading: false, reachable: false, error: 'Erro na requisição' },
      }));
    }
  };

  const handleKickSession = (session: OnlineUser) => {
    setConfirmDialog({
      title: 'Remover sessão da lista?',
      message: `Isso encerrará o registro de sessão ativa de "${session.user}".`,
      confirmLabel: 'Encerrar',
      onConfirm: async () => {
        const res = await fetch(`/api/admin/sessions/${encodeURIComponent(session.id)}`, {
          method: 'DELETE',
          headers: authHeaders(),
        });
        if (res.status === 401) return handleUnauthorized();
        if (res.ok) {
          await fetchOnlineUsers();
          showToast('success', 'Sessão encerrada.');
        }
      },
    });
  };

  const handleSaveAppName = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config.appName.trim()) return;
    setConfigLoading(true);
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ appName: config.appName.trim() }),
      });
      const data = await res.json();
      if (res.status === 401) return handleUnauthorized();
      if (res.ok) {
        setConfig(data);
        showToast('success', 'Nome do aplicativo atualizado.');
      } else {
        showToast('error', data?.error || 'Erro ao salvar nome.');
      }
    } catch {
      showToast('error', 'Erro de conexão.');
    } finally {
      setConfigLoading(false);
    }
  };

  const handleUploadAsset = async (
    kind: 'logo' | 'favicon',
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const formData = new FormData();
    formData.append(kind, file);

    setConfigLoading(true);
    try {
      const res = await fetch(`/api/config/${kind}`, {
        method: 'POST',
        headers: authHeaders(),
        body: formData,
      });
      const data = await res.json();
      if (res.status === 401) return handleUnauthorized();
      if (res.ok) {
        setConfig((prev) => ({
          ...prev,
          ...(kind === 'logo' ? { logoUrl: data.logoUrl } : { faviconUrl: data.faviconUrl }),
        }));
        showToast('success', kind === 'logo' ? 'Logo atualizada.' : 'Favicon atualizado.');
      } else {
        showToast('error', data?.error || 'Erro ao enviar arquivo.');
      }
    } catch {
      showToast('error', 'Erro ao enviar arquivo.');
    } finally {
      setConfigLoading(false);
      if (kind === 'logo' && logoInputRef.current) logoInputRef.current.value = '';
      if (kind === 'favicon' && faviconInputRef.current) faviconInputRef.current.value = '';
    }
  };

  const handleRemoveAsset = async (kind: 'logo' | 'favicon') => {
    setConfigLoading(true);
    try {
      const res = await fetch(`/api/config/${kind}`, {
        method: 'DELETE',
        headers: authHeaders(),
      });
      if (res.status === 401) return handleUnauthorized();
      if (res.ok) {
        setConfig((prev) => ({
          ...prev,
          ...(kind === 'logo' ? { logoUrl: null } : { faviconUrl: null }),
        }));
        showToast('success', kind === 'logo' ? 'Logo removida.' : 'Favicon removido.');
      }
    } catch {
      showToast('error', 'Erro ao remover imagem.');
    } finally {
      setConfigLoading(false);
    }
  };

  const formatDuration = (seconds: number) => {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
    if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
    return `${s}s`;
  };

  // Loading auth status
  if (authStatus === 'loading') {
    return (
      <div className="min-h-screen bg-brand-bg flex items-center justify-center">
        <Loader2 className="w-8 h-8 text-brand-accent animate-spin" />
      </div>
    );
  }

  // First-run setup or Admin Login screen
  if (authStatus === 'setup' || authStatus === 'login') {
    const isSetup = authStatus === 'setup';
    return (
      <div className="min-h-screen bg-brand-bg flex flex-col justify-between p-4 sm:p-6 md:p-10">
        <header className="w-full max-w-5xl mx-auto flex items-center justify-between py-2">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-sm text-zinc-400 hover:text-white transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Voltar ao Player</span>
          </Link>
        </header>

        <main className="flex-1 flex items-center justify-center py-8">
          <div className="surface-panel p-6 md:p-8 w-full max-w-md">
            <div className="flex items-center gap-3 mb-2">
              <div className="w-10 h-10 rounded-xl bg-brand-accent/15 border border-brand-accent/25 flex items-center justify-center text-brand-accent">
                <Shield className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-xl font-bold text-white">
                  {isSetup ? 'Configuração Inicial' : 'Painel Administrativo'}
                </h1>
                <p className="text-xs text-zinc-400">
                  {isSetup
                    ? 'Defina a senha de acesso do administrador'
                    : 'Digite sua senha para gerenciar servidores'}
                </p>
              </div>
            </div>

            {isSetup && (
              <p className="text-xs text-zinc-400 leading-relaxed mt-4 mb-5 p-3 rounded-xl bg-brand-elevated border border-white/[0.06]">
                A variável <code className="font-mono text-zinc-200">ADMIN_PASSWORD</code> não está
                definida no ambiente. Crie uma senha agora (salva com segurança em{' '}
                <code className="font-mono text-zinc-200">/data</code>) ou configure{' '}
                <code className="font-mono text-zinc-200">ADMIN_PASSWORD</code> no EasyPanel.
              </p>
            )}

            {authError && (
              <div
                role="alert"
                className="mt-4 mb-4 p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-red-300 text-xs flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0 text-red-400 mt-0.5" />
                <span>{authError}</span>
              </div>
            )}

            <form
              id="admin-login-form"
              onSubmit={isSetup ? handleSetupSubmit : handleLoginSubmit}
              className="space-y-4 mt-5"
            >
              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                  {isSetup ? 'Nova senha de administrador' : 'Senha do administrador'}
                </label>
                <input
                  id="admin-password-input"
                  type="password"
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder={isSetup ? 'Mínimo de 6 caracteres' : 'Digite a senha'}
                  className="input-field"
                  required
                  autoFocus
                  disabled={authSubmitting}
                />
              </div>

              {isSetup && (
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                    Confirmar senha
                  </label>
                  <input
                    type="password"
                    value={confirmPasswordInput}
                    onChange={(e) => setConfirmPasswordInput(e.target.value)}
                    placeholder="Repita a senha"
                    className="input-field"
                    required
                    disabled={authSubmitting}
                  />
                </div>
              )}

              <button
                id="admin-login-submit"
                type="submit"
                disabled={authSubmitting}
                className="btn-primary w-full min-h-[46px] flex items-center justify-center gap-2 text-sm"
              >
                {authSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{isSetup ? 'Criar senha e acessar' : 'Acessar painel'}</span>
              </button>
            </form>
          </div>
        </main>

        <div className="h-6" />
      </div>
    );
  }

  // Authenticated Super Admin Dashboard
  return (
    <div className="min-h-screen bg-brand-bg text-zinc-100">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-brand-bg/95 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 md:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Shield className="w-5 h-5 text-brand-accent shrink-0" />
            <h1 className="text-base md:text-lg font-bold tracking-tight text-white whitespace-nowrap truncate">
              Painel Administrativo
            </h1>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <Link
              to="/"
              className="btn-secondary py-2 px-3.5 text-xs flex items-center gap-1.5"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Player</span>
            </Link>
            <button
              type="button"
              onClick={handleAdminLogout}
              className="py-2 px-3.5 rounded-xl bg-white/[0.05] hover:bg-red-500/15 text-zinc-300 hover:text-red-400 text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sair</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 md:px-8 py-6 md:py-8 space-y-6">
        {/* Section Switcher */}
        <div
          role="tablist"
          aria-label="Seções do painel administrativo"
          className="inline-flex flex-wrap items-center p-1 rounded-xl bg-brand-surface border border-white/[0.08]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeSection === 'general'}
            onClick={() => setActiveSection('general')}
            className={`px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
              activeSection === 'general'
                ? 'bg-brand-accent text-white shadow-sm'
                : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            <ServerIcon className="w-4 h-4 shrink-0" />
            <span>Geral &amp; Servidores</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSection === 'monitor'}
            onClick={() => setActiveSection('monitor')}
            className={`px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
              activeSection === 'monitor'
                ? 'bg-brand-accent text-white shadow-sm'
                : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            <Activity className="w-4 h-4 shrink-0" />
            <span>Monitoramento</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSection === 'sigma'}
            onClick={() => setActiveSection('sigma')}
            className={`px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
              activeSection === 'sigma'
                ? 'bg-brand-accent text-white shadow-sm'
                : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            <KeyRound className="w-4 h-4 shrink-0" />
            <span>Revenda Sigma</span>
          </button>
        </div>

        {activeSection === 'sigma' ? (
          <SigmaAdminTab
            token={token}
            onUnauthorized={handleUnauthorized}
            showToast={showToast}
          />
        ) : activeSection === 'monitor' ? (
          <ServerMonitorTab
            token={token}
            onUnauthorized={handleUnauthorized}
            showToast={showToast}
          />
        ) : (
          <>
        {/* Summary Metrics Row */}
        <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="surface-panel p-5">
            <p className="text-xs font-medium text-zinc-400">Usuários online agora</p>
            <p className="text-2xl font-bold text-white font-mono tabular-nums mt-1.5">
              {onlineUsers.length}
            </p>
            <p className="text-xs text-zinc-500 mt-1">Atualização automática a cada 10s</p>
          </div>
          <div className="surface-panel p-5">
            <p className="text-xs font-medium text-zinc-400">Servidores configurados</p>
            <p className="text-2xl font-bold text-white font-mono tabular-nums mt-1.5">
              {servers.length}
            </p>
            <p className="text-xs text-zinc-500 mt-1">Detecção automática ativa no login</p>
          </div>
          <div className="surface-panel p-5">
            <p className="text-xs font-medium text-zinc-400">Autenticação Admin</p>
            <p className="text-lg font-semibold text-white mt-2 truncate">
              {authSource === 'env' ? 'Variável de ambiente' : 'Senha salva em /data'}
            </p>
            <p className="text-xs text-zinc-500 mt-1">
              {authSource === 'env'
                ? 'Controlada via ADMIN_PASSWORD'
                : 'Pode ser sobrescrita via ADMIN_PASSWORD'}
            </p>
          </div>
        </section>

        {/* Branding & App Config */}
        <section className="surface-panel p-5 md:p-6">
          <div className="flex items-center gap-2.5 mb-5">
            <Settings className="w-4 h-4 text-brand-accent" />
            <h2 className="text-base font-semibold text-white">Identidade do Aplicativo</h2>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* App Name */}
            <form onSubmit={handleSaveAppName}>
              <label className="block text-xs font-medium text-zinc-400 mb-2">
                Nome exibido no app e PWA
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={config.appName}
                  onChange={(e) => setConfig((prev) => ({ ...prev, appName: e.target.value }))}
                  placeholder="WebTV"
                  maxLength={60}
                  className="input-field py-2.5 text-sm flex-1"
                />
                <button
                  type="submit"
                  disabled={configLoading}
                  title="Salvar nome"
                  className="btn-primary px-4 flex items-center gap-1.5 text-sm"
                >
                  <Save className="w-4 h-4" />
                  <span className="hidden sm:inline">Salvar</span>
                </button>
              </div>
            </form>

            {/* Logo Upload */}
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-2">
                Logo (PNG, JPG, WEBP)
              </label>
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-xl bg-brand-elevated border border-white/[0.08] flex items-center justify-center overflow-hidden shrink-0">
                  {config.logoUrl ? (
                    <img
                      src={config.logoUrl}
                      alt="Logo"
                      className="w-full h-full object-contain p-1.5"
                    />
                  ) : (
                    <ImageIcon className="w-5 h-5 text-zinc-600" />
                  )}
                </div>
                <input
                  ref={logoInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={(e) => handleUploadAsset('logo', e)}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => logoInputRef.current?.click()}
                  disabled={configLoading}
                  className="btn-secondary py-2 px-3.5 text-xs flex items-center gap-1.5"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{config.logoUrl ? 'Trocar' : 'Enviar'}</span>
                </button>
                {config.logoUrl && (
                  <button
                    type="button"
                    onClick={() => handleRemoveAsset('logo')}
                    disabled={configLoading}
                    className="p-2 text-zinc-400 hover:text-red-400 rounded-lg transition-colors cursor-pointer"
                    title="Remover logo"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {/* Favicon Upload */}
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-2">
                Favicon (PNG, ICO, WEBP)
              </label>
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-xl bg-brand-elevated border border-white/[0.08] flex items-center justify-center overflow-hidden shrink-0">
                  {config.faviconUrl ? (
                    <img
                      src={config.faviconUrl}
                      alt="Favicon"
                      className="w-full h-full object-contain p-1.5"
                    />
                  ) : (
                    <ImageIcon className="w-5 h-5 text-zinc-600" />
                  )}
                </div>
                <input
                  ref={faviconInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/x-icon,.ico"
                  onChange={(e) => handleUploadAsset('favicon', e)}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => faviconInputRef.current?.click()}
                  disabled={configLoading}
                  className="btn-secondary py-2 px-3.5 text-xs flex items-center gap-1.5"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{config.faviconUrl ? 'Trocar' : 'Enviar'}</span>
                </button>
                {config.faviconUrl && (
                  <button
                    type="button"
                    onClick={() => handleRemoveAsset('favicon')}
                    disabled={configLoading}
                    className="p-2 text-zinc-400 hover:text-red-400 rounded-lg transition-colors cursor-pointer"
                    title="Remover favicon"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Servers Management */}
        <section className="surface-panel p-5 md:p-6 space-y-6">
          <div className="flex items-center gap-2.5">
            <ServerIcon className="w-4 h-4 text-brand-accent" />
            <h2 className="text-base font-semibold text-white">Servidores Xtream Codes</h2>
          </div>

          {/* Add Server Form */}
          <form
            id="add-server-form"
            onSubmit={handleAddServer}
            className="grid grid-cols-1 md:grid-cols-[1fr_1.4fr_auto] gap-3 items-end pb-6 border-b border-white/[0.08]"
          >
            <div>
              <label htmlFor="server-name-input" className="block text-xs font-medium text-zinc-400 mb-1.5">
                Nome de exibição
              </label>
              <input
                id="server-name-input"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex: Servidor Principal"
                className="input-field py-2.5 text-sm"
                required
              />
            </div>

            <div>
              <label htmlFor="server-url-input" className="block text-xs font-medium text-zinc-400 mb-1.5">
                URL (DNS do painel)
              </label>
              <input
                id="server-url-input"
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="http://dns.seudominio.com:8080"
                className="input-field py-2.5 text-sm font-mono"
                required
              />
            </div>

            <button
              id="add-server-submit"
              type="submit"
              disabled={addingServer}
              className="btn-primary py-2.5 px-5 text-sm flex items-center justify-center gap-1.5 min-h-[44px]"
            >
              {addingServer ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Plus className="w-4 h-4" />
              )}
              <span>Adicionar</span>
            </button>
          </form>

          {/* Servers List */}
          {servers.length === 0 ? (
            <p className="text-sm text-zinc-500 text-center py-6">
              Nenhum servidor cadastrado. Adicione a URL DNS do seu painel Xtream acima.
            </p>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {servers.map((srv) => {
                const isEditing = editingId === srv.id;
                const test = testResults[srv.id];

                return (
                  <div
                    key={srv.id}
                    className="py-4 first:pt-0 last:pb-0 flex flex-col md:flex-row md:items-center justify-between gap-4"
                  >
                    {isEditing ? (
                      <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <input
                          type="text"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="input-field py-2 text-sm"
                          placeholder="Nome"
                        />
                        <input
                          type="url"
                          value={editUrl}
                          onChange={(e) => setEditUrl(e.target.value)}
                          className="input-field py-2 text-sm font-mono"
                          placeholder="URL"
                        />
                      </div>
                    ) : (
                      <div className="min-w-0">
                        <div className="flex items-center gap-2.5">
                          <h3 className="font-semibold text-sm text-white truncate">{srv.name}</h3>
                          <span className="text-xs font-mono text-zinc-500">#{srv.id}</span>
                        </div>
                        <p className="text-xs font-mono text-zinc-400 truncate mt-0.5">{srv.url}</p>
                        {test && !test.loading && (
                          <p
                            className={`text-xs mt-1 font-mono tabular-nums ${
                              test.reachable ? 'text-emerald-400' : 'text-red-400'
                            }`}
                          >
                            {test.reachable
                              ? `Online · HTTP ${test.status} · ${test.latencyMs}ms`
                              : `Indisponível · ${test.error || `HTTP ${test.status}`}`}
                          </p>
                        )}
                      </div>
                    )}

                    <div className="flex items-center gap-2 shrink-0">
                      {isEditing ? (
                        <>
                          <button
                            type="button"
                            onClick={() => handleSaveEditServer(srv.id)}
                            disabled={savingEdit}
                            className="btn-primary py-2 px-3 text-xs flex items-center gap-1"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>Salvar</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="btn-secondary py-2 px-3 text-xs flex items-center gap-1"
                          >
                            <X className="w-3.5 h-3.5" />
                            <span>Cancelar</span>
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => handleTestServer(srv.id)}
                            disabled={test?.loading}
                            className="btn-secondary py-2 px-3 text-xs flex items-center gap-1.5"
                          >
                            {test?.loading ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Wifi className="w-3.5 h-3.5" />
                            )}
                            <span>Testar</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => startEditServer(srv)}
                            title="Editar servidor"
                            className="p-2 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteServer(srv)}
                            title="Remover servidor"
                            className="p-2 rounded-lg text-zinc-400 hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Online Users Table */}
        <section className="surface-panel p-5 md:p-6">
          <div className="flex items-center justify-between gap-4 mb-5">
            <div className="flex items-center gap-2.5">
              <Users className="w-4 h-4 text-brand-accent" />
              <h2 className="text-base font-semibold text-white">Sessões Ativas</h2>
            </div>

            <button
              type="button"
              onClick={() => fetchOnlineUsers(true)}
              disabled={refreshingUsers}
              className="btn-secondary py-1.5 px-3 text-xs flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingUsers ? 'animate-spin' : ''}`} />
              <span>Atualizar</span>
            </button>
          </div>

          {onlineUsers.length === 0 ? (
            <p className="text-sm text-zinc-500 text-center py-6">
              Nenhum assinante conectado nos últimos 5 minutos.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-white/[0.08] text-left text-xs font-medium text-zinc-400">
                    <th className="pb-3 pr-4">Usuário</th>
                    <th className="pb-3 pr-4">Servidor</th>
                    <th className="pb-3 pr-4 hidden md:table-cell">Endereço IP</th>
                    <th className="pb-3 pr-4 text-right">Duração</th>
                    <th className="pb-3 pr-4">Status</th>
                    <th className="pb-3 text-right">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {onlineUsers.map((session) => (
                    <tr key={session.id} className="hover:bg-white/[0.02]">
                      <td className="py-3 pr-4 font-medium text-zinc-100">{session.user}</td>
                      <td className="py-3 pr-4 text-zinc-400">{session.serverName}</td>
                      <td className="py-3 pr-4 text-zinc-500 font-mono text-xs hidden md:table-cell">
                        {session.ipAddress || '—'}
                      </td>
                      <td className="py-3 pr-4 text-zinc-300 font-mono tabular-nums text-xs text-right">
                        {formatDuration(session.duration)}
                      </td>
                      <td className="py-3 pr-4 text-xs font-medium text-emerald-400">Ativo</td>
                      <td className="py-3 text-right">
                        <button
                          type="button"
                          onClick={() => handleKickSession(session)}
                          className="text-xs text-zinc-400 hover:text-red-400 transition-colors cursor-pointer"
                        >
                          Encerrar
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
          </>
        )}
      </main>

      {/* Toast Stack */}
      <div className="fixed bottom-4 right-4 z-[120] space-y-2 max-w-sm w-[calc(100%-2rem)] pointer-events-none">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-xl border text-sm shadow-2xl ${
              toast.type === 'success'
                ? 'bg-[#121916] border-emerald-500/30 text-emerald-200'
                : 'bg-[#1C1214] border-red-500/30 text-red-200'
            }`}
          >
            {toast.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
            )}
            <span>{toast.text}</span>
          </div>
        ))}
      </div>

      {/* Confirmation Modal */}
      {confirmDialog && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/80 backdrop-blur-xs p-4"
          onClick={() => setConfirmDialog(null)}
        >
          <div
            className="surface-panel p-6 max-w-sm w-full"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-semibold text-white mb-2">{confirmDialog.title}</h3>
            <p className="text-sm text-zinc-400 mb-6">{confirmDialog.message}</p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setConfirmDialog(null)}
                className="btn-secondary flex-1 text-sm"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={async () => {
                  const action = confirmDialog.onConfirm;
                  setConfirmDialog(null);
                  await action();
                }}
                className="flex-1 py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-500 text-white font-semibold text-sm transition-colors cursor-pointer"
              >
                {confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
