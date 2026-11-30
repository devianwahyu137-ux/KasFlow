import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CalendarClock,
  Check,
  ChevronDown,
  Cloud,
  Copy,
  Database,
  Download,
  FileSpreadsheet,
  FileText,
  Loader2,
  LogOut,
  Mail,
  Monitor,
  Moon,
  Plus,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  User,
} from 'lucide-react';
import { CategoryIcon, SELECTABLE_CATEGORY_ICONS } from '../components/CategoryIcon';
import { useAccounts } from '../hooks/useAccounts';
import { useAuth } from '../hooks/useAuth';
import { useCategories } from '../hooks/useCategories';
import { resolveDisplayName, usePreferences } from '../hooks/usePreferences';
import { useTheme, type ThemeMode } from '../hooks/useTheme';
import { useTransactions } from '../hooks/useTransactions';
import { formatIDR, formatThousandInput, getLocalDateKey, parseIDRInput } from '../lib/supabase';
import type { CategoryType } from '../types/database';
import {
  buildBankStatementLedger,
  computeReportSummary,
  filterTransactions,
} from '../utils/reportAggregator';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const SYSTEM_CATEGORY_NAMES = new Set(['biaya admin bank', 'lainnya']);

function isSystemCategory(name: string): boolean {
  return SYSTEM_CATEGORY_NAMES.has(name.trim().toLowerCase());
}

function isStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function isIOSSafari(): boolean {
  if (typeof window === 'undefined') return false;
  return /iphone|ipad|ipod/i.test(window.navigator.userAgent);
}

