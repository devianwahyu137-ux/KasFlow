import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  Sparkles,
  Wallet,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { isSupabaseConfigured } from '../lib/supabase';

function translateAuthError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes('invalid login credentials')) {
    return 'Email atau kata sandi tidak cocok dengan akun di Supabase.';
  }
  if (lower.includes('unable to validate email')) {
    return 'Format email tidak valid.';
  }
  if (lower.includes('email not confirmed')) {
    return 'Pendaftaran berhasil, namun konfirmasi email di Supabase masih aktif.';
  }
  return message;
}

export function AuthPage() {
  const { signIn, createFreshLocalSession, autoLoginError, confirmEmailRequired } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authAction, setAuthAction] = useState<'signin' | 'local' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const visibleError = errorMsg ?? (autoLoginError ? translateAuthError(autoLoginError) : null);
  const busy = authAction !== null;

  async function handleManualSignIn(e: FormEvent) {
    e.preventDefault();
    if (!isSupabaseConfigured) return;

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setErrorMsg('Masukkan email dan kata sandi akun Anda.');
      return;
    }

    setAuthAction('signin');
    setErrorMsg(null);
    const error = await signIn(trimmedEmail, password);
    if (error) setErrorMsg(translateAuthError(error.message));
    setAuthAction(null);
  }

  async function handleAutoRescue() {
    if (!isSupabaseConfigured) return;
    setAuthAction('local');
    setErrorMsg(null);
    const err = await createFreshLocalSession();
    if (err) {
      setErrorMsg(translateAuthError(err));
    }
    setAuthAction(null);
  }

  return (
    <div className="max-w-md mx-auto min-h-screen bg-app md:border-x border-hairline px-5 py-8 flex flex-col justify-between">
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-surface border border-hairline shadow-card flex items-center justify-center text-income">
            <Wallet className="w-5 h-5" strokeWidth={1.75} aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight text-primary">KasFlow</h1>
            <p className="text-xs text-muted">Catatan keuangan harian tanpa ribet</p>
          </div>
        </div>

        {!isSupabaseConfigured && (
          <div className="rounded-2xl bg-transfer/12 border border-transfer/30 p-4 space-y-1.5">
            <p className="text-xs font-semibold text-transfer">Konfigurasi Supabase Diperlukan</p>
            <p className="text-xs text-secondary leading-relaxed">
              Salin <code className="text-primary font-mono">.env.example</code> menjadi{' '}
              <code className="text-primary font-mono">.env</code>, lalu isi{' '}
              <code className="text-primary font-mono">VITE_SUPABASE_URL</code> dan{' '}
              <code className="text-primary font-mono">VITE_SUPABASE_ANON_KEY</code>.
            </p>
          </div>
        )}

        <div className="rounded-2xl bg-surface border border-hairline shadow-card p-5 space-y-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-primary">Masuk dengan Akun Terdaftar</h2>
            <p className="text-xs text-muted">
              Masuk memakai email yang sudah tertaut untuk menyinkronkan data lintas perangkat.
            </p>
          </div>

          {confirmEmailRequired && (
            <div
              role="status"
              className="rounded-xl bg-transfer/12 border border-transfer/30 p-3 text-xs text-transfer leading-relaxed"
            >
              Matikan opsi <span className="font-semibold">&quot;Confirm email&quot;</span> di
              Supabase Dashboard → Authentication → Providers → Email agar login otomatis langsung
              aktif.
            </div>
          )}

          {visibleError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl bg-expense/12 border border-expense/30 p-3 text-xs text-expense"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{visibleError}</span>
            </div>
          )}

          <form onSubmit={(e) => void handleManualSignIn(e)} className="space-y-3">
            <div className="relative">
              <Mail
                className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                id="auth-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="nama@email.com"
                aria-label="Alamat Email"
                className="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl bg-surface-alt border border-hairline text-sm text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
              />
            </div>

            <div className="relative">
              <Lock
                className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Kata sandi"
                aria-label="Kata Sandi"
                className="w-full min-h-[44px] pl-10 pr-12 rounded-xl bg-surface-alt border border-hairline text-sm text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
                className="min-h-[44px] min-w-[44px] absolute right-0 top-1/2 -translate-y-1/2 flex items-center justify-center text-muted hover:text-primary cursor-pointer"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            <button
              type="submit"
              disabled={busy || !isSupabaseConfigured}
              className="w-full min-h-[48px] rounded-xl bg-income text-white dark:text-[#09090B] text-sm font-semibold flex items-center justify-center gap-2 transition-all duration-150 active:scale-[0.97] hover:opacity-90 disabled:opacity-50 disabled:pointer-events-none cursor-pointer"
            >
              {authAction === 'signin' && (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              )}
              <span>
                {authAction === 'signin' ? 'Memverifikasi akun...' : 'Masuk dengan Akun Terdaftar'}
              </span>
            </button>
          </form>

          <div className="flex items-center gap-3 pt-1">
            <div className="h-px flex-1 bg-hairline" />
            <span className="text-[11px] font-medium text-muted">atau</span>
            <div className="h-px flex-1 bg-hairline" />
          </div>

          <div className="space-y-2">
            <button
              type="button"
              onClick={() => void handleAutoRescue()}
              disabled={busy || !isSupabaseConfigured}
              className="w-full min-h-[44px] rounded-xl bg-surface-alt border border-hairline text-primary text-xs font-semibold flex items-center justify-center gap-2 transition-all duration-150 active:scale-[0.97] hover:bg-pill disabled:opacity-50 disabled:pointer-events-none cursor-pointer"
            >
              {authAction === 'local' ? (
                <Loader2 className="w-4 h-4 animate-spin text-income" aria-hidden="true" />
              ) : (
                <Sparkles className="w-4 h-4 text-income" strokeWidth={2} aria-hidden="true" />
              )}
              <span>{authAction === 'local' ? 'Menyiapkan sesi...' : 'Buat Sesi Lokal Baru'}</span>
            </button>
            <p className="text-[11px] text-muted text-center leading-relaxed">
              Mulai cepat tanpa mendaftar email, dapat ditautkan ke email tetap kapan saja di menu
              Akun.
            </p>
          </div>
        </div>
      </div>

      <p className="text-center text-[11px] text-muted pt-6">
        KasFlow • Akses Personal &amp; Supabase RLS
      </p>
    </div>
  );
}
