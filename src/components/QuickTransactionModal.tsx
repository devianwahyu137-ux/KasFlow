import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertCircle, BookmarkPlus, Check, HandCoins, Loader2, Wallet, X, Zap } from 'lucide-react';
import { CategoryIcon } from './CategoryIcon';
import { useAccounts } from '../hooks/useAccounts';
import { useCategories } from '../hooks/useCategories';
import { usePreferences } from '../hooks/usePreferences';
import { usePresets } from '../hooks/usePresets';
import {
  emitDataChanged,
  formatIDR,
  formatThousandInput,
  isNonOperationalCategoryName,
  parseIDRInput,
  supabase,
} from '../lib/supabase';
import type { Category, Transaction, TransactionPreset, TransactionType } from '../types/database';

export interface QuickTransactionPrefill {
  type?: TransactionType;
  accountId?: string;
  toAccountId?: string;
  amount?: number;
  categoryId?: string | null;
  note?: string;
  isOperational?: boolean;
}

const QUICK_AMOUNTS = [
  { label: '+10rb', value: 10_000 },
  { label: '+25rb', value: 25_000 },
  { label: '+50rb', value: 50_000 },
  { label: '+100rb', value: 100_000 },
] as const;

const ADMIN_FEE_PRESETS = [
  { label: 'Gratis', value: 0 },
  { label: 'Rp2.500', value: 2_500 },
  { label: 'Rp6.500', value: 6_500 },
] as const;

const MODE_META: Record<
  TransactionType,
  {
    label: string;
    submitLabel: string;
    textClass: string;
    dotClass: string;
    submitClass: string;
    activeBorderClass: string;
  }
> = {
  expense: {
    label: 'Pengeluaran',
    submitLabel: 'Simpan Pengeluaran',
    textClass: 'text-expense',
    dotClass: 'bg-expense',
    submitClass: 'bg-expense text-white',
    activeBorderClass: 'border-expense',
  },
  income: {
    label: 'Pemasukan',
    submitLabel: 'Simpan Pemasukan',
    textClass: 'text-income',
    dotClass: 'bg-income',
    submitClass: 'bg-income text-white dark:text-[#09090B]',
    activeBorderClass: 'border-income',
  },
  transfer: {
    label: 'Transfer',
    submitLabel: 'Simpan Transfer',
    textClass: 'text-transfer',
    dotClass: 'bg-transfer',
    submitClass: 'bg-transfer text-white dark:text-[#09090B]',
    activeBorderClass: 'border-transfer',
  },
};

