import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { Home, Moon, PieChart, Plus, Sparkles, Sun, User, Wallet } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { resolveDisplayName, usePreferences } from '../hooks/usePreferences';
import { useTheme } from '../hooks/useTheme';
import { AiCopilotDrawer } from './AiCopilotDrawer';
import { QuickTransactionModal } from './QuickTransactionModal';

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 11) return 'Selamat pagi';
  if (hour < 15) return 'Selamat siang';
  if (hour < 18) return 'Selamat sore';
  return 'Selamat malam';
}

const ROUTE_TITLES: Record<string, string> = {
  '/': 'Beranda',
  '/rekening': 'Rekening & Pocket',
  '/laporan': 'Laporan Keuangan',
  '/akun': 'Akun & Pengaturan',
};

const ALL_NAV_ITEMS = [
  { to: '/', label: 'Beranda', icon: Home, end: true },
  { to: '/rekening', label: 'Rekening', icon: Wallet, end: false },
  { to: '/laporan', label: 'Laporan', icon: PieChart, end: false },
  { to: '/akun', label: 'Akun', icon: User, end: false },
] as const;

export function Layout() {
  const { user } = useAuth();
  const { savedDisplayName } = usePreferences();
  const { resolvedTheme, toggleTheme } = useTheme();
  const { pathname } = useLocation();
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);

  // Desktop/iPad shortcuts: Cmd/Ctrl+K toggles Asisten AI; 'N' opens QuickTransactionModal outside inputs/dialogs.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setAiOpen((prev) => !prev);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key !== 'n' && e.key !== 'N') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      setQuickAddOpen(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const displayName = resolveDisplayName(user?.email, savedDisplayName);
  const pageTitle = ROUTE_TITLES[pathname] ?? 'KasFlow';
  const isHome = pathname === '/';

  return (
    <div className="max-w-md md:max-w-3xl lg:max-w-5xl mx-auto min-h-screen bg-app md:border-x border-hairline flex flex-col">
      <header className="sticky top-0 z-30 bg-app/90 backdrop-blur-md border-b border-hairline px-3 sm:px-4 md:px-5 lg:px-6 py-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0 shrink">
          <img
            src="/icon-192.png"
            alt="Logo KasFlow"
            className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl shadow-xs shrink-0 object-cover"
          />
          <div className="min-w-0">
            <h1 className="text-base sm:text-xl font-bold tracking-tight text-primary truncate">
              {pageTitle}
            </h1>
            {isHome && (
              <p className="text-[11px] sm:text-xs text-muted truncate">
                {getGreeting()}, <span className="font-medium text-secondary">{displayName}</span>
              </p>
            )}
          </div>
        </div>

        {/* Desktop & iPad Top-Bar Navigation (compact spacing prevents wrapping at 768px-1024px) */}
        <nav aria-label="Navigasi desktop" className="hidden md:flex items-center gap-0.5 lg:gap-1 shrink-0">
          {ALL_NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `min-h-[40px] px-2.5 lg:px-3 rounded-xl text-xs lg:text-sm font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-all duration-150 active:scale-[0.97] ${
                  isActive
                    ? 'bg-pill text-primary border border-hairline'
                    : 'text-muted hover:text-primary hover:bg-surface-alt'
                }`
              }
            >
              <Icon className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="flex items-center gap-1 lg:gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setAiOpen(true)}
            title="Buka Asisten AI (Cmd/Ctrl + K)"
            className="hidden md:inline-flex min-h-[40px] px-2.5 lg:px-3 rounded-xl bg-surface border border-hairline shadow-card text-xs lg:text-sm font-semibold text-primary items-center gap-1.5 whitespace-nowrap hover:bg-surface-alt transition-all duration-150 active:scale-[0.97] cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5 text-income shrink-0" strokeWidth={2} aria-hidden="true" />
            <span>Asisten AI</span>
          </button>

          <button
            type="button"
            onClick={() => setQuickAddOpen(true)}
            title="Catat Transaksi (Pintasan: N)"
            className="hidden md:inline-flex min-h-[40px] px-2.5 lg:px-3.5 rounded-xl bg-income text-white dark:text-[#09090B] text-xs lg:text-sm font-semibold items-center gap-1.5 shadow-card whitespace-nowrap hover:opacity-90 transition-all duration-150 active:scale-[0.97] cursor-pointer"
          >
            <Plus className="w-4 h-4 shrink-0" strokeWidth={2.25} aria-hidden="true" />
            <span>
              Catat<span className="hidden lg:inline"> Transaksi</span>
            </span>
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            aria-label={
              resolvedTheme === 'dark' ? 'Aktifkan mode terang' : 'Aktifkan mode gelap'
            }
            className="h-10 w-10 md:h-9 md:w-9 shrink-0 rounded-xl bg-surface border border-hairline shadow-card flex items-center justify-center text-muted hover:text-primary hover:bg-surface-alt transition-all duration-150 active:scale-[0.97] cursor-pointer"
          >
            {resolvedTheme === 'dark' ? (
              <Sun className="w-4 h-4 text-transfer" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Moon className="w-4 h-4 text-secondary" strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      <main className="flex-1 px-3 sm:px-4 md:px-6 pt-3 sm:pt-4 md:pt-6 pb-28 md:pb-10">
        <Outlet context={{ openAiCopilot: () => setAiOpen(true) }} />
      </main>

      {/* Mobile Floating Asisten AI Pill above Bottom Dock */}
      <button
        type="button"
        onClick={() => setAiOpen(true)}
        aria-label="Buka Asisten AI"
        className="md:hidden fixed bottom-[74px] right-3 z-30 px-3 py-1.5 rounded-full bg-surface/90 backdrop-blur-md border border-hairline shadow-md text-[11px] font-semibold text-primary inline-flex items-center gap-1.5 hover:bg-surface-alt transition-all duration-150 active:scale-[0.97] cursor-pointer"
      >
        <Sparkles className="w-3.5 h-3.5 text-income shrink-0" strokeWidth={2} aria-hidden="true" />
        <span>Asisten AI</span>
      </button>

      {/* Mobile Bottom Gradient Fade Scrim */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed bottom-0 inset-x-0 h-20 bg-gradient-to-t from-[var(--bg-app)] via-[var(--bg-app)]/85 to-transparent z-30 md:hidden"
      />

      {/* Mobile Floating Bottom Navigation Dock */}
      <nav
        aria-label="Navigasi utama"
        className="md:hidden fixed bottom-3 left-1/2 -translate-x-1/2 w-[calc(100%-1.5rem)] max-w-[432px] z-40 bg-surface/95 backdrop-blur-md border border-hairline shadow-card rounded-2xl px-1.5 py-1"
      >
        <div className="grid grid-cols-5 items-center gap-1">
          {ALL_NAV_ITEMS.slice(0, 2).map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `min-h-[42px] flex flex-col items-center justify-center gap-0.5 rounded-xl text-[10px] font-medium transition-all duration-150 active:scale-[0.97] ${
                  isActive
                    ? 'bg-pill text-primary'
                    : 'text-muted hover:text-primary hover:bg-surface-alt'
                }`
              }
            >
              <Icon className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
              <span>{label}</span>
            </NavLink>
          ))}

          <div className="flex items-center justify-center">
            <button
              type="button"
              onClick={() => setQuickAddOpen(true)}
              aria-label="Input cepat transaksi"
              className="h-11 w-11 -mt-4 rounded-2xl bg-income text-white dark:text-[#09090B] border border-hairline shadow-card flex items-center justify-center transition-all duration-150 active:scale-[0.97] hover:opacity-90 cursor-pointer"
            >
              <Plus className="w-5 h-5" strokeWidth={2.25} aria-hidden="true" />
            </button>
          </div>

          {ALL_NAV_ITEMS.slice(2).map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `min-h-[42px] flex flex-col items-center justify-center gap-0.5 rounded-xl text-[10px] font-medium transition-all duration-150 active:scale-[0.97] ${
                  isActive
                    ? 'bg-pill text-primary'
                    : 'text-muted hover:text-primary hover:bg-surface-alt'
                }`
              }
            >
              <Icon className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
              <span>{label}</span>
            </NavLink>
          ))}
        </div>
      </nav>

      {quickAddOpen && (
        <QuickTransactionModal open={quickAddOpen} onClose={() => setQuickAddOpen(false)} />
      )}

      <AiCopilotDrawer open={aiOpen} onClose={() => setAiOpen(false)} />
    </div>
  );
}
