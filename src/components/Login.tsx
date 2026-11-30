import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import {
  User,
  Lock,
  Play,
  AlertCircle,
  Loader2,
  Eye,
  EyeOff,
  Server as ServerIcon,
  Settings,
} from 'lucide-react';
import { Server, UserInfo } from '../types';
import { useAppConfig } from '../hooks/useAppConfig';

interface LoginProps {
  onLogin: (server: Server, user: string, pass: string, userInfo?: UserInfo) => void;
}

export default function Login({ onLogin }: LoginProps) {
  const config = useAppConfig();
  const [servers, setServers] = useState<Server[]>([]);
  const [serversLoaded, setServersLoaded] = useState(false);
  const [selectedServerId, setSelectedServerId] = useState<string>('auto');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/servers')
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        if (!active) return;
        setServers(Array.isArray(data) ? data : []);
      })
      .catch(() => {
        if (!active) return;
        setServers([]);
      })
      .finally(() => {
        if (active) setServersLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const trimmedUser = username.trim();
    if (!trimmedUser || !password) {
      setError('Preencha seu usuário e senha para entrar.');
      return;
    }

    if (servers.length === 0) {
      setError('Nenhum servidor configurado. Configure ao menos um servidor no painel administrativo.');
      return;
    }

    setLoading(true);
    try {
      const res = await fetch('/api/xtream/detect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: trimmedUser,
          password,
          serverId: selectedServerId !== 'auto' ? Number(selectedServerId) : undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        setError(data?.error || 'Usuário ou senha incorretos, ou servidor indisponível.');
        return;
      }

      onLogin(data.server, trimmedUser, password, data.user_info);
    } catch {
      setError('Não foi possível conectar ao servidor. Verifique sua internet e tente novamente.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen min-h-[100dvh] bg-brand-bg flex flex-col justify-between p-4 sm:p-6 md:p-10 relative overflow-hidden">
      {/* Subtle architectural background glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_60%_40%_at_50%_0%,rgba(249,87,21,0.12),transparent_70%)]"
      />

      {/* Minimal Top Bar */}
      <header className="relative z-10 w-full max-w-6xl mx-auto flex items-center justify-between gap-4 py-2">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-brand-accent flex items-center justify-center shrink-0">
            {config.logoUrl ? (
              <img
                src={config.logoUrl}
                alt={config.appName}
                className="w-6 h-6 object-contain"
              />
            ) : (
              <Play className="w-4 h-4 text-white fill-current" />
            )}
          </div>
          <span className="text-base font-bold tracking-tight text-white whitespace-nowrap">
            {config.appName}
          </span>
        </div>

        <Link
          to="/admin"
          className="text-xs font-medium text-zinc-400 hover:text-zinc-100 transition-colors flex items-center gap-1.5 py-2 px-3 rounded-lg hover:bg-white/[0.04] whitespace-nowrap"
        >
          <Settings className="w-3.5 h-3.5" />
          <span>Painel Admin</span>
        </Link>
      </header>

      {/* Main Centered Split / Form */}
      <main className="relative z-10 flex-1 flex items-center justify-center py-8">
        <div className="w-full max-w-md">
          <div className="mb-8">
            <h1 className="text-3xl md:text-4xl font-bold tracking-tight text-white [text-wrap:balance]">
              Acesse sua programação
            </h1>
            <p className="text-sm md:text-base text-zinc-400 mt-2">
              Entre com suas credenciais Xtream para assistir canais ao vivo, filmes e séries.
            </p>
          </div>

          <form
            id="login-form"
            onSubmit={handleSubmit}
            className="surface-panel p-6 md:p-8 space-y-5"
          >
            {error && (
              <div
                id="login-error-message"
                role="alert"
                className="bg-red-500/10 border border-red-500/25 text-red-300 p-3.5 rounded-xl flex items-start gap-2.5 text-sm"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
                <span>{error}</span>
              </div>
            )}

            {serversLoaded && servers.length === 0 && (
              <div className="bg-amber-500/10 border border-amber-500/25 text-amber-200 p-3.5 rounded-xl text-sm space-y-2">
                <p className="font-medium">Nenhum servidor cadastrado ainda.</p>
                <p className="text-xs text-amber-200/80">
                  Acesse o painel administrativo para adicionar seu servidor Xtream Codes.
                </p>
                <Link
                  to="/admin"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-300 hover:text-white underline underline-offset-4"
                >
                  Configurar agora no /admin
                </Link>
              </div>
            )}

            <div className="space-y-4">
              <div>
                <label
                  htmlFor="username-input"
                  className="block text-xs font-medium text-zinc-400 mb-2"
                >
                  Usuário
                </label>
                <div className="relative">
                  <User className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500 pointer-events-none" />
                  <input
                    id="username-input"
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="Seu usuário"
                    className="input-field pl-10"
                    required
                    autoComplete="username"
                    disabled={loading}
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="password-input"
                  className="block text-xs font-medium text-zinc-400 mb-2"
                >
                  Senha
                </label>
                <div className="relative">
                  <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500 pointer-events-none" />
                  <input
                    id="password-input"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Sua senha"
                    className="input-field pl-10 pr-11"
                    required
                    autoComplete="current-password"
                    disabled={loading}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center text-zinc-400 hover:text-zinc-200 rounded-lg cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {servers.length > 1 && (
                <div>
                  <label
                    htmlFor="server-select"
                    className="block text-xs font-medium text-zinc-400 mb-2"
                  >
                    Servidor
                  </label>
                  <div className="relative">
                    <ServerIcon className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500 pointer-events-none" />
                    <select
                      id="server-select"
                      value={selectedServerId}
                      onChange={(e) => setSelectedServerId(e.target.value)}
                      disabled={loading}
                      className="input-field pl-10 appearance-none cursor-pointer"
                    >
                      <option value="auto" className="bg-brand-elevated">
                        Detectar automaticamente ({servers.length} servidores)
                      </option>
                      {servers.map((srv) => (
                        <option key={srv.id} value={String(srv.id)} className="bg-brand-elevated">
                          {srv.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>

            <button
              id="login-submit-button"
              type="submit"
              disabled={loading || (serversLoaded && servers.length === 0)}
              className="btn-primary w-full min-h-[48px] flex items-center justify-center gap-2 text-sm md:text-base"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Autenticando...</span>
                </>
              ) : (
                <span>Entrar</span>
              )}
            </button>

            {servers.length === 1 && (
              <p className="text-center text-xs text-zinc-500">
                Conectando ao servidor <span className="text-zinc-300">{servers[0].name}</span>
              </p>
            )}
          </form>
        </div>
      </main>

      <footer className="relative z-10 text-center py-2 text-xs text-zinc-500">
        Acesso restrito para assinantes autorizados · {config.appName}
      </footer>
    </div>
  );
}