function toLocalDateTimeInput(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function QuickTransactionModal({
  open,
  onClose,
  prefill,
  editingTransaction,
}: {
  open: boolean;
  onClose: () => void;
  prefill?: QuickTransactionPrefill;
  editingTransaction?: Transaction | null;
}) {
  const navigate = useNavigate();
  const { mainAccounts, pocketsByParent, accountMap, loading: accountsLoading } = useAccounts();
  const { incomeCategories, expenseCategories } = useCategories();
  const { presets, createPreset, deletePreset } = usePresets();
  const { addReceivable } = usePreferences();

  const isEditing = Boolean(editingTransaction);

  const [mode, setMode] = useState<TransactionType>('expense');
  const [amount, setAmount] = useState(0);
  const [accountId, setAccountId] = useState('');
  const [toAccountId, setToAccountId] = useState('');
  const [adminFee, setAdminFee] = useState(0);
  const [passThroughExpense, setPassThroughExpense] = useState(false);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [isOperational, setIsOperational] = useState(true);
  const [note, setNote] = useState('');
  const [txDateLocal, setTxDateLocal] = useState(() => toLocalDateTimeInput());
  const [markAsReceivable, setMarkAsReceivable] = useState(false);
  const [receivablePerson, setReceivablePerson] = useState('');
  const [saveAsPreset, setSaveAsPreset] = useState(false);
  const [presetTitle, setPresetTitle] = useState('');
  const [managingPresets, setManagingPresets] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const selectableAccounts = useMemo(() => {
    const ordered: { id: string; label: string; balance: number; isPocket: boolean }[] = [];
    const seen = new Set<string>();
    for (const main of mainAccounts) {
      ordered.push({
        id: main.id,
        label: main.name,
        balance: main.freeBalance,
        isPocket: false,
      });
      seen.add(main.id);
      for (const pocket of pocketsByParent[main.id] ?? []) {
        ordered.push({
          id: pocket.id,
          label: `${pocket.name} · ${main.name}`,
          balance: pocket.balance,
          isPocket: true,
        });
        seen.add(pocket.id);
      }
    }
    // Preserve original account(s) when editing a transaction linked to an archived pocket.
    if (editingTransaction) {
      for (const id of [editingTransaction.account_id, editingTransaction.to_account_id]) {
        if (id && !seen.has(id) && accountMap[id]) {
          const archived = accountMap[id];
          ordered.push({
            id: archived.id,
            label: `${archived.name} (Arsip)`,
            balance: archived.balance,
            isPocket: archived.parent_account_id !== null,
          });
          seen.add(id);
        }
      }
    }
    return ordered;
  }, [mainAccounts, pocketsByParent, editingTransaction, accountMap]);

  useEffect(() => {
    if (!open) return;
    if (editingTransaction) {
      setMode(editingTransaction.type);
      setAmount(editingTransaction.amount);
      setAccountId(editingTransaction.account_id);
      setToAccountId(editingTransaction.to_account_id ?? '');
      setAdminFee(0);
      setPassThroughExpense(false);
      setCategoryId(editingTransaction.category_id);
      setIsOperational(editingTransaction.is_operational);
      setNote(editingTransaction.note ?? '');
      const parsed = new Date(editingTransaction.transaction_date);
      setTxDateLocal(toLocalDateTimeInput(Number.isNaN(parsed.getTime()) ? new Date() : parsed));
    } else {
      setMode(prefill?.type ?? 'expense');
      setAmount(prefill?.amount ?? 0);
      setAccountId(prefill?.accountId ?? '');
      setToAccountId(prefill?.toAccountId ?? '');
      setAdminFee(0);
      setPassThroughExpense(false);
      setCategoryId(prefill?.categoryId ?? null);
      const allCats = [...expenseCategories, ...incomeCategories];
      const matchedCatName = prefill?.categoryId
        ? allCats.find((c) => c.id === prefill.categoryId)?.name
        : undefined;
      setIsOperational(prefill?.isOperational ?? !isNonOperationalCategoryName(matchedCatName));
      setNote(prefill?.note ?? '');
      setTxDateLocal(toLocalDateTimeInput());
    }
    setMarkAsReceivable(false);
    setReceivablePerson('');
    setSaveAsPreset(false);
    setPresetTitle('');
    setManagingPresets(false);
    setErrorMsg(null);
  }, [open, prefill, editingTransaction]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || selectableAccounts.length === 0) return;
    const hasAccount = selectableAccounts.some((a) => a.id === accountId);
    const activeFrom = hasAccount ? accountId : selectableAccounts[0].id;
    if (activeFrom !== accountId) setAccountId(activeFrom);

    const hasTo = selectableAccounts.some((a) => a.id === toAccountId && a.id !== activeFrom);
    if (!hasTo) {
      const fallbackTo = selectableAccounts.find((a) => a.id !== activeFrom)?.id ?? '';
      setToAccountId(fallbackTo);
    }
  }, [open, selectableAccounts, accountId, toAccountId]);

  const showCategoryGrid =
    mode === 'expense' || mode === 'income' || (!isEditing && mode === 'transfer' && passThroughExpense);
  const activeCategories = useMemo(
    () => (mode === 'income' ? incomeCategories : expenseCategories),
    [mode, incomeCategories, expenseCategories],
  );

  useEffect(() => {
    if (!open || !showCategoryGrid) return;
    if (activeCategories.length === 0) {
      setCategoryId(null);
      return;
    }
    if (!categoryId || !activeCategories.some((c) => c.id === categoryId)) {
      setCategoryId(activeCategories[0].id);
    }
  }, [open, showCategoryGrid, activeCategories, categoryId]);

  if (!open) return null;

  const currentMeta = MODE_META[mode];
  const needsTwoAccounts = mode === 'transfer' && selectableAccounts.length < 2;

  function handleSelectFromAccount(nextId: string) {
    setAccountId(nextId);
    if (nextId === toAccountId) {
      const alt = selectableAccounts.find((a) => a.id !== nextId)?.id ?? '';
      setToAccountId(alt);
    }
  }

  function handleSelectCategory(cat: Category) {
    setCategoryId(cat.id);
    if (!isEditing) {
      setIsOperational(!isNonOperationalCategoryName(cat.name));
    }
  }

  function applyPreset(preset: TransactionPreset) {
    setMode(preset.type);
    setAmount(preset.amount);
    if (selectableAccounts.some((a) => a.id === preset.account_id)) {
      setAccountId(preset.account_id);
    }
    if (preset.to_account_id && selectableAccounts.some((a) => a.id === preset.to_account_id)) {
      setToAccountId(preset.to_account_id);
    }
    setPassThroughExpense(preset.type === 'transfer' && Boolean(preset.category_id));
    setCategoryId(preset.category_id);
    setIsOperational(preset.is_operational);
    setNote(preset.note ?? '');
    setErrorMsg(null);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (selectableAccounts.length === 0) {
      setErrorMsg('Tambahkan rekening terlebih dahulu sebelum mencatat transaksi.');
      return;
    }
    if (amount <= 0) {
      setErrorMsg('Masukkan nominal transaksi lebih dari Rp 0.');
      return;
    }
    if (mode === 'transfer' && (!toAccountId || toAccountId === accountId)) {
      setErrorMsg('Pilih rekening atau pocket tujuan yang berbeda dari sumber dana.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);

    const parsedDate = txDateLocal ? new Date(txDateLocal) : new Date();
    const isoDate = Number.isNaN(parsedDate.getTime())
      ? new Date().toISOString()
      : parsedDate.toISOString();

    if (editingTransaction) {
      const { error: rpcError } = await supabase.rpc('update_transaction_and_adjust', {
        p_transaction_id: editingTransaction.id,
        p_type: mode,
        p_amount: amount,
        p_account_id: accountId,
        p_to_account_id: mode === 'transfer' ? toAccountId : null,
        p_category_id: showCategoryGrid ? categoryId : null,
        p_is_operational: isOperational,
        p_note: note.trim() || null,
        p_transaction_date: isoDate,
      });

      setSubmitting(false);
      if (rpcError) {
        setErrorMsg(rpcError.message);
        return;
      }

      emitDataChanged();
      onClose();
      return;
    }

    const effectiveNote =
      mode === 'expense' && markAsReceivable && receivablePerson.trim()
        ? note.trim()
          ? `${note.trim()} (Talangan: ${receivablePerson.trim()})`
          : `Dana Talangan: ${receivablePerson.trim()}`
        : note.trim() || null;

    const { error: rpcError } = await supabase.rpc('record_transaction', {
      p_type: mode,
      p_amount: amount,
      p_account_id: accountId,
      p_to_account_id: mode === 'transfer' ? toAccountId : null,
      p_category_id: showCategoryGrid ? categoryId : null,
      p_is_operational: isOperational,
      p_note: effectiveNote,
      p_transaction_date: isoDate,
      p_admin_fee: mode === 'transfer' ? adminFee : 0,
      p_pass_through_expense: mode === 'transfer' ? passThroughExpense : false,
    });

    if (rpcError) {
      setSubmitting(false);
      setErrorMsg(rpcError.message);
      return;
    }

    if (mode === 'expense' && markAsReceivable) {
      await addReceivable({
        personName: receivablePerson.trim() || note.trim() || 'Teman',
        amount,
        note: note.trim(),
      });
    }

    if (saveAsPreset) {
      const selectedCatName = activeCategories.find((c) => c.id === categoryId)?.name;
      const derivedTitle =
        presetTitle.trim() || note.trim() || selectedCatName || currentMeta.label;
      const presetErr = await createPreset({
        title: derivedTitle,
        type: mode,
        amount,
        accountId,
        toAccountId: mode === 'transfer' ? toAccountId : null,
        categoryId: showCategoryGrid ? categoryId : null,
        isOperational,
        note: note.trim() || null,
      });
      if (presetErr) {
        setSubmitting(false);
        emitDataChanged();
        setErrorMsg(`Transaksi tersimpan, tetapi gagal menyimpan template: ${presetErr}`);
        return;
      }
    }

    setSubmitting(false);
    emitDataChanged();
    onClose();
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="quick-tx-title"
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-[440px] max-h-[92dvh] overflow-y-auto bg-surface border-t sm:border border-hairline shadow-card rounded-t-3xl sm:rounded-2xl p-3.5 sm:p-5 pb-5 space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sm:hidden w-10 h-1 rounded-full bg-hairline mx-auto -mt-1" aria-hidden="true" />
        <div className="flex items-center justify-between gap-2">
          <h2 id="quick-tx-title" className="text-sm sm:text-base font-semibold text-primary">
            {isEditing ? 'Edit Transaksi' : 'Catat Transaksi'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup modal transaksi"
            className="min-h-[38px] min-w-[38px] -mr-1 rounded-xl flex items-center justify-center text-muted hover:text-primary hover:bg-surface-alt transition-all duration-150 active:scale-[0.97] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 1-Tap Presets Strip (Create mode only) */}
        {!isEditing && presets.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted">
                <Zap className="w-3 h-3 text-transfer" aria-hidden="true" />
                <span>Template Cepat</span>
              </span>
              <button
                type="button"
                onClick={() => setManagingPresets((prev) => !prev)}
                className="min-h-[44px] -my-3 px-2 text-[11px] font-medium text-muted hover:text-primary cursor-pointer"
              >
                {managingPresets ? 'Selesai' : 'Kelola'}
              </button>
            </div>

            <div className="flex items-center gap-2 overflow-x-auto pb-1 pr-4">
              {presets.map((preset) => {
                const presetMeta = MODE_META[preset.type];
                return (
                  <div
                    key={preset.id}
                    className="shrink-0 inline-flex items-center rounded-xl bg-surface-alt border border-hairline"
                  >
                    <button
                      type="button"
                      onClick={() => applyPreset(preset)}
                      className="min-h-[44px] px-3 py-1.5 flex items-center gap-2 text-left hover:bg-pill rounded-xl transition-all duration-150 active:scale-[0.97] cursor-pointer"
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${presetMeta.dotClass}`}
                        aria-hidden="true"
                      />
                      <span className="text-xs font-medium text-primary">{preset.title}</span>
                      <span className="text-[11px] font-mono tabular-nums text-muted">
                        {formatIDR(preset.amount)}
                      </span>
                    </button>
                    {managingPresets && (
                      <button
                        type="button"
                        onClick={() => void deletePreset(preset.id)}
                        aria-label={`Hapus template ${preset.title}`}
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center text-expense hover:bg-expense/10 rounded-r-xl border-l border-hairline cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 3-Mode Segmented Control */}
        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-surface-alt border border-hairline">
          {(['expense', 'income', 'transfer'] as TransactionType[]).map((t) => {
            const active = mode === t;
            const meta = MODE_META[t];
            return (
              <button
                key={t}
                type="button"
                onClick={() => {
                  setMode(t);
                  setErrorMsg(null);
                }}
                className={`min-h-[44px] rounded-lg text-xs font-semibold transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                  active
                    ? `bg-surface border border-hairline shadow-card ${meta.textClass}`
                    : 'text-muted hover:text-primary'
                }`}
              >
                {meta.label}
              </button>
            );
          })}
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl bg-expense/12 border border-expense/30 p-3 text-xs text-expense"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}

        {!accountsLoading && selectableAccounts.length === 0 ? (
          <div className="rounded-2xl bg-surface-alt border border-hairline p-5 text-center space-y-3">
            <Wallet className="w-6 h-6 mx-auto text-muted" aria-hidden="true" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-primary">Belum ada rekening</p>
              <p className="text-xs text-muted">
                Buat minimal satu rekening di tab Rekening sebelum mencatat transaksi.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                onClose();
                navigate('/rekening');
              }}
              className="min-h-[44px] px-4 rounded-xl bg-primary text-app text-xs font-semibold transition-all duration-150 active:scale-[0.97] cursor-pointer"
            >
              Buka Halaman Rekening
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3">
            {/* Tactile Amount Input */}
            <div className="rounded-2xl bg-surface-alt border border-hairline p-3 space-y-2">
              <label htmlFor="quick-amount" className="block text-[11px] font-medium text-muted">
                Nominal
              </label>
              <div className="flex items-baseline gap-2">
                <span className={`text-base sm:text-lg font-semibold font-mono ${currentMeta.textClass}`}>
                  Rp
                </span>
                <input
                  id="quick-amount"
                  type="text"
                  inputMode="numeric"
                  autoFocus
                  value={formatThousandInput(amount)}
                  onChange={(e) => setAmount(parseIDRInput(e.target.value))}
                  placeholder="0"
                  className="w-full bg-transparent text-2xl sm:text-3xl font-bold font-mono tabular-nums text-primary placeholder:text-muted/40 focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-1.5 overflow-x-auto pt-0.5 pr-2">
                {QUICK_AMOUNTS.map(({ label, value }) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => setAmount((prev) => Math.min(prev + value, 999_999_999_999))}
                    className="min-h-[34px] shrink-0 px-2.5 rounded-lg bg-surface border border-hairline text-[11px] font-mono font-medium text-primary hover:bg-pill transition-all duration-150 active:scale-[0.97] cursor-pointer"
                  >
                    {label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setAmount(0)}
                  className="min-h-[34px] shrink-0 px-2.5 rounded-lg bg-surface border border-hairline text-[11px] font-medium text-muted hover:text-primary hover:bg-pill transition-all duration-150 active:scale-[0.97] cursor-pointer"
                >
                  Reset
                </button>
              </div>
            </div>

            {/* Horizontal Account & Pocket Chips */}
            <div className="space-y-2">
              <span className="block text-xs font-medium text-muted">
                {mode === 'transfer' ? 'Dari Rekening / Pocket' : 'Pilih Rekening / Pocket'}
              </span>
              <div className="flex items-center gap-2 overflow-x-auto pb-1 pr-4">
                {selectableAccounts.map((acc) => {
                  const selected = accountId === acc.id;
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      onClick={() => handleSelectFromAccount(acc.id)}
                      className={`min-h-[44px] shrink-0 px-3.5 py-2 rounded-xl border text-left transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                        selected
                          ? 'bg-pill border-primary text-primary'
                          : 'bg-surface-alt border-hairline text-muted hover:text-primary'
                      }`}
                    >
                      <span className="flex items-center gap-1.5 text-xs font-semibold leading-tight">
                        {acc.isPocket && (
                          <span className="text-[9px] font-medium px-1.5 py-0.5 rounded bg-income/15 text-income">
                            Pocket
                          </span>
                        )}
                        <span>{acc.label}</span>
                      </span>
                      <span className="block text-[10px] font-mono tabular-nums text-muted mt-0.5">
                        {formatIDR(acc.balance)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {mode === 'transfer' && (
              <>
                <div className="space-y-2">
                  <span className="block text-xs font-medium text-muted">
                    Ke Rekening / Pocket
                  </span>
                  {needsTwoAccounts ? (
                    <p className="text-xs text-transfer rounded-xl bg-transfer/12 border border-transfer/30 p-3">
                      Butuh minimal 2 rekening atau pocket aktif untuk melakukan transfer.
                    </p>
                  ) : (
                    <div className="flex items-center gap-2 overflow-x-auto pb-1 pr-4">
                      {selectableAccounts.map((acc) => {
                        const isSameSource = acc.id === accountId;
                        const selected = toAccountId === acc.id;
                        return (
                          <button
                            key={acc.id}
                            type="button"
                            disabled={isSameSource}
                            onClick={() => setToAccountId(acc.id)}
                            className={`min-h-[44px] shrink-0 px-3.5 py-2 rounded-xl border text-left transition-all duration-150 active:scale-[0.97] ${
                              isSameSource
                                ? 'bg-surface-alt border-hairline text-muted/40 opacity-40 cursor-not-allowed'
                                : selected
                                  ? 'bg-pill border-transfer text-primary cursor-pointer'
                                  : 'bg-surface-alt border-hairline text-muted hover:text-primary cursor-pointer'
                            }`}
                          >
                            <span className="flex items-center gap-1.5 text-xs font-semibold leading-tight">
                              {acc.isPocket && (
                                <span className="text-[9px] font-medium px-1.5 py-0.5 rounded bg-income/15 text-income">
                                  Pocket
                                </span>
                              )}
                              <span>{acc.label}</span>
                            </span>
                            <span className="block text-[10px] font-mono tabular-nums text-muted mt-0.5">
                              {formatIDR(acc.balance)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Create-only Transfer Power Features */}
                {!isEditing && (
                  <>
                    <div className="rounded-xl bg-surface-alt border border-hairline p-3 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor="admin-fee" className="text-xs font-medium text-muted">
                          Biaya Admin (Opsional)
                        </label>
                        <div className="relative w-32">
                          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-mono text-muted">
                            Rp
                          </span>
                          <input
                            id="admin-fee"
                            type="text"
                            inputMode="numeric"
                            value={formatThousandInput(adminFee)}
                            onChange={(e) => setAdminFee(parseIDRInput(e.target.value))}
                            placeholder="0"
                            className="w-full min-h-[44px] pl-8 pr-2.5 rounded-lg bg-surface border border-hairline text-right text-xs font-mono tabular-nums text-primary focus:outline-none focus:border-primary"
                          />
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {ADMIN_FEE_PRESETS.map(({ label, value }) => {
                          const active = adminFee === value;
                          return (
                            <button
                              key={label}
                              type="button"
                              onClick={() => setAdminFee(value)}
                              className={`min-h-[44px] flex-1 rounded-lg border text-xs font-medium transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                                active
                                  ? 'bg-pill border-transfer text-primary'
                                  : 'bg-surface border-hairline text-muted hover:text-primary'
                              }`}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={passThroughExpense}
                      onClick={() => setPassThroughExpense((prev) => !prev)}
                      className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-3 text-left transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                        passThroughExpense
                          ? 'bg-pill border-expense/60'
                          : 'bg-surface-alt border-hairline'
                      }`}
                    >
                      <div>
                        <p className="text-xs font-medium text-primary">
                          Langsung Catat sebagai Pengeluaran
                        </p>
                        <p className="text-[11px] text-muted">
                          Cocok saat top-up ke rekening bayar lalu langsung dipakai belanja
                        </p>
                      </div>
                      <span
                        className={`w-10 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                          passThroughExpense ? 'bg-expense' : 'bg-hairline'
                        }`}
                      >
                        <span
                          className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                            passThroughExpense ? 'translate-x-4' : 'translate-x-0'
                          }`}
                        />
                      </span>
                    </button>
                  </>
                )}
              </>
            )}

            {/* Category Grid */}
            {showCategoryGrid && (
              <div className="space-y-1.5">
                <span className="block text-[11px] sm:text-xs font-medium text-muted">Kategori</span>
                <div className="grid grid-cols-4 gap-1.5">
                  {activeCategories.map((cat) => {
                    const selected = categoryId === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => handleSelectCategory(cat)}
                        className={`min-h-[54px] px-1 py-1.5 rounded-xl border flex flex-col items-center justify-center gap-1 text-center transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                          selected
                            ? `bg-pill ${currentMeta.activeBorderClass} text-primary`
                            : 'bg-surface-alt border-hairline text-muted hover:text-primary'
                        }`}
                      >
                        <CategoryIcon name={cat.icon} className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                        <span className="text-[10px] leading-tight line-clamp-2">{cat.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Operational toggle + Note + Date */}
            <div className="space-y-2.5">
              <button
                type="button"
                role="switch"
                aria-checked={isOperational}
                onClick={() => setIsOperational((prev) => !prev)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-surface-alt border border-hairline flex items-center justify-between gap-2 text-left transition-all duration-150 active:scale-[0.97] cursor-pointer"
              >
                <span className="text-xs font-medium text-primary">Arus Kas Operasional</span>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium border ${
                    isOperational
                      ? 'bg-income/12 border-income/30 text-income'
                      : 'bg-pill border-hairline text-muted'
                  }`}
                >
                  {isOperational && <Check className="w-3 h-3" aria-hidden="true" />}
                  <span>{isOperational ? 'Aktif' : 'Non-Op'}</span>
                </span>
              </button>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  aria-label="Catatan transaksi"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Catatan singkat (opsional)"
                  className="w-full h-9 sm:h-10 px-3 rounded-lg bg-surface-alt border border-hairline text-xs text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                />
                <input
                  type="datetime-local"
                  aria-label="Tanggal dan waktu transaksi"
                  value={txDateLocal}
                  onChange={(e) => setTxDateLocal(e.target.value)}
                  className="w-full h-9 sm:h-10 px-2.5 rounded-lg bg-surface-alt border border-hairline text-xs font-mono text-primary focus:outline-none focus:border-primary"
                />
              </div>
            </div>

            {/* Dana Talangan / Piutang Teman (Expense Create Mode) */}
            {!isEditing && mode === 'expense' && (
              <div className="rounded-xl bg-surface-alt border border-hairline p-3 space-y-2.5">
                <button
                  type="button"
                  role="switch"
                  aria-checked={markAsReceivable}
                  onClick={() =>
                    setMarkAsReceivable((prev) => {
                      const next = !prev;
                      if (next && !isEditing) setIsOperational(false);
                      return next;
                    })
                  }
                  className="w-full min-h-[44px] flex items-center justify-between gap-2 text-left cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2 text-xs font-medium text-primary">
                    <HandCoins className="w-4 h-4 text-transfer" aria-hidden="true" />
                    <span>Tandai sebagai Dana Talangan (Piutang)</span>
                  </span>
                  <span
                    className={`w-10 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                      markAsReceivable ? 'bg-transfer' : 'bg-hairline'
                    }`}
                  >
                    <span
                      className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                        markAsReceivable ? 'translate-x-4' : 'translate-x-0'
                      }`}
                    />
                  </span>
                </button>

                {markAsReceivable && (
                  <input
                    type="text"
                    aria-label="Nama teman atau keterangan piutang"
                    value={receivablePerson}
                    onChange={(e) => setReceivablePerson(e.target.value)}
                    placeholder="Nama Teman / Keterangan (misal: Budi - Patungan)"
                    className="w-full min-h-[44px] px-3.5 rounded-lg bg-surface border border-hairline text-xs text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                  />
                )}
              </div>
            )}

            {/* Save as 1-Tap Preset (Create Mode Only) */}
            {!isEditing && (
              <div className="rounded-xl bg-surface-alt border border-hairline p-3 space-y-2.5">
                <button
                  type="button"
                  role="switch"
                  aria-checked={saveAsPreset}
                  onClick={() => setSaveAsPreset((prev) => !prev)}
                  className="w-full min-h-[44px] flex items-center justify-between gap-2 text-left cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2 text-xs font-medium text-primary">
                    <BookmarkPlus className="w-4 h-4 text-transfer" aria-hidden="true" />
                    <span>Simpan sebagai Template Cepat</span>
                  </span>
                  <span
                    className={`w-10 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                      saveAsPreset ? 'bg-income' : 'bg-hairline'
                    }`}
                  >
                    <span
                      className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                        saveAsPreset ? 'translate-x-4' : 'translate-x-0'
                      }`}
                    />
                  </span>
                </button>

                {saveAsPreset && (
                  <input
                    type="text"
                    aria-label="Nama template cepat"
                    value={presetTitle}
                    onChange={(e) => setPresetTitle(e.target.value)}
                    placeholder="Nama template (misal: Kopi Pagi, Alokasi Sedekah)"
                    className="w-full min-h-[44px] px-3.5 rounded-lg bg-surface border border-hairline text-xs text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                  />
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || needsTwoAccounts}
              className={`w-full min-h-[48px] rounded-xl text-sm font-bold inline-flex items-center justify-center gap-2 transition-all duration-150 active:scale-[0.97] hover:opacity-90 disabled:opacity-50 disabled:pointer-events-none cursor-pointer ${currentMeta.submitClass}`}
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
              <span>
                {submitting
                  ? 'Menyimpan...'
                  : isEditing
                    ? 'Simpan Perubahan'
                    : currentMeta.submitLabel}
              </span>
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