export function AkunPage() {
  const { user, isTempLocalAccount, linkPermanentEmail, switchAccount, signOut } = useAuth();
  const { accounts, mainAccounts, pockets } = useAccounts();
  const {
    categories,
    incomeCategories,
    expenseCategories,
    loading: loadingCategories,
    createCategory,
    deleteCategory,
  } = useCategories();
  const { transactions, loading: loadingTx } = useTransactions();
  const {
    savedDisplayName,
    monthlyBudget,
    categoryBudgets,
    recurringBills,
    savingsMeta,
    syncingPrefs,
    saveDisplayName,
    saveMonthlyBudget,
    saveCategoryBudget,
    addRecurringBill,
    deleteRecurringBill,
  } = usePreferences();
  const { theme, setTheme } = useTheme();

  // Mobile segmented tab (on desktop lg:, both columns are visible)
  const [mobileTab, setMobileTab] = useState<'profile' | 'budget'>('profile');

  // Preferences state (explicit Save buttons to avoid spamming cloud metadata updates)
  const [nameInput, setNameInput] = useState(() =>
    resolveDisplayName(user?.email, savedDisplayName),
  );
  const [budgetInput, setBudgetInput] = useState(() =>
    monthlyBudget > 0 ? formatThousandInput(monthlyBudget) : '',
  );
  const [savingName, setSavingName] = useState(false);
  const [savingBudget, setSavingBudget] = useState(false);
  const [nameSavedBadge, setNameSavedBadge] = useState(false);
  const [budgetSavedBadge, setBudgetSavedBadge] = useState(false);

  // Recurring bills state
  const [billName, setBillName] = useState('');
  const [billAmount, setBillAmount] = useState('');
  const [billDueDay, setBillDueDay] = useState('1');
  const [billAccountId, setBillAccountId] = useState('');
  const [billCategoryId, setBillCategoryId] = useState('');
  const [savingBill, setSavingBill] = useState(false);
  const [billError, setBillError] = useState<string | null>(null);

  // Per-category budget cap editor
  const [selectedBudgetCatId, setSelectedBudgetCatId] = useState('');
  const [catBudgetInput, setCatBudgetInput] = useState('');

  // Custom category manager
  const [catTab, setCatTab] = useState<CategoryType>('expense');
  const [newCatName, setNewCatName] = useState('');
  const [newCatIcon, setNewCatIcon] = useState<string>(SELECTABLE_CATEGORY_ICONS[0]);
  const [savingCat, setSavingCat] = useState(false);
  const [catError, setCatError] = useState<string | null>(null);
  const [confirmDeleteCatId, setConfirmDeleteCatId] = useState<string | null>(null);

  // Cross-device sync
  const [copiedEmail, setCopiedEmail] = useState(false);
  const [showSwitchPanel, setShowSwitchPanel] = useState(false);
  const [syncMode, setSyncMode] = useState<'link' | 'switch'>(
    isTempLocalAccount ? 'link' : 'switch',
  );
  const [syncEmail, setSyncEmail] = useState('');
  const [syncPassword, setSyncPassword] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Export & PWA
  const [backingUp, setBackingUp] = useState<'excel' | 'pdf' | null>(null);
  const [backupSuccess, setBackupSuccess] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [standalone, setStandalone] = useState(() => isStandaloneMode());
  const [signingOut, setSigningOut] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setNameInput(resolveDisplayName(user?.email, savedDisplayName));
  }, [user?.email, savedDisplayName]);

  useEffect(() => {
    setBudgetInput(monthlyBudget > 0 ? formatThousandInput(monthlyBudget) : '');
  }, [monthlyBudget]);

  useEffect(() => {
    if (!isTempLocalAccount && syncMode === 'link') {
      setSyncMode('switch');
    }
  }, [isTempLocalAccount, syncMode]);

  useEffect(() => {
    if (!selectedBudgetCatId && expenseCategories.length > 0) {
      setSelectedBudgetCatId(expenseCategories[0].id);
    }
  }, [selectedBudgetCatId, expenseCategories]);

  useEffect(() => {
    if (!billAccountId && mainAccounts.length > 0) {
      setBillAccountId(mainAccounts[0].id);
    }
  }, [billAccountId, mainAccounts]);

  useEffect(() => {
    if (!billCategoryId && expenseCategories.length > 0) {
      const preferred =
        expenseCategories.find((c) => c.name.toLowerCase().includes('tagihan')) ??
        expenseCategories[0];
      setBillCategoryId(preferred.id);
    }
  }, [billCategoryId, expenseCategories]);

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstallPrompt(null);
      setStandalone(true);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  async function handleSaveDisplayName(e: FormEvent) {
    e.preventDefault();
    setSavingName(true);
    setErrorMsg(null);
    const err = await saveDisplayName(nameInput);
    setSavingName(false);
    if (err) {
      setErrorMsg(`Nama tersimpan di perangkat, tetapi gagal sinkron cloud: ${err}`);
      return;
    }
    setNameSavedBadge(true);
    window.setTimeout(() => setNameSavedBadge(false), 2000);
  }

  async function handleSaveMonthlyBudget(e: FormEvent) {
    e.preventDefault();
    setSavingBudget(true);
    setErrorMsg(null);
    const parsed = parseIDRInput(budgetInput);
    const err = await saveMonthlyBudget(parsed);
    setSavingBudget(false);
    if (err) {
      setErrorMsg(`Anggaran tersimpan di perangkat, tetapi gagal sinkron cloud: ${err}`);
      return;
    }
    setBudgetSavedBadge(true);
    window.setTimeout(() => setBudgetSavedBadge(false), 2000);
  }

  async function handleAddRecurringBill(e: FormEvent) {
    e.preventDefault();
    setBillError(null);
    const parsedAmount = parseIDRInput(billAmount);
    const parsedDay = Number(billDueDay);

    if (!billName.trim()) {
      setBillError('Nama tagihan wajib diisi.');
      return;
    }
    if (parsedAmount <= 0) {
      setBillError('Nominal tagihan harus lebih dari Rp 0.');
      return;
    }
    if (!Number.isFinite(parsedDay) || parsedDay < 1 || parsedDay > 31) {
      setBillError('Tanggal jatuh tempo harus antara 1 sampai 31.');
      return;
    }

    setSavingBill(true);
    const err = await addRecurringBill({
      name: billName.trim(),
      amount: parsedAmount,
      dueDay: Math.trunc(parsedDay),
      accountId: billAccountId || mainAccounts[0]?.id || '',
      categoryId: billCategoryId || null,
    });
    setSavingBill(false);
    if (err) {
      setBillError(`Tagihan tersimpan lokal, namun sinkron cloud gagal: ${err}`);
    }
    setBillName('');
    setBillAmount('');
  }

  async function handleSaveCategoryBudget(e: FormEvent) {
    e.preventDefault();
    if (!selectedBudgetCatId) return;
    const limit = parseIDRInput(catBudgetInput);
    await saveCategoryBudget(selectedBudgetCatId, limit);
    setCatBudgetInput('');
  }

  async function handleAddCategory(e: FormEvent) {
    e.preventDefault();
    setCatError(null);
    setSavingCat(true);
    const err = await createCategory({
      name: newCatName,
      type: catTab,
      icon: newCatIcon,
    });
    setSavingCat(false);
    if (err) {
      setCatError(err);
      return;
    }
    setNewCatName('');
  }

  async function handleDeleteCategory(id: string) {
    const target = categories.find((c) => c.id === id);
    if (target && isSystemCategory(target.name)) {
      setConfirmDeleteCatId(null);
      return;
    }
    setCatError(null);
    const err = await deleteCategory(id);
    setConfirmDeleteCatId(null);
    if (err) setCatError(err);
  }

  async function handleCopyEmail() {
    const emailText = user?.email;
    if (!emailText) return;

    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(emailText);
      } else {
        const el = document.createElement('textarea');
        el.value = emailText;
        el.setAttribute('readonly', '');
        el.style.position = 'fixed';
        el.style.opacity = '0';
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        document.body.removeChild(el);
      }
      setCopiedEmail(true);
      window.setTimeout(() => setCopiedEmail(false), 2000);
    } catch {
      setErrorMsg('Gagal menyalin email ke clipboard.');
    }
  }

  async function handleSyncSubmit(e: FormEvent) {
    e.preventDefault();
    if (!syncEmail.trim() || syncPassword.length < 6) {
      setSyncMsg({ type: 'err', text: 'Masukkan email valid dan kata sandi minimal 6 karakter.' });
      return;
    }

    setSyncing(true);
    setSyncMsg(null);

    if (syncMode === 'link') {
      const { error, needsConfirmation } = await linkPermanentEmail(syncEmail, syncPassword);
      setSyncing(false);
      if (error) {
        setSyncMsg({ type: 'err', text: error });
        return;
      }
      setSyncMsg({
        type: 'ok',
        text: needsConfirmation
          ? 'Email konfirmasi telah dikirim ke alamat baru. Buka tautan konfirmasi untuk mengaktifkan.'
          : 'Email tetap berhasil ditautkan! Data Anda siap disinkronkan di perangkat lain.',
      });
      setSyncEmail('');
      setSyncPassword('');
    } else {
      const err = await switchAccount(syncEmail, syncPassword);
      setSyncing(false);
      if (err) {
        setSyncMsg({ type: 'err', text: err });
        return;
      }
      setSyncMsg({ type: 'ok', text: 'Berhasil masuk ke akun terdaftar dan menyinkronkan data.' });
      setSyncEmail('');
      setSyncPassword('');
      setShowSwitchPanel(false);
    }
  }

  async function handleBackupAll() {
    setBackingUp('excel');
    setBackupSuccess(false);
    setErrorMsg(null);
    try {
      const { exportFinancialReportXlsx } = await import('../utils/excelExporter');
      await exportFinancialReportXlsx({
        transactions,
        allAccounts: accounts,
        allCategories: categories,
        savingsMeta,
        filterLabel: 'Semua Periode (Backup Penuh)',
        accountFilterLabel: 'Semua Rekening & Pocket',
        scopeLabel: 'Semua',
      });
      setBackupSuccess(true);
      window.setTimeout(() => setBackupSuccess(false), 2500);
    } catch {
      setErrorMsg('Gagal mengekspor backup Excel. Silakan coba lagi.');
    } finally {
      setBackingUp(null);
    }
  }

  async function handleMonthlyPdfStatement() {
    setBackingUp('pdf');
    setBackupSuccess(false);
    setErrorMsg(null);
    try {
      const { exportBankStatementPdf } = await import('../utils/pdfStatementExporter');
      const now = new Date();
      const monthStart = getLocalDateKey(new Date(now.getFullYear(), now.getMonth(), 1));
      const monthEnd = getLocalDateKey(new Date(now.getFullYear(), now.getMonth() + 1, 0));
      const monthLabel = new Intl.DateTimeFormat('id-ID', {
        month: 'long',
        year: 'numeric',
      }).format(now);
      const activeAccounts = accounts.filter((a) => !a.is_archived);
      const monthTxs = filterTransactions(
        transactions,
        { startDate: monthStart, endDate: monthEnd },
        accounts,
        categories,
      );
      const summary = computeReportSummary(monthTxs, accounts, categories);
      const statement = buildBankStatementLedger({
        allTransactions: transactions,
        filteredTransactions: monthTxs,
        targetAccounts: activeAccounts,
        startDate: monthStart,
        endDate: monthEnd,
        allAccounts: accounts,
        allCategories: categories,
      });

      await exportBankStatementPdf({
        statement,
        summary,
        pockets,
        allAccounts: accounts,
        savingsMeta,
        ownerName: resolveDisplayName(user?.email, savedDisplayName),
        periodLabel: monthLabel,
        accountLabel: 'Semua Rekening & Pocket',
        scopeLabel: 'Semua',
        isFilteredView: false,
      });
      setBackupSuccess(true);
      window.setTimeout(() => setBackupSuccess(false), 2500);
    } catch {
      setErrorMsg('Gagal membuat PDF E-Statement bulan ini. Silakan coba lagi.');
    } finally {
      setBackingUp(null);
    }
  }

  async function handleInstallApp() {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === 'accepted') {
      setInstallPrompt(null);
    }
  }

  async function handleSignOut() {
    setSigningOut(true);
    setErrorMsg(null);
    const error = await signOut();
    if (error) {
      setErrorMsg('Gagal keluar dari sesi. Silakan coba lagi.');
      setSigningOut(false);
    }
  }

  const displayName = resolveDisplayName(user?.email, savedDisplayName);
  const ios = isIOSSafari();
  const visibleCategories = catTab === 'income' ? incomeCategories : expenseCategories;
  const sortedBills = [...recurringBills].sort((a, b) => a.dueDay - b.dueDay);
  const activeCapList = Object.entries(categoryBudgets)
    .filter(([, amt]) => amt > 0)
    .map(([id, limit]) => ({
      id,
      limit,
      cat: categories.find((c) => c.id === id),
    }))
    .filter((item): item is { id: string; limit: number; cat: NonNullable<typeof item.cat> } =>
      Boolean(item.cat),
    );

  return (
    <div className="space-y-3 sm:space-y-4">
      {/* Mobile Sticky Segmented Tab Switcher */}
      <div className="lg:hidden sticky top-[57px] z-20 -mx-3 sm:-mx-4 px-3 sm:px-4 py-1.5 bg-app/95 backdrop-blur-md border-b border-hairline">
        <div
          role="tablist"
          aria-label="Bagian Pengaturan Akun"
          className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-surface-alt border border-hairline"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mobileTab === 'profile'}
            onClick={() => setMobileTab('profile')}
            className={`min-h-[36px] rounded-lg text-xs font-semibold transition-all duration-150 cursor-pointer ${
              mobileTab === 'profile'
                ? 'bg-surface text-primary border border-hairline shadow-card'
                : 'text-muted hover:text-primary'
            }`}
          >
            Profil &amp; Ekspor
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mobileTab === 'budget'}
            onClick={() => setMobileTab('budget')}
            className={`min-h-[36px] rounded-lg text-xs font-semibold transition-all duration-150 cursor-pointer ${
              mobileTab === 'budget'
                ? 'bg-surface text-primary border border-hairline shadow-card'
                : 'text-muted hover:text-primary'
            }`}
          >
            Anggaran &amp; Kategori
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4 lg:gap-6 items-start">
        {/* Left Column: Profile, Personalization, Export, PWA, Cross-Device Sync, SignOut */}
        <div
          className={`lg:col-span-5 space-y-2.5 sm:space-y-4 ${
            mobileTab === 'profile' ? 'block' : 'hidden lg:block'
          }`}
        >
          {/* Profile & Stats Card */}
          <section className="rounded-2xl bg-surface border border-hairline shadow-card p-3.5 sm:p-5 space-y-3 sm:space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <div className="w-10 h-10 rounded-xl bg-surface-alt border border-hairline flex items-center justify-center text-income shrink-0">
                  <User className="w-4 h-4 sm:w-5 sm:h-5" strokeWidth={1.75} aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs sm:text-sm font-semibold text-primary truncate">
                    {displayName}
                  </p>
                  <p className="text-[10px] sm:text-[11px] text-muted font-mono truncate">
                    ID {user?.id.slice(0, 8) ?? '-'}
                  </p>
                </div>
              </div>

              <span
                className={`shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-medium whitespace-nowrap ${
                  isTempLocalAccount
                    ? 'bg-transfer/12 border-transfer/30 text-transfer'
                    : 'bg-income/12 border-income/30 text-income'
                }`}
              >
                <ShieldCheck className="w-3 h-3 shrink-0" aria-hidden="true" />
                <span>{isTempLocalAccount ? 'Sesi Lokal' : 'Cloud Sync'}</span>
              </span>
            </div>

            {/* Active Email Verification Bar + Compact 1-Tap Copy */}
            <div className="rounded-xl bg-surface-alt border border-hairline px-2.5 py-1.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                <Mail className="w-3.5 h-3.5 text-muted shrink-0" aria-hidden="true" />
                <span className="text-[11px] sm:text-xs font-mono text-primary truncate">
                  {user?.email ?? '-'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyEmail()}
                disabled={!user?.email}
                aria-label="Salin alamat email akun aktif"
                className={`shrink-0 px-2 py-1 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap transition-all duration-150 active:scale-[0.97] disabled:opacity-50 cursor-pointer ${
                  copiedEmail
                    ? 'bg-income/12 border-income/30 text-income'
                    : 'bg-surface border-hairline text-primary hover:bg-pill'
                }`}
              >
                {copiedEmail ? (
                  <>
                    <Check className="w-3 h-3" aria-hidden="true" />
                    <span>Tersalin</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3 text-muted" aria-hidden="true" />
                    <span>Salin Email</span>
                  </>
                )}
              </button>
            </div>

            <div className="grid grid-cols-3 gap-1.5 sm:gap-2 pt-2 border-t border-hairline">
              <div className="rounded-xl bg-surface-alt border border-hairline p-2 sm:p-2.5 text-center">
                <p className="text-sm sm:text-base font-bold text-primary font-mono tabular-nums">
                  {mainAccounts.length}
                </p>
                <p className="text-[10px] text-muted">Rekening</p>
              </div>
              <div className="rounded-xl bg-surface-alt border border-hairline p-2 sm:p-2.5 text-center">
                <p className="text-sm sm:text-base font-bold text-primary font-mono tabular-nums">
                  {pockets.length}
                </p>
                <p className="text-[10px] text-muted">Tabunganku</p>
              </div>
              <div className="rounded-xl bg-surface-alt border border-hairline p-2 sm:p-2.5 text-center">
                <p className="text-sm sm:text-base font-bold text-primary font-mono tabular-nums">
                  {transactions.length}
                </p>
                <p className="text-[10px] text-muted">Transaksi</p>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 text-[11px] sm:text-xs pt-1">
              <span className="flex items-center gap-1.5 text-muted min-w-0">
                <Database className="w-3.5 h-3.5 text-muted shrink-0" aria-hidden="true" />
                <span className="truncate">Kategori Tersinkron</span>
              </span>
              <span className="shrink-0 whitespace-nowrap text-primary font-mono tabular-nums font-medium">
                {loadingCategories ? '...' : `${categories.length} item`}
              </span>
            </div>
          </section>

          {/* Personalization, Theme & Budget Settings */}
          <section className="rounded-2xl bg-surface border border-hairline shadow-card p-3.5 sm:p-5 space-y-3 sm:space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs sm:text-sm font-semibold text-primary">Preferensi Pribadi</h2>
              <span className="inline-flex items-center gap-1 text-[10px] sm:text-[11px] text-muted shrink-0">
                {syncingPrefs ? (
                  <>
                    <Loader2 className="w-3 h-3 animate-spin text-income" aria-hidden="true" />
                    <span>Menyinkronkan...</span>
                  </>
                ) : (
                  <>
                    <Cloud className="w-3 h-3 text-income" aria-hidden="true" />
                    <span>Cloud Sync</span>
                  </>
                )}
              </span>
            </div>

            <div className="space-y-1.5">
              <span className="block text-[11px] sm:text-xs font-medium text-muted">Tampilan Tema</span>
              <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-surface-alt border border-hairline">
                {(
                  [
                    { key: 'light', label: 'Terang', icon: Sun },
                    { key: 'dark', label: 'Gelap', icon: Moon },
                    { key: 'system', label: 'Sistem', icon: Monitor },
                  ] as { key: ThemeMode; label: string; icon: typeof Sun }[]
                ).map(({ key, label, icon: Icon }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTheme(key)}
                    className={`min-h-[36px] px-2 rounded-lg text-[11px] sm:text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                      theme === key
                        ? 'bg-surface text-primary border border-hairline shadow-card'
                        : 'text-muted hover:text-primary'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>

            <form onSubmit={(e) => void handleSaveDisplayName(e)} className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="display-name-input"
                  className="text-[11px] sm:text-xs font-medium text-muted"
                >
                  Nama Tampilan
                </label>
                {nameSavedBadge && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-income">
                    <Check className="w-3 h-3" aria-hidden="true" />
                    Tersimpan
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <input
                  id="display-name-input"
                  type="text"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder="Nama panggilan Anda"
                  className="flex-1 min-w-0 h-9 px-3 rounded-lg bg-surface-alt border border-hairline text-xs text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                />
                <button
                  type="submit"
                  disabled={savingName}
                  className="h-9 px-3.5 rounded-lg bg-primary text-app text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:opacity-90 active:scale-[0.97] transition-all disabled:opacity-50 shrink-0 cursor-pointer"
                >
                  {savingName && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                  <span>Simpan</span>
                </button>
              </div>
            </form>

            <form onSubmit={(e) => void handleSaveMonthlyBudget(e)} className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="monthly-budget-input"
                  className="text-[11px] sm:text-xs font-medium text-muted"
                >
                  Target Anggaran Operasional Bulanan
                </label>
                {budgetSavedBadge && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-income">
                    <Check className="w-3 h-3" aria-hidden="true" />
                    Tersimpan
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <div className="relative flex-1 min-w-0">
                  <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-mono text-muted">
                    Rp
                  </span>
                  <input
                    id="monthly-budget-input"
                    type="text"
                    inputMode="numeric"
                    value={budgetInput}
                    onChange={(e) => {
                      const parsed = parseIDRInput(e.target.value);
                      setBudgetInput(parsed > 0 ? formatThousandInput(parsed) : '');
                    }}
                    placeholder="Belum diatur"
                    className="w-full h-9 pl-8 pr-2.5 rounded-lg bg-surface-alt border border-hairline text-xs font-mono tabular-nums text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                  />
                </div>
                <button
                  type="submit"
                  disabled={savingBudget}
                  className="h-9 px-3.5 rounded-lg bg-income text-white dark:text-[#09090B] text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:opacity-90 active:scale-[0.97] transition-all disabled:opacity-50 shrink-0 cursor-pointer"
                >
                  {savingBudget && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  )}
                  <span>Simpan</span>
                </button>
              </div>
              <p className="text-[10px] sm:text-[11px] text-muted leading-snug">
                Menghitung batas aman harian (Safe-to-Spend) di Beranda &amp; sinkron otomatis ke cloud.
              </p>
            </form>
          </section>

          {/* Full Backup (.xlsx) & Monthly E-Statement (.pdf) */}
          <section className="rounded-2xl bg-surface border border-hairline shadow-card p-3.5 sm:p-5 space-y-2.5 sm:space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-0.5">
                <h2 className="text-xs sm:text-sm font-semibold text-primary">
                  Ekspor &amp; Backup Data
                </h2>
                <p className="text-[11px] sm:text-xs text-muted leading-snug">
                  Unduh E-Statement PDF bulan berjalan atau backup penuh ke Excel.
                </p>
              </div>
              {backupSuccess && (
                <span className="shrink-0 inline-flex items-center gap-1 text-[11px] text-income">
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  Selesai
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-2">
              <button
                type="button"
                onClick={() => void handleMonthlyPdfStatement()}
                disabled={backingUp !== null || loadingTx}
                className="w-full min-h-[44px] rounded-xl bg-income text-white dark:text-[#09090B] text-xs font-semibold inline-flex items-center justify-center gap-2 hover:opacity-90 transition-all duration-150 active:scale-[0.97] disabled:opacity-50 cursor-pointer"
              >
                {backingUp === 'pdf' ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <FileText className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
                )}
                <span>
                  {backingUp === 'pdf'
                    ? 'Menyiapkan E-Statement...'
                    : 'Unduh E-Statement Bulan Ini (.pdf)'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => void handleBackupAll()}
                disabled={backingUp !== null || loadingTx}
                className="w-full min-h-[44px] rounded-xl bg-surface-alt border border-hairline text-xs font-semibold text-primary inline-flex items-center justify-center gap-2 hover:bg-pill transition-all duration-150 active:scale-[0.97] disabled:opacity-50 cursor-pointer"
              >
                {backingUp === 'excel' ? (
                  <Loader2 className="w-4 h-4 animate-spin text-income" aria-hidden="true" />
                ) : (
                  <FileSpreadsheet
                    className="w-4 h-4 text-income"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                )}
                <span>
                  {backingUp === 'excel'
                    ? 'Menyiapkan file backup...'
                    : `Backup Semua Data (.xlsx · ${transactions.length})`}
                </span>
              </button>
            </div>
          </section>

          {/* Cross-Device Permanent Account Linking */}
          <section className="rounded-2xl bg-surface border border-hairline shadow-card p-3.5 sm:p-5 space-y-3 sm:space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2">
                  <Cloud className="w-4 h-4 text-income shrink-0" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-primary">
                    Sinkronisasi Lintas Perangkat
                  </h2>
                </div>
                <p className="text-xs text-muted leading-relaxed">
                  {isTempLocalAccount
                    ? 'Saat ini Anda memakai sesi lokal sementara. Tautkan email tetap agar data dapat dibuka dari HP atau laptop lain.'
                    : `Akun Anda sudah tertaut dengan ${user?.email ?? 'email tetap'}. Data otomatis tersinkron di semua perangkat yang masuk dengan email ini.`}
                </p>
              </div>
              {isTempLocalAccount ? (
                <span className="shrink-0 text-[10px] font-semibold px-2.5 py-1 rounded-full bg-transfer/12 border border-transfer/30 text-transfer">
                  Lokal
                </span>
              ) : (
                <span className="shrink-0 inline-flex items-center gap-1 text-[10px] font-semibold px-2.5 py-1 rounded-full bg-income/12 border border-income/30 text-income">
                  <Check className="w-3 h-3" aria-hidden="true" />
                  <span>Tersinkron Cloud</span>
                </span>
              )}
            </div>

            {syncMsg && (
              <div
                role={syncMsg.type === 'err' ? 'alert' : 'status'}
                className={`flex items-start gap-2 rounded-xl border p-3 text-xs ${
                  syncMsg.type === 'err'
                    ? 'bg-expense/12 border-expense/30 text-expense'
                    : 'bg-income/12 border-income/30 text-income'
                }`}
              >
                {syncMsg.type === 'err' ? (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                ) : (
                  <Check className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                )}
                <span>{syncMsg.text}</span>
              </div>
            )}

            {!isTempLocalAccount && (
              <button
                type="button"
                aria-expanded={showSwitchPanel}
                onClick={() => {
                  setShowSwitchPanel((prev) => !prev);
                  setSyncMsg(null);
                }}
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-surface-alt border border-hairline text-xs font-semibold text-primary flex items-center justify-between gap-2 hover:bg-pill transition-colors cursor-pointer"
              >
                <span>Ganti / Masuk Akun Lain</span>
                <ChevronDown
                  className={`w-4 h-4 text-muted transition-transform duration-150 ${
                    showSwitchPanel ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>
            )}

            {(isTempLocalAccount || showSwitchPanel) && (
              <div className="space-y-3">
                {isTempLocalAccount && (
                  <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-surface-alt border border-hairline">
                    <button
                      type="button"
                      onClick={() => {
                        setSyncMode('link');
                        setSyncMsg(null);
                      }}
                      className={`min-h-[44px] px-2 rounded-lg text-xs font-medium transition-all duration-150 cursor-pointer ${
                        syncMode === 'link'
                          ? 'bg-surface text-primary border border-hairline shadow-card'
                          : 'text-muted hover:text-primary'
                      }`}
                    >
                      Tautkan Email Tetap
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSyncMode('switch');
                        setSyncMsg(null);
                      }}
                      className={`min-h-[44px] px-2 rounded-lg text-xs font-medium transition-all duration-150 cursor-pointer ${
                        syncMode === 'switch'
                          ? 'bg-surface text-primary border border-hairline shadow-card'
                          : 'text-muted hover:text-primary'
                      }`}
                    >
                      Masuk ke Akun Terdaftar
                    </button>
                  </div>
                )}

                <form onSubmit={(e) => void handleSyncSubmit(e)} className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <input
                      type="email"
                      required
                      value={syncEmail}
                      onChange={(e) => setSyncEmail(e.target.value)}
                      placeholder="email@anda.com"
                      aria-label="Email sinkronisasi"
                      className="w-full min-h-[44px] px-3.5 rounded-xl bg-surface-alt border border-hairline text-sm text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                    />
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={syncPassword}
                      onChange={(e) => setSyncPassword(e.target.value)}
                      placeholder="Kata sandi (min. 6 karakter)"
                      aria-label="Kata sandi sinkronisasi"
                      className="w-full min-h-[44px] px-3.5 rounded-xl bg-surface-alt border border-hairline text-sm text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={syncing}
                    className="w-full min-h-[44px] rounded-xl bg-primary text-app text-xs font-semibold inline-flex items-center justify-center gap-2 transition-all duration-150 active:scale-[0.97] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                  >
                    {syncing && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                    <span>
                      {isTempLocalAccount && syncMode === 'link'
                        ? 'Simpan & Tautkan Email Tetap'
                        : 'Masuk ke Akun Terdaftar'}
                    </span>
                  </button>
                </form>
              </div>
            )}
          </section>

          {/* PWA Install Card */}
          <section className="rounded-2xl bg-surface border border-hairline shadow-card p-3.5 sm:p-5 space-y-2.5 sm:space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Smartphone className="w-4 h-4 text-income" strokeWidth={1.75} aria-hidden="true" />
                <h2 className="text-sm font-semibold text-primary">Pasang di Layar Utama HP</h2>
              </div>

              {standalone && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-income/12 border border-income/30 text-[11px] font-medium text-income">
                  <Check className="w-3 h-3" aria-hidden="true" />
                  Terpasang
                </span>
              )}
            </div>

            {!standalone && installPrompt && (
              <button
                type="button"
                onClick={() => void handleInstallApp()}
                className="w-full min-h-[44px] rounded-xl bg-income text-white dark:text-[#09090B] text-xs font-semibold inline-flex items-center justify-center gap-2 transition-all duration-150 active:scale-[0.97] hover:opacity-90 cursor-pointer"
              >
                <Download className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
                <span>Pasang Aplikasi</span>
              </button>
            )}

            {!standalone && !installPrompt && ios && (
              <p className="text-xs text-muted leading-relaxed">
                Ketuk ikon <span className="text-primary font-medium">Bagikan</span> di Safari lalu
                pilih{' '}
                <span className="text-primary font-medium">&quot;Tambah ke Layar Utama&quot;</span>.
              </p>
            )}

            {!standalone && !installPrompt && !ios && (
              <p className="text-xs text-muted leading-relaxed">
                Buka menu browser lalu pilih{' '}
                <span className="text-primary font-medium">&quot;Instal Aplikasi&quot;</span> atau{' '}
                <span className="text-primary font-medium">
                  &quot;Tambahkan ke Layar Utama&quot;
                </span>{' '}
                untuk akses cepat seperti aplikasi native.
              </p>
            )}
          </section>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl bg-expense/12 border border-expense/30 p-3 text-xs text-expense"
            >
              {errorMsg}
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleSignOut()}
            disabled={signingOut}
            className="w-full min-h-[44px] rounded-xl bg-surface border border-expense/40 text-expense text-sm font-medium flex items-center justify-center gap-2 transition-all duration-150 active:scale-[0.97] hover:bg-expense/10 disabled:opacity-50 cursor-pointer"
          >
            {signingOut ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>Mengakhiri sesi...</span>
              </>
            ) : (
              <>
                <LogOut className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
                <span>Keluar dari Akun</span>
              </>
            )}
          </button>
        </div>

        {/* Right Column: Recurring Bills, Per-Category Budgets, Custom Categories */}
        <div
          className={`lg:col-span-7 space-y-2.5 sm:space-y-4 ${
            mobileTab === 'budget' ? 'block' : 'hidden lg:block'
          }`}
        >
          {/* Recurring Bills & Subscription Reminders */}
          <section className="rounded-2xl bg-surface border border-hairline shadow-card p-3.5 sm:p-5 space-y-3 sm:space-y-4">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-transfer" aria-hidden="true" />
                <h2 className="text-xs sm:text-sm font-semibold text-primary">
                  Pengingat Tagihan &amp; Langganan Rutin
                </h2>
              </div>
              <p className="text-[11px] sm:text-xs text-muted">
                Catat tagihan bulanan (kos, Wi-Fi, listrik, Spotify) untuk pengingat bayar 1-tap di Beranda.
              </p>
            </div>

            {billError && (
              <div
                role="alert"
                className="rounded-xl bg-expense/12 border border-expense/30 p-3 text-xs text-expense"
              >
                {billError}
              </div>
            )}

            <form
              onSubmit={(e) => void handleAddRecurringBill(e)}
              className="rounded-xl bg-surface-alt border border-hairline p-2.5 sm:p-3.5 space-y-2"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  required
                  value={billName}
                  onChange={(e) => setBillName(e.target.value)}
                  placeholder="Nama tagihan (Kos / Wi-Fi)"
                  aria-label="Nama tagihan"
                  className="sm:col-span-2 w-full h-9 px-2.5 rounded-lg bg-surface border border-hairline text-xs text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                />

                <div className="relative">
                  <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] font-mono text-muted">
                    Rp
                  </span>
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    value={billAmount}
                    onChange={(e) => {
                      const parsed = parseIDRInput(e.target.value);
                      setBillAmount(parsed > 0 ? formatThousandInput(parsed) : '');
                    }}
                    placeholder="Nominal"
                    aria-label="Nominal tagihan"
                    className="w-full h-9 pl-8 pr-2.5 rounded-lg bg-surface border border-hairline text-xs font-mono tabular-nums text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                  />
                </div>

                <div className="relative">
                  <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] text-muted">
                    Tgl
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={31}
                    required
                    value={billDueDay}
                    onChange={(e) => setBillDueDay(e.target.value)}
                    placeholder="Tempo (1-31)"
                    aria-label="Tanggal jatuh tempo (1-31)"
                    className="w-full h-9 pl-9 pr-2.5 rounded-lg bg-surface border border-hairline text-xs font-mono tabular-nums text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                  />
                </div>

                <select
                  aria-label="Rekening pembayar"
                  value={billAccountId}
                  onChange={(e) => setBillAccountId(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg bg-surface border border-hairline text-xs text-primary focus:outline-none focus:border-primary"
                >
                  {mainAccounts.length === 0 ? (
                    <option value="">Belum ada rekening</option>
                  ) : (
                    mainAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name}
                      </option>
                    ))
                  )}
                </select>

                <select
                  aria-label="Kategori tagihan"
                  value={billCategoryId}
                  onChange={(e) => setBillCategoryId(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg bg-surface border border-hairline text-xs text-primary focus:outline-none focus:border-primary"
                >
                  {expenseCategories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>

                <button
                  type="submit"
                  disabled={savingBill}
                  className="sm:col-span-2 w-full h-9 rounded-lg bg-primary text-app text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:opacity-90 active:scale-[0.97] transition-all disabled:opacity-50 cursor-pointer"
                >
                  {savingBill ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>Tambah Tagihan</span>
                </button>
              </div>
            </form>

            {sortedBills.length > 0 && (
              <div className="space-y-1.5 pt-1">
                {sortedBills.map((bill) => {
                  const acc = accounts.find((a) => a.id === bill.accountId);
                  const cat = categories.find((c) => c.id === bill.categoryId);
                  return (
                    <div
                      key={bill.id}
                      className="min-h-[42px] px-2.5 py-1.5 rounded-xl bg-surface-alt border border-hairline flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-semibold text-primary truncate">
                            {bill.name}
                          </span>
                          <span className="shrink-0 text-[10px] font-mono px-1.5 py-0.5 rounded-md bg-surface border border-hairline text-muted">
                            Tgl {bill.dueDay}
                          </span>
                        </div>
                        <p className="text-[10px] sm:text-[11px] text-muted truncate">
                          {acc?.name ?? 'Rekening utama'}
                          {cat ? ` · ${cat.name}` : ''}
                        </p>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <span className="text-xs font-mono tabular-nums font-semibold text-primary">
                          {formatIDR(bill.amount)}
                        </span>
                        <button
                          type="button"
                          onClick={() => void deleteRecurringBill(bill.id)}
                          aria-label={`Hapus tagihan ${bill.name}`}
                          className="h-8 w-8 rounded-lg flex items-center justify-center text-expense hover:bg-expense/10 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Per-Category Budget Caps */}
          <section className="rounded-2xl bg-surface border border-hairline shadow-card p-3.5 sm:p-5 space-y-3 sm:space-y-4">
            <div className="space-y-0.5">
              <h2 className="text-xs sm:text-sm font-semibold text-primary">
                Batas Anggaran per Kategori
              </h2>
              <p className="text-[11px] sm:text-xs text-muted">
                Atur batas bulanan untuk kategori tertentu agar muncul di Beranda.
              </p>
            </div>

            <form
              onSubmit={(e) => void handleSaveCategoryBudget(e)}
              className="grid grid-cols-1 sm:grid-cols-12 gap-2"
            >
              <select
                aria-label="Pilih kategori pengeluaran"
                value={selectedBudgetCatId}
                onChange={(e) => setSelectedBudgetCatId(e.target.value)}
                className="sm:col-span-5 h-9 px-2.5 rounded-lg bg-surface-alt border border-hairline text-xs text-primary focus:outline-none focus:border-primary"
              >
                {expenseCategories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name}
                  </option>
                ))}
              </select>

              <div className="sm:col-span-4 relative">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] font-mono text-muted">
                  Rp
                </span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={catBudgetInput}
                  onChange={(e) => {
                    const parsed = parseIDRInput(e.target.value);
                    setCatBudgetInput(parsed > 0 ? formatThousandInput(parsed) : '');
                  }}
                  placeholder="Batas bulanan"
                  aria-label="Nominal batas anggaran kategori"
                  className="w-full h-9 pl-8 pr-2.5 rounded-lg bg-surface-alt border border-hairline text-xs font-mono tabular-nums text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                />
              </div>

              <button
                type="submit"
                disabled={!selectedBudgetCatId}
                className="sm:col-span-3 h-9 px-3 rounded-lg bg-income text-white dark:text-[#09090B] text-xs font-semibold transition-all duration-150 active:scale-[0.97] hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                Simpan Batas
              </button>
            </form>

            {activeCapList.length > 0 && (
              <div className="space-y-1.5 pt-2 border-t border-hairline">
                {activeCapList.map(({ id, limit, cat }) => (
                  <div
                    key={id}
                    className="min-h-[40px] px-2.5 py-1.5 rounded-xl bg-surface-alt border border-hairline flex items-center justify-between gap-2"
                  >
                    <span className="inline-flex items-center gap-2 text-xs font-medium text-primary truncate">
                      <CategoryIcon name={cat.icon} className="w-4 h-4 text-muted shrink-0" />
                      <span className="truncate">{cat.name}</span>
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-xs font-mono tabular-nums font-semibold text-primary">
                        {formatIDR(limit)}
                      </span>
                      <button
                        type="button"
                        onClick={() => void saveCategoryBudget(id, 0)}
                        aria-label={`Hapus batas ${cat.name}`}
                        className="h-8 w-8 rounded-lg flex items-center justify-center text-expense hover:bg-expense/10 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Custom Category Management */}
          <section className="rounded-2xl bg-surface border border-hairline shadow-card p-3.5 sm:p-5 space-y-3 sm:space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-xs sm:text-sm font-semibold text-primary">Kelola Kategori</h2>
                <p className="text-[11px] sm:text-xs text-muted">
                  Tambah atau hapus kategori transaksi Anda
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-surface-alt border border-hairline">
              {(
                [
                  { key: 'expense', label: `Pengeluaran (${expenseCategories.length})` },
                  { key: 'income', label: `Pemasukan (${incomeCategories.length})` },
                ] as const
              ).map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setCatTab(key);
                    setConfirmDeleteCatId(null);
                  }}
                  className={`min-h-[36px] rounded-lg text-[11px] sm:text-xs font-medium transition-all duration-150 cursor-pointer ${
                    catTab === key
                      ? 'bg-surface text-primary border border-hairline shadow-card'
                      : 'text-muted hover:text-primary'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {catError && (
              <div
                role="alert"
                className="rounded-xl bg-expense/12 border border-expense/30 p-3 text-xs text-expense"
              >
                {catError}
              </div>
            )}

            <form
              onSubmit={(e) => void handleAddCategory(e)}
              className="rounded-xl bg-surface-alt border border-hairline p-2.5 sm:p-3.5 space-y-2.5"
            >
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  required
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  placeholder={`Kategori ${catTab === 'income' ? 'pemasukan' : 'pengeluaran'} baru`}
                  aria-label="Nama kategori baru"
                  className="flex-1 min-w-0 h-9 px-2.5 rounded-lg bg-surface border border-hairline text-xs text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                />
                <button
                  type="submit"
                  disabled={savingCat || !newCatName.trim()}
                  className="h-9 px-3 rounded-lg bg-primary text-app text-xs font-semibold inline-flex items-center gap-1 transition-all duration-150 active:scale-[0.97] disabled:opacity-50 shrink-0 cursor-pointer"
                >
                  {savingCat ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>Tambah</span>
                </button>
              </div>

              <div className="grid grid-cols-6 sm:grid-cols-8 gap-1.5">
                {SELECTABLE_CATEGORY_ICONS.map((iconKey) => {
                  const selected = newCatIcon === iconKey;
                  return (
                    <button
                      key={iconKey}
                      type="button"
                      onClick={() => setNewCatIcon(iconKey)}
                      aria-label={`Pilih ikon ${iconKey}`}
                      className={`h-9 rounded-lg border flex items-center justify-center transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                        selected
                          ? 'bg-pill border-primary text-primary'
                          : 'bg-surface border-hairline text-muted hover:text-primary'
                      }`}
                    >
                      <CategoryIcon name={iconKey} className="w-3.5 h-3.5" />
                    </button>
                  );
                })}
              </div>
            </form>

            <ul className="space-y-1.5">
              {visibleCategories.map((cat) => {
                const isConfirming = confirmDeleteCatId === cat.id;
                const protectedSystem = isSystemCategory(cat.name);
                return (
                  <li
                    key={cat.id}
                    className="min-h-[42px] px-2.5 py-1.5 rounded-xl bg-surface-alt border border-hairline flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${
                          cat.type === 'income'
                            ? 'bg-income/12 border-income/30 text-income'
                            : 'bg-expense/12 border-expense/30 text-expense'
                        }`}
                      >
                        <CategoryIcon name={cat.icon} className="w-3.5 h-3.5" />
                      </span>
                      <span className="text-xs font-medium text-primary truncate">{cat.name}</span>
                    </div>

                    {protectedSystem ? (
                      <span className="shrink-0 px-2 py-0.5 rounded-full bg-surface border border-hairline text-[10px] font-medium text-muted">
                        Sistem
                      </span>
                    ) : isConfirming ? (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteCatId(null)}
                          className="h-8 px-2.5 rounded-lg bg-surface border border-hairline text-[11px] text-primary cursor-pointer"
                        >
                          Batal
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteCategory(cat.id)}
                          className="h-8 px-2.5 rounded-lg bg-expense text-white text-[11px] font-semibold cursor-pointer"
                        >
                          Hapus
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteCatId(cat.id)}
                        aria-label={`Hapus kategori ${cat.name}`}
                        className="h-8 w-8 rounded-lg flex items-center justify-center text-muted hover:text-expense hover:bg-expense/10 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
