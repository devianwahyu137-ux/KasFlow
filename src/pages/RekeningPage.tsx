import { useEffect, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Archive,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Scale,
  Wallet,
  X,
} from 'lucide-react';
import {
  ACCOUNT_COLORS,
  ACCOUNT_TYPE_LABELS,
  AccountTypeIcon,
  BANK_PRESETS,
  CategoryIcon,
  ONBOARDING_BANK_PRESETS,
  type BankPreset,
} from '../components/CategoryIcon';
import { PocketModal } from '../components/PocketModal';
import {
  QuickTransactionModal,
  type QuickTransactionPrefill,
} from '../components/QuickTransactionModal';
import { useAccounts, type MainAccountSummary } from '../hooks/useAccounts';
import { usePreferences } from '../hooks/usePreferences';
import {
  computeMonthlySavingsRecommendation,
  formatIDR,
  formatThousandInput,
  getPocketProgress,
  parseIDRInput,
  resolveSavingsPurposeDefaults,
} from '../lib/supabase';
import type { Account, AccountType } from '../types/database';

const ACCOUNT_TYPES: AccountType[] = ['bank', 'ewallet', 'cash'];

export function RekeningPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    mainAccounts,
    pockets,
    archivedPockets,
    pocketsByParent,
    accountMap,
    totalFreeBalance,
    totalAllocatedBalance,
    totalPhysicalBalance,
    loading,
    error,
    refetch,
    createAccount,
    updateAccount,
    createPocket,
    updatePocket,
    reconcileAccount,
    resetRoutinePocket,
    archivePocket,
  } = useAccounts();
  const { savingsMeta, saveSavingsMeta } = usePreferences();

  const [formOpen, setFormOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<MainAccountSummary | null>(null);
  const [name, setName] = useState('');
  const [accountType, setAccountType] = useState<AccountType>('bank');
  const [initialBalanceInput, setInitialBalanceInput] = useState('');
  const [color, setColor] = useState<string>(ACCOUNT_COLORS[0]);
  const [formError, setFormError] = useState<string | null>(null);
  const [savingForm, setSavingForm] = useState(false);

  const [reconcilingAccount, setReconcilingAccount] = useState<MainAccountSummary | null>(null);
  const [actualInput, setActualInput] = useState('');
  const [reconcileNote, setReconcileNote] = useState('Penyesuaian Saldo');
  const [reconcileError, setReconcileError] = useState<string | null>(null);
  const [savingReconcile, setSavingReconcile] = useState(false);

  const [pocketModalOpen, setPocketModalOpen] = useState(false);
  const [pocketParentId, setPocketParentId] = useState<string | undefined>(undefined);
  const [pocketPresetKey, setPocketPresetKey] = useState<string | null>(null);
  const [editingPocket, setEditingPocket] = useState<Account | null>(null);

  const [pocketAction, setPocketAction] = useState<{
    mode: 'reset' | 'archive';
    pocket: Account;
  } | null>(null);
  const [returnToParent, setReturnToParent] = useState(true);
  const [runningPocketAction, setRunningPocketAction] = useState(false);
  const [pocketActionError, setPocketActionError] = useState<string | null>(null);

  const [txPrefill, setTxPrefill] = useState<QuickTransactionPrefill | null>(null);
  const [archivedOpen, setArchivedOpen] = useState(false);

  // Support 1-tap bank & savings onboarding launched from BerandaPage via router state.
  useEffect(() => {
    const state = location.state as {
      presetBank?: BankPreset;
      openNewSavings?: boolean;
      presetSavingsKey?: string;
    } | null;
    if (!state) return;

    if (state.presetBank) {
      openCreateModal(state.presetBank);
      navigate('/rekening', { replace: true, state: null });
      return;
    }

    if ((state.openNewSavings || state.presetSavingsKey) && mainAccounts.length > 0) {
      setEditingPocket(null);
      setPocketParentId(mainAccounts[0].id);
      setPocketPresetKey(state.presetSavingsKey ?? null);
      setPocketModalOpen(true);
      navigate('/rekening', { replace: true, state: null });
    }
  }, [location.state, navigate, mainAccounts]);

  useEffect(() => {
    if (!formOpen && !reconcilingAccount && !pocketAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFormOpen(false);
        setReconcilingAccount(null);
        setPocketAction(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [formOpen, reconcilingAccount, pocketAction]);

  function openCreateModal(preset?: BankPreset) {
    setEditingAccount(null);
    setName(preset?.name ?? '');
    setAccountType(preset?.type ?? 'bank');
    setInitialBalanceInput('');
    setColor(preset?.color ?? ACCOUNT_COLORS[0]);
    setFormError(null);
    setFormOpen(true);
  }

  function openEditModal(account: MainAccountSummary) {
    setEditingAccount(account);
    setName(account.name);
    setAccountType(account.type);
    setInitialBalanceInput('');
    setColor(account.color ?? ACCOUNT_COLORS[0]);
    setFormError(null);
    setFormOpen(true);
  }

  function openReconcileModal(account: MainAccountSummary) {
    setReconcilingAccount(account);
    setActualInput(formatThousandInput(account.freeBalance, true));
    setReconcileNote('Penyesuaian Saldo');
    setReconcileError(null);
  }

  function openCreatePocket(parentId: string, presetKey: string | null = null) {
    setEditingPocket(null);
    setPocketParentId(parentId);
    setPocketPresetKey(presetKey);
    setPocketModalOpen(true);
  }

  function openEditPocket(pocket: Account) {
    setEditingPocket(pocket);
    setPocketParentId(pocket.parent_account_id ?? undefined);
    setPocketPresetKey(null);
    setPocketModalOpen(true);
  }

  function openPocketConfirm(mode: 'reset' | 'archive', pocket: Account) {
    setPocketAction({ mode, pocket });
    setReturnToParent(true);
    setPocketActionError(null);
  }

  async function handleSaveAccount(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setFormError('Nama rekening wajib diisi.');
      return;
    }

    setSavingForm(true);
    setFormError(null);

    const err = editingAccount
      ? await updateAccount(editingAccount.id, { name: trimmed, type: accountType, color })
      : await createAccount({
          name: trimmed,
          type: accountType,
          initialBalance: parseIDRInput(initialBalanceInput),
          color,
        });

    setSavingForm(false);
    if (err) {
      setFormError(err);
      return;
    }
    setFormOpen(false);
  }

  async function handleReconcileSubmit(e: FormEvent) {
    e.preventDefault();
    if (!reconcilingAccount) return;

    setSavingReconcile(true);
    setReconcileError(null);

    const actualBalance = parseIDRInput(actualInput);
    const err = await reconcileAccount(reconcilingAccount.id, actualBalance, reconcileNote);

    setSavingReconcile(false);
    if (err) {
      setReconcileError(err);
      return;
    }
    setReconcilingAccount(null);
  }

  async function handleConfirmPocketAction() {
    if (!pocketAction) return;
    setRunningPocketAction(true);
    setPocketActionError(null);

    const err =
      pocketAction.mode === 'reset'
        ? await resetRoutinePocket(pocketAction.pocket.id, returnToParent)
        : await archivePocket(pocketAction.pocket.id);

    if (!err && pocketAction.mode === 'archive') {
      void saveSavingsMeta(pocketAction.pocket.id, null);
    }

    setRunningPocketAction(false);
    if (err) {
      setPocketActionError(err);
      return;
    }
    setPocketAction(null);
  }

  const actualBalancePreview = parseIDRInput(actualInput);
  const reconcileDiff = reconcilingAccount
    ? actualBalancePreview - reconcilingAccount.freeBalance
    : 0;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4 lg:gap-6 items-start">
      {/* Left Summary Column */}
      <div className="lg:col-span-4 space-y-2.5 sm:space-y-4">
        <section className="rounded-2xl bg-surface bg-gradient-to-br from-emerald-500/10 via-transparent to-slate-500/5 border border-hairline shadow-card p-3 sm:p-5 space-y-2.5 sm:space-y-3">
          <div className="space-y-0.5">
            <p className="text-[11px] sm:text-xs font-medium text-muted">Saldo Fisik Gabungan</p>
            <p className="text-xl sm:text-2xl font-bold tracking-tight text-primary font-mono tabular-nums">
              {formatIDR(totalPhysicalBalance)}
            </p>
          </div>

          {mainAccounts.length > 0 && (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => openCreatePocket(mainAccounts[0].id)}
                className="min-h-[38px] sm:min-h-[42px] px-2.5 rounded-xl bg-income/12 border border-income/30 text-income text-[11px] sm:text-xs font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-all duration-150 active:scale-[0.97] hover:bg-income/20 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 shrink-0" strokeWidth={2.25} aria-hidden="true" />
                <span>+ Tabungan</span>
              </button>
              <button
                type="button"
                onClick={() => openCreateModal()}
                className="min-h-[38px] sm:min-h-[42px] px-2.5 rounded-xl bg-primary text-app text-[11px] sm:text-xs font-semibold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-all duration-150 active:scale-[0.97] hover:opacity-90 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 shrink-0" strokeWidth={2.25} aria-hidden="true" />
                <span>+ Rekening</span>
              </button>
            </div>
          )}

          <div className="pt-2.5 border-t border-hairline space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] sm:text-xs text-muted">Total Saldo Bebas Pakai</span>
              <span className="text-xs sm:text-sm font-semibold text-income font-mono tabular-nums">
                {formatIDR(totalFreeBalance)}
              </span>
            </div>
            {totalAllocatedBalance > 0 && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] sm:text-xs text-muted">Teralokasi di Tabunganku</span>
                <span className="text-xs font-medium text-primary font-mono tabular-nums">
                  {formatIDR(totalAllocatedBalance)}
                </span>
              </div>
            )}
          </div>
        </section>

        <div className="hidden lg:block rounded-2xl bg-surface border border-hairline shadow-card p-4 space-y-2">
          <p className="text-xs font-semibold text-primary">Struktur Rekening &amp; Pocket</p>
          <p className="text-xs text-muted leading-relaxed">
            Saat ini terdapat <span className="font-mono text-primary">{mainAccounts.length}</span>{' '}
            rekening utama dan <span className="font-mono text-primary">{pockets.length}</span>{' '}
            pocket aktif. Gunakan pocket untuk memisahkan dana tujuan tanpa membuka rekening baru.
          </p>
        </div>
      </div>

      {/* Right Main Accounts & Pockets Column */}
      <div className="lg:col-span-8 space-y-2.5 sm:space-y-4">
        {error && (
          <div className="rounded-2xl bg-expense/12 border border-expense/30 p-3 flex items-center justify-between gap-3">
            <p className="text-xs text-expense">{error}</p>
            <button
              type="button"
              onClick={() => void refetch()}
              className="min-h-[44px] shrink-0 px-3 rounded-xl bg-surface border border-hairline text-xs font-medium text-primary transition-all duration-150 active:scale-[0.97] cursor-pointer"
            >
              Coba Lagi
            </button>
          </div>
        )}

        {loading && mainAccounts.length === 0 ? (
          <div className="space-y-3">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="h-32 rounded-2xl bg-surface border border-hairline animate-pulse"
              />
            ))}
          </div>
        ) : mainAccounts.length === 0 ? (
          <section className="rounded-2xl bg-surface border border-hairline shadow-card p-5 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-surface-alt border border-hairline flex items-center justify-center text-income shrink-0">
                <Wallet className="w-5 h-5" strokeWidth={1.75} aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-primary">
                  Mulai Cepat: Pilih Rekening Utama
                </h2>
                <p className="text-xs text-muted">
                  Ketuk salah satu bank atau e-wallet populer di bawah untuk langsung memulai.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {ONBOARDING_BANK_PRESETS.map((preset) => (
                <button
                  key={preset.name}
                  type="button"
                  onClick={() => openCreateModal(preset)}
                  className="min-h-[48px] px-3.5 py-2.5 rounded-xl bg-surface-alt border border-hairline text-left flex items-center gap-2.5 hover:bg-pill transition-all duration-150 active:scale-[0.97] cursor-pointer"
                >
                  <span
                    className="w-8 h-8 rounded-lg border flex items-center justify-center shrink-0"
                    style={{
                      color: preset.color,
                      borderColor: `${preset.color}40`,
                      backgroundColor: `${preset.color}15`,
                    }}
                  >
                    <AccountTypeIcon type={preset.type} className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <span className="block text-xs font-semibold text-primary truncate">
                      {preset.name}
                    </span>
                    <span className="block text-[10px] text-muted">
                      {ACCOUNT_TYPE_LABELS[preset.type]}
                    </span>
                  </div>
                </button>
              ))}

              <button
                type="button"
                onClick={() => openCreateModal()}
                className="min-h-[48px] px-3.5 py-2.5 rounded-xl bg-surface border border-dashed border-hairline text-left flex items-center gap-2 text-xs font-medium text-muted hover:text-primary hover:bg-surface-alt transition-all duration-150 active:scale-[0.97] cursor-pointer"
              >
                <Plus className="w-4 h-4 text-income shrink-0" aria-hidden="true" />
                <span>Rekening Lainnya</span>
              </button>
            </div>
          </section>
        ) : (
          <section className="space-y-3 sm:space-y-4">
            {mainAccounts.map((acc) => {
              const accent = acc.color ?? '#10B981';
              const childPockets = pocketsByParent[acc.id] ?? [];

              return (
                <div key={acc.id} className="space-y-2">
                  <article
                    style={{ borderTopColor: accent }}
                    className="rounded-2xl bg-surface border border-hairline border-t-2 shadow-card p-3 sm:p-4 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className="w-9 h-9 rounded-xl border flex items-center justify-center shrink-0"
                          style={{
                            color: accent,
                            borderColor: `${accent}40`,
                            backgroundColor: `${accent}14`,
                          }}
                        >
                          <AccountTypeIcon type={acc.type} className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <h2 className="text-xs sm:text-sm font-semibold text-primary truncate">
                            {acc.name}
                          </h2>
                          <span
                            className="inline-block mt-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded-md border"
                            style={{
                              color: accent,
                              borderColor: `${accent}35`,
                              backgroundColor: `${accent}12`,
                            }}
                          >
                            {ACCOUNT_TYPE_LABELS[acc.type]}
                          </span>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <p className="text-[10px] sm:text-[11px] text-muted">Saldo Fisik</p>
                        <p className="text-sm sm:text-base font-bold text-primary font-mono tabular-nums tracking-tight">
                          {formatIDR(acc.physicalBalance)}
                        </p>
                      </div>
                    </div>

                    <div className="rounded-xl bg-surface-alt border border-hairline px-2.5 py-1.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] sm:text-xs text-muted">Saldo Bebas Pakai</span>
                        <span className="text-xs font-semibold text-income font-mono tabular-nums">
                          {formatIDR(acc.freeBalance)}
                        </span>
                      </div>
                      {acc.allocatedBalance > 0 && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] sm:text-[11px] text-muted">
                            Tabunganku ({childPockets.length})
                          </span>
                          <span className="text-[11px] text-secondary font-mono tabular-nums">
                            {formatIDR(acc.allocatedBalance)}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        onClick={() => openEditModal(acc)}
                        className="min-h-[36px] px-2 py-1.5 rounded-xl bg-surface-alt border border-hairline text-[11px] font-medium text-primary inline-flex items-center justify-center gap-1 whitespace-nowrap hover:bg-pill transition-all duration-150 active:scale-[0.97] cursor-pointer"
                      >
                        <Pencil className="w-3 h-3 text-muted shrink-0" aria-hidden="true" />
                        <span>Edit</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => openReconcileModal(acc)}
                        className="min-h-[36px] px-2 py-1.5 rounded-xl bg-surface-alt border border-hairline text-[11px] font-medium text-primary inline-flex items-center justify-center gap-1 whitespace-nowrap hover:bg-pill transition-all duration-150 active:scale-[0.97] cursor-pointer"
                      >
                        <Scale className="w-3 h-3 text-transfer shrink-0" aria-hidden="true" />
                        <span>Sesuaikan</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => openCreatePocket(acc.id)}
                        className="min-h-[36px] px-2 py-1.5 rounded-xl bg-surface-alt border border-hairline text-[11px] font-medium text-income inline-flex items-center justify-center gap-1 whitespace-nowrap hover:bg-pill transition-all duration-150 active:scale-[0.97] cursor-pointer"
                      >
                        <Plus className="w-3 h-3 shrink-0" aria-hidden="true" />
                        <span>Tabungan</span>
                      </button>
                    </div>
                  </article>

                  {/* Nested Tabunganku / Pocket Cards */}
                  {childPockets.length > 0 && (
                    <div className="ml-3 space-y-2.5">
                      {childPockets.map((pocket) => {
                        const meta = savingsMeta[pocket.id];
                        const defaults = resolveSavingsPurposeDefaults(
                          meta?.purposeLabel || pocket.name,
                        );
                        const pocketColor = pocket.color ?? defaults.color;
                        const iconName = meta?.icon || pocket.icon || defaults.icon || 'piggy-bank';
                        const purposeLabel =
                          meta?.purposeLabel ||
                          (pocket.pocket_type === 'routine' ? 'Alokasi Rutin' : defaults.purposeLabel);
                        const targetAmount = Number(pocket.target_amount) || 0;
                        const { percent, remaining } = getPocketProgress(pocket.balance, targetAmount);
                        const isRoutine = pocket.pocket_type === 'routine';
                        const monthlyRec =
                          targetAmount > 0 && meta?.targetDate
                            ? computeMonthlySavingsRecommendation(
                                pocket.balance,
                                targetAmount,
                                meta.targetDate,
                              )
                            : null;

                        return (
                          <div
                            key={pocket.id}
                            style={{ borderLeftColor: pocketColor }}
                            className="pl-3 border-l-2"
                          >
                            <div className="rounded-2xl bg-surface border border-hairline shadow-card p-3 space-y-2">
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex items-start gap-2.5 min-w-0">
                                  <div
                                    className="w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 mt-0.5"
                                    style={{
                                      color: pocketColor,
                                      borderColor: `${pocketColor}40`,
                                      backgroundColor: `${pocketColor}14`,
                                    }}
                                  >
                                    <CategoryIcon name={iconName} className="w-4 h-4" />
                                  </div>
                                  <div className="min-w-0 space-y-1">
                                    <h3 className="text-xs sm:text-sm font-semibold text-primary truncate">
                                      {pocket.name}
                                    </h3>
                                    <div className="flex flex-wrap items-center gap-1">
                                      <span
                                        className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md border"
                                        style={{
                                          color: pocketColor,
                                          borderColor: `${pocketColor}35`,
                                          backgroundColor: `${pocketColor}12`,
                                        }}
                                      >
                                        {purposeLabel}
                                      </span>
                                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-surface-alt border border-hairline text-muted">
                                        {targetAmount > 0
                                          ? 'Berbasis Target'
                                          : isRoutine
                                            ? 'Target Rutin'
                                            : 'Bebas Target'}
                                      </span>
                                    </div>
                                  </div>
                                </div>

                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => openEditPocket(pocket)}
                                    aria-label={`Edit ${pocket.name}`}
                                    className="min-h-[36px] px-2.5 rounded-lg bg-surface-alt border border-hairline text-[11px] font-medium text-primary inline-flex items-center gap-1 hover:bg-pill transition-all duration-150 active:scale-[0.97] cursor-pointer"
                                  >
                                    <Pencil className="w-3 h-3 text-muted" aria-hidden="true" />
                                    <span>Edit</span>
                                  </button>

                                  {isRoutine ? (
                                    <button
                                      type="button"
                                      onClick={() => openPocketConfirm('reset', pocket)}
                                      aria-label={`Reset ${pocket.name}`}
                                      title="Reset Pocket Rutin"
                                      className="min-h-[36px] min-w-[36px] rounded-lg bg-surface-alt border border-hairline text-transfer flex items-center justify-center hover:bg-pill transition-all cursor-pointer"
                                    >
                                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => openPocketConfirm('archive', pocket)}
                                      aria-label={`Arsipkan ${pocket.name}`}
                                      title="Arsipkan Tabungan"
                                      className="min-h-[36px] min-w-[36px] rounded-lg bg-surface-alt border border-hairline text-muted hover:text-primary flex items-center justify-center hover:bg-pill transition-all cursor-pointer"
                                    >
                                      <Archive className="w-3.5 h-3.5" aria-hidden="true" />
                                    </button>
                                  )}
                                </div>
                              </div>

                              <div className="space-y-1.5">
                                <div className="flex items-baseline justify-between gap-2 flex-wrap">
                                  <span className="text-sm font-bold text-primary font-mono tabular-nums">
                                    {formatIDR(pocket.balance)}
                                  </span>
                                  {targetAmount > 0 && (
                                    <span className="text-[11px] text-muted font-mono tabular-nums">
                                      / {formatIDR(targetAmount)} ({percent}%)
                                    </span>
                                  )}
                                </div>

                                {targetAmount > 0 && (
                                  <>
                                    <div className="h-1.5 w-full rounded-full bg-pill overflow-hidden">
                                      <div
                                        className="h-full rounded-full transition-all duration-300"
                                        style={{ width: `${percent}%`, backgroundColor: pocketColor }}
                                      />
                                    </div>
                                    <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] text-muted font-mono tabular-nums">
                                      <span>
                                        {remaining > 0
                                          ? `Kurang ${formatIDR(remaining)}`
                                          : 'Target tercapai'}
                                      </span>
                                      {meta?.targetDate && (
                                        <span className="inline-flex items-center gap-1 text-[10px]">
                                          <CalendarClock className="w-3 h-3" aria-hidden="true" />
                                          {meta.targetDate}
                                        </span>
                                      )}
                                    </div>
                                    {monthlyRec && monthlyRec.remainingAmount > 0 && (
                                      <p className="text-[10px] text-income font-medium font-mono tabular-nums">
                                        Rekomendasi: {formatIDR(monthlyRec.monthlyAmount)}/bln ({monthlyRec.monthsRemaining} bln lagi)
                                      </p>
                                    )}
                                  </>
                                )}

                                {meta?.note && (
                                  <p className="text-[11px] text-muted truncate">{meta.note}</p>
                                )}
                              </div>

                              <div className="grid grid-cols-3 gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setTxPrefill({
                                      type: 'transfer',
                                      accountId: acc.id,
                                      toAccountId: pocket.id,
                                      note: `Setor ke ${pocket.name}`,
                                      isOperational: false,
                                    })
                                  }
                                  className="min-h-[36px] px-2 py-1.5 rounded-xl bg-income/10 border border-income/30 text-[11px] font-semibold text-income inline-flex items-center justify-center gap-1 whitespace-nowrap hover:bg-income/20 transition-all duration-150 active:scale-[0.97] cursor-pointer"
                                >
                                  <ArrowDownToLine className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                  <span>+ Setor</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    setTxPrefill({
                                      type: 'transfer',
                                      accountId: pocket.id,
                                      toAccountId: acc.id,
                                      note: `Tarik dari ${pocket.name}`,
                                      isOperational: false,
                                    })
                                  }
                                  className="min-h-[36px] px-2 py-1.5 rounded-xl bg-surface-alt border border-hairline text-[11px] font-semibold text-transfer inline-flex items-center justify-center gap-1 whitespace-nowrap hover:bg-pill transition-all duration-150 active:scale-[0.97] cursor-pointer"
                                >
                                  <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                  <span>Tarik</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    setTxPrefill({
                                      type: 'expense',
                                      accountId: pocket.id,
                                    })
                                  }
                                  className="min-h-[36px] px-2 py-1.5 rounded-xl bg-surface-alt border border-hairline text-[11px] font-medium text-expense inline-flex items-center justify-center gap-1 whitespace-nowrap hover:bg-pill transition-all duration-150 active:scale-[0.97] cursor-pointer"
                                >
                                  <ArrowUpRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                  <span>Pakai</span>
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        )}

        {/* Archived Pockets History */}
        {archivedPockets.length > 0 && (
          <section className="rounded-2xl bg-surface border border-hairline shadow-card p-4 space-y-3">
            <button
              type="button"
              onClick={() => setArchivedOpen((prev) => !prev)}
              className="w-full min-h-[44px] flex items-center justify-between gap-2 text-left cursor-pointer"
            >
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-income" aria-hidden="true" />
                <span className="text-xs font-semibold text-primary">
                  Target Tercapai / Diarsipkan ({archivedPockets.length})
                </span>
              </div>
              {archivedOpen ? (
                <ChevronUp className="w-4 h-4 text-muted" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-4 h-4 text-muted" aria-hidden="true" />
              )}
            </button>

            {archivedOpen && (
              <div className="space-y-2 pt-2 border-t border-hairline">
                {archivedPockets.map((pocket) => {
                  const parentName = pocket.parent_account_id
                    ? accountMap[pocket.parent_account_id]?.name
                    : undefined;
                  return (
                    <div
                      key={pocket.id}
                      className="rounded-xl bg-surface-alt border border-hairline px-3.5 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-primary truncate">{pocket.name}</p>
                        <p className="text-[11px] text-muted truncate">
                          {parentName ? `${parentName} • ` : ''}
                          Target {formatIDR(pocket.target_amount ?? 0)}
                        </p>
                      </div>
                      <span className="shrink-0 inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full bg-income/12 border border-income/30 text-income">
                        <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                        Selesai
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </div>

      {/* Main Account Add / Edit Modal (Unified Bottom Sheet) */}
      {formOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="account-form-title"
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => setFormOpen(false)}
        >
          <div
            className="w-full sm:max-w-[440px] max-h-[90dvh] overflow-y-auto bg-surface border-t sm:border border-hairline shadow-card rounded-t-3xl sm:rounded-2xl p-4 sm:p-5 pb-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sm:hidden w-10 h-1 rounded-full bg-hairline mx-auto -mt-1" aria-hidden="true" />
            <div className="flex items-center justify-between gap-2">
              <h2 id="account-form-title" className="text-base font-semibold text-primary">
                {editingAccount ? 'Edit Rekening' : 'Tambah Rekening Baru'}
              </h2>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                aria-label="Tutup modal rekening"
                className="min-h-[44px] min-w-[44px] -mr-2 rounded-xl flex items-center justify-center text-muted hover:text-primary hover:bg-surface-alt transition-all duration-150 active:scale-[0.97] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {formError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl bg-expense/12 border border-expense/30 p-3 text-xs text-expense"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{formError}</span>
              </div>
            )}

            <form onSubmit={handleSaveAccount} className="space-y-4">
              {!editingAccount && (
                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-muted">
                    Pilih Cepat Bank / E-Wallet
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {BANK_PRESETS.map((preset) => {
                      const active = name === preset.name;
                      return (
                        <button
                          key={preset.name}
                          type="button"
                          onClick={() => {
                            setName(preset.name);
                            setAccountType(preset.type);
                            setColor(preset.color);
                          }}
                          className={`min-h-[40px] px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                            active
                              ? 'bg-pill border-primary text-primary'
                              : 'bg-surface-alt border-hairline text-secondary hover:text-primary'
                          }`}
                        >
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: preset.color }}
                            aria-hidden="true"
                          />
                          <span>{preset.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="acc-name" className="block text-xs font-medium text-muted">
                  Nama Rekening
                </label>
                <input
                  id="acc-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Contoh: Bank Jago, SeaBank, GoPay"
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-surface-alt border border-hairline text-sm text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                />
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-muted">Tipe Rekening</span>
                <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-surface-alt border border-hairline">
                  {ACCOUNT_TYPES.map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setAccountType(t)}
                      className={`min-h-[44px] rounded-lg text-xs font-medium transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                        accountType === t
                          ? 'bg-surface text-primary border border-hairline shadow-card'
                          : 'text-muted hover:text-primary'
                      }`}
                    >
                      {ACCOUNT_TYPE_LABELS[t]}
                    </button>
                  ))}
                </div>
              </div>

              {!editingAccount && (
                <div className="space-y-1.5">
                  <label htmlFor="acc-balance" className="block text-xs font-medium text-muted">
                    Saldo Awal
                  </label>
                  <div className="relative">
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-mono text-muted">
                      Rp
                    </span>
                    <input
                      id="acc-balance"
                      type="text"
                      inputMode="numeric"
                      value={initialBalanceInput}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setInitialBalanceInput(
                          raw === '' ? '' : formatThousandInput(parseIDRInput(raw), true),
                        );
                      }}
                      placeholder="0"
                      className="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl bg-surface-alt border border-hairline text-sm font-mono tabular-nums text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                    />
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-muted">Aksen Warna</span>
                <div className="flex items-center gap-2 flex-wrap">
                  {ACCOUNT_COLORS.map((swatch) => {
                    const selected = color === swatch;
                    return (
                      <button
                        key={swatch}
                        type="button"
                        onClick={() => setColor(swatch)}
                        aria-label={`Pilih warna ${swatch}`}
                        className={`min-h-[44px] min-w-[44px] rounded-xl border flex items-center justify-center transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                          selected ? 'bg-pill border-primary' : 'bg-surface-alt border-hairline'
                        }`}
                      >
                        <span
                          className="w-4 h-4 rounded-full"
                          style={{ backgroundColor: swatch }}
                        />
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="submit"
                disabled={savingForm}
                className="w-full min-h-[48px] rounded-xl bg-primary text-app text-sm font-semibold inline-flex items-center justify-center gap-2 transition-all duration-150 active:scale-[0.97] hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {savingForm && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                <span>{editingAccount ? 'Simpan Perubahan' : 'Simpan Rekening'}</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Reconcile Modal (Unified Bottom Sheet) */}
      {reconcilingAccount && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="reconcile-title"
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => setReconcilingAccount(null)}
        >
          <div
            className="w-full sm:max-w-[440px] max-h-[90dvh] overflow-y-auto bg-surface border-t sm:border border-hairline shadow-card rounded-t-3xl sm:rounded-2xl p-4 sm:p-5 pb-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sm:hidden w-10 h-1 rounded-full bg-hairline mx-auto -mt-1" aria-hidden="true" />
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 id="reconcile-title" className="text-base font-semibold text-primary">
                  Sesuaikan Saldo
                </h2>
                <p className="text-xs text-muted">{reconcilingAccount.name}</p>
              </div>
              <button
                type="button"
                onClick={() => setReconcilingAccount(null)}
                aria-label="Tutup modal penyesuaian saldo"
                className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 rounded-xl flex items-center justify-center text-muted hover:text-primary hover:bg-surface-alt transition-all duration-150 active:scale-[0.97] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl bg-surface-alt border border-hairline p-3 flex items-center justify-between text-xs">
              <span className="text-muted">Saldo Tercatat</span>
              <span className="font-semibold text-primary font-mono tabular-nums">
                {formatIDR(reconcilingAccount.freeBalance)}
              </span>
            </div>

            {reconcileError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl bg-expense/12 border border-expense/30 p-3 text-xs text-expense"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{reconcileError}</span>
              </div>
            )}

            <form onSubmit={handleReconcileSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="actual-balance" className="block text-xs font-medium text-muted">
                  Saldo Aktual di Bank / Dompet
                </label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-mono text-muted">
                    Rp
                  </span>
                  <input
                    id="actual-balance"
                    type="text"
                    inputMode="numeric"
                    value={actualInput}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setActualInput(
                        raw === '' ? '' : formatThousandInput(parseIDRInput(raw), true),
                      );
                    }}
                    placeholder="0"
                    className="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl bg-surface-alt border border-hairline text-base font-bold font-mono tabular-nums text-primary focus:outline-none focus:border-primary"
                  />
                </div>
              </div>

              <div className="rounded-xl bg-surface-alt border border-hairline p-3 flex items-center justify-between text-xs">
                <span className="text-muted">Selisih Otomatis</span>
                <span
                  className={`font-semibold font-mono tabular-nums ${
                    reconcileDiff > 0
                      ? 'text-income'
                      : reconcileDiff < 0
                        ? 'text-expense'
                        : 'text-muted'
                  }`}
                >
                  {reconcileDiff === 0
                    ? 'Saldo sudah sesuai'
                    : `${reconcileDiff > 0 ? '+' : ''}${formatIDR(reconcileDiff)}`}
                </span>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="reconcile-note" className="block text-xs font-medium text-muted">
                  Catatan Penyesuaian
                </label>
                <input
                  id="reconcile-note"
                  type="text"
                  value={reconcileNote}
                  onChange={(e) => setReconcileNote(e.target.value)}
                  placeholder="Penyesuaian Saldo"
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-surface-alt border border-hairline text-sm text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                />
              </div>

              <button
                type="submit"
                disabled={savingReconcile}
                className="w-full min-h-[48px] rounded-xl bg-primary text-app text-sm font-semibold inline-flex items-center justify-center gap-2 transition-all duration-150 active:scale-[0.97] hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {savingReconcile && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                <span>Simpan Penyesuaian</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Pocket Reset / Archive Confirmation Modal (Unified Bottom Sheet) */}
      {pocketAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pocket-action-title"
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => setPocketAction(null)}
        >
          <div
            className="w-full sm:max-w-[440px] max-h-[90dvh] overflow-y-auto bg-surface border-t sm:border border-hairline shadow-card rounded-t-3xl sm:rounded-2xl p-4 sm:p-5 pb-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sm:hidden w-10 h-1 rounded-full bg-hairline mx-auto -mt-1" aria-hidden="true" />
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 id="pocket-action-title" className="text-base font-semibold text-primary">
                  {pocketAction.mode === 'reset' ? 'Reset Pocket Rutin' : 'Arsipkan Pocket'}
                </h2>
                <p className="text-xs text-muted">{pocketAction.pocket.name}</p>
              </div>
              <button
                type="button"
                onClick={() => setPocketAction(null)}
                aria-label="Tutup konfirmasi pocket"
                className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 rounded-xl flex items-center justify-center text-muted hover:text-primary hover:bg-surface-alt transition-all duration-150 active:scale-[0.97] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl bg-surface-alt border border-hairline p-3 flex items-center justify-between text-xs">
              <span className="text-muted">Saldo Pocket Saat Ini</span>
              <span className="font-semibold text-primary font-mono tabular-nums">
                {formatIDR(pocketAction.pocket.balance)}
              </span>
            </div>

            {pocketAction.mode === 'reset' ? (
              <button
                type="button"
                role="switch"
                aria-checked={returnToParent}
                onClick={() => setReturnToParent((prev) => !prev)}
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-surface-alt border border-hairline flex items-center justify-between gap-3 text-left cursor-pointer"
              >
                <div>
                  <p className="text-xs font-medium text-primary">
                    Kembalikan sisa saldo ke rekening induk
                  </p>
                  <p className="text-[11px] text-muted">
                    Mencatat transfer balik dan mengosongkan saldo pocket.
                  </p>
                </div>
                <span
                  className={`w-10 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                    returnToParent ? 'bg-income' : 'bg-hairline'
                  }`}
                >
                  <span
                    className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                      returnToParent ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </span>
              </button>
            ) : (
              <p className="text-xs text-muted leading-relaxed">
                {pocketAction.pocket.balance > 0
                  ? `Sisa saldo sebesar ${formatIDR(pocketAction.pocket.balance)} akan dikembalikan otomatis ke rekening induk sebelum pocket diarsipkan.`
                  : 'Pocket akan diarsipkan dan disembunyikan dari daftar aktif.'}
              </p>
            )}

            {pocketActionError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl bg-expense/12 border border-expense/30 p-3 text-xs text-expense"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{pocketActionError}</span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={runningPocketAction}
                onClick={() => setPocketAction(null)}
                className="min-h-[44px] rounded-xl bg-surface-alt border border-hairline text-xs font-medium text-primary transition-all duration-150 active:scale-[0.97] cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={runningPocketAction}
                onClick={() => void handleConfirmPocketAction()}
                className={`min-h-[44px] rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all duration-150 active:scale-[0.97] disabled:opacity-50 cursor-pointer ${
                  pocketAction.mode === 'reset'
                    ? 'bg-transfer text-white dark:text-[#09090B]'
                    : 'bg-primary text-app'
                }`}
              >
                {runningPocketAction && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                )}
                <span>{pocketAction.mode === 'reset' ? 'Ya, Reset' : 'Ya, Arsipkan'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <PocketModal
        open={pocketModalOpen}
        onClose={() => {
          setPocketModalOpen(false);
          setPocketPresetKey(null);
        }}
        mainAccounts={mainAccounts}
        initialParentId={pocketParentId}
        initialPresetKey={pocketPresetKey}
        editingPocket={editingPocket}
        editingMeta={editingPocket ? (savingsMeta[editingPocket.id] ?? null) : null}
        onCreatePocket={createPocket}
        onUpdatePocket={updatePocket}
        onSaveSavingsMeta={saveSavingsMeta}
      />

      {txPrefill && (
        <QuickTransactionModal
          open={Boolean(txPrefill)}
          onClose={() => setTxPrefill(null)}
          prefill={txPrefill}
        />
      )}
    </div>
  );
}
