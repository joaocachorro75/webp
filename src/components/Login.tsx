import React, { useState } from 'react';
import {
  User,
  Lock,
  Play,
  AlertCircle,
  Loader2,
  Eye,
  EyeOff,
  Clock,
  Copy,
  Check,
  X,
} from 'lucide-react';
import { Server, UserInfo } from '../types';
import { useAppConfig } from '../hooks/useAppConfig';

interface LoginProps {
  onLogin: (server: Server, user: string, pass: string, userInfo?: UserInfo) => void;
}

interface TrialResult {
  username: string;
  password: string | null;
  expires_at: string | null;
  package: string | null;
  server: Server | null;
  user_info?: UserInfo;
}

export default function Login({ onLogin }: LoginProps) {
  const config = useAppConfig();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // Self-service trial modal (only shown when enabled in /admin + SIGMA_API_TOKEN active)
  const [trialModalOpen, setTrialModalOpen] = useState(false);
  const [trialName, setTrialName] = useState('');
  const [trialWhatsapp, setTrialWhatsapp] = useState('');
  const [trialLoading, setTrialLoading] = useState(false);
  const [trialError, setTrialError] = useState('');
  const [trialResult, setTrialResult] = useState<TrialResult | null>(null);
  const [copiedTrial, setCopiedTrial] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const trimmedUser = username.trim();
    if (!trimmedUser || !password) {
      setError('Preencha seu usuário e senha para entrar.');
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
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        setError(data?.error || 'Usuário ou senha incorretos.');
        return;
      }

      onLogin(data.server, trimmedUser, password, data.user_info);
    } catch {
      setError('Não foi possível conectar. Verifique sua internet e tente novamente.');
    } finally {
      setLoading(false);
    }
  };

  const handleRequestTrial = async (e: React.FormEvent) => {
    e.preventDefault();
    setTrialError('');
    setTrialLoading(true);
    try {
      const res = await fetch('/api/trial/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trialName.trim() || undefined,
          whatsapp: trialWhatsapp.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setTrialError(data?.error || 'Não foi possível gerar o teste agora.');
        return;
      }
      setTrialResult(data);
    } catch {
      setTrialError('Erro de conexão ao gerar teste. Tente novamente.');
    } finally {
      setTrialLoading(false);
    }
  };

  const handleCopyTrial = () => {
    if (!trialResult) return;
    const text = `Usuário: ${trialResult.username}\nSenha: ${trialResult.password || ''}`;
    navigator.clipboard?.writeText(text);
    setCopiedTrial(true);
    setTimeout(() => setCopiedTrial(false), 2000);
  };

  const handleEnterWithTrial = () => {
    if (!trialResult) return;
    if (trialResult.server && trialResult.password) {
      onLogin(trialResult.server, trialResult.username, trialResult.password, trialResult.user_info);
      return;
    }
    setUsername(trialResult.username);
    setPassword(trialResult.password || '');
    setTrialModalOpen(false);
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
      </header>

      {/* Main Centered Form */}
      <main className="relative z-10 flex-1 flex items-center justify-center py-8">
        <div className="w-full max-w-md">
          <div className="mb-8">
            <h1 className="text-3xl md:text-4xl font-bold tracking-tight text-white [text-wrap:balance]">
              Acesse sua programação
            </h1>
            <p className="text-sm md:text-base text-zinc-400 mt-2">
              Informe seu usuário e senha para assistir canais ao vivo, filmes e séries.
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
            </div>

            <button
              id="login-submit-button"
              type="submit"
              disabled={loading}
              className="btn-primary w-full min-h-[48px] flex items-center justify-center gap-2 text-sm md:text-base"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Entrando...</span>
                </>
              ) : (
                <span>Entrar</span>
              )}
            </button>

            {config.publicTrialEnabled && (
              <div className="pt-2 border-t border-white/[0.06]">
                <button
                  type="button"
                  onClick={() => {
                    setTrialError('');
                    setTrialResult(null);
                    setTrialModalOpen(true);
                  }}
                  className="btn-secondary w-full min-h-[44px] flex items-center justify-center gap-2 text-sm"
                >
                  <Clock className="w-4 h-4 text-brand-accent" />
                  <span>Gerar teste grátis</span>
                </button>
              </div>
            )}
          </form>
        </div>
      </main>

      <footer className="relative z-10 text-center py-2 text-xs text-zinc-500">
        Acesso restrito para assinantes autorizados · {config.appName}
      </footer>

      {/* Self-service Trial Modal */}
      {trialModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs p-4"
          onClick={() => setTrialModalOpen(false)}
        >
          <div
            className="surface-panel p-6 max-w-md w-full"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold text-white">
                {trialResult ? 'Seu teste está pronto' : 'Gerar teste grátis'}
              </h2>
              <button
                type="button"
                onClick={() => setTrialModalOpen(false)}
                className="p-1.5 text-zinc-400 hover:text-white rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {trialResult ? (
              <div className="space-y-4">
                <p className="text-xs text-zinc-400">
                  Guarde seu usuário e senha abaixo caso queira acessar em outro dispositivo.
                </p>

                <div className="p-4 rounded-xl bg-brand-elevated border border-white/[0.08] space-y-2 text-sm">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-zinc-400">Usuário</span>
                    <span className="font-mono font-semibold text-white">
                      {trialResult.username}
                    </span>
                  </div>
                  {trialResult.password && (
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-zinc-400">Senha</span>
                      <span className="font-mono font-semibold text-white">
                        {trialResult.password}
                      </span>
                    </div>
                  )}
                  {trialResult.expires_at && (
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-zinc-400">Validade</span>
                      <span className="font-mono tabular-nums text-xs text-zinc-300">
                        {new Date(trialResult.expires_at).toLocaleString('pt-BR')}
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex gap-2.5">
                  <button
                    type="button"
                    onClick={handleCopyTrial}
                    className="btn-secondary flex items-center justify-center gap-1.5 text-xs px-4"
                  >
                    {copiedTrial ? (
                      <Check className="w-4 h-4 text-emerald-400" />
                    ) : (
                      <Copy className="w-4 h-4" />
                    )}
                    <span>{copiedTrial ? 'Copiado' : 'Copiar'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleEnterWithTrial}
                    className="btn-primary flex-1 text-sm"
                  >
                    Entrar e assistir agora
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleRequestTrial} className="space-y-4">
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Gere um acesso temporário gratuito para testar os canais, filmes e séries agora
                  mesmo.
                </p>

                {trialError && (
                  <div
                    role="alert"
                    className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-red-300 text-xs flex items-start gap-2"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 text-red-400 mt-0.5" />
                    <span>{trialError}</span>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                    Seu nome (opcional)
                  </label>
                  <input
                    type="text"
                    value={trialName}
                    onChange={(e) => setTrialName(e.target.value)}
                    placeholder="Como prefere ser chamado"
                    className="input-field py-2.5 text-sm"
                    disabled={trialLoading}
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                    WhatsApp (opcional)
                  </label>
                  <input
                    type="tel"
                    value={trialWhatsapp}
                    onChange={(e) => setTrialWhatsapp(e.target.value)}
                    placeholder="(11) 99999-9999"
                    className="input-field py-2.5 text-sm"
                    disabled={trialLoading}
                  />
                </div>

                <button
                  type="submit"
                  disabled={trialLoading}
                  className="btn-primary w-full min-h-[46px] flex items-center justify-center gap-2 text-sm"
                >
                  {trialLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Gerando acesso...</span>
                    </>
                  ) : (
                    <span>Criar teste agora</span>
                  )}
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
