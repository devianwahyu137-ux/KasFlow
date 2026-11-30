import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, ArrowLeftRight, Loader2, Pencil, Trash2, X } from 'lucide-react';
import { CategoryIcon } from './CategoryIcon';
import { QuickTransactionModal } from './QuickTransactionModal';
import { formatIDR, formatTransactionGroupLabel, getLocalDateKey } from '../lib/supabase';
import type { Account, Category, Transaction, TransactionType } from '../types/database';

const TX_STYLE: Record<
  TransactionType,
  { label: string; prefix: string; textClass: string; badgeClass: string; iconWrapClass: string }
> = {
  income: {
    label: 'Pemasukan',
    prefix: '+',
    textClass: 'text-income',
    badgeClass: 'text-income border-income/30 bg-income/12',
    iconWrapClass: 'text-income border-income/30 bg-income/12',
  },
  expense: {
    label: 'Pengeluaran',
    prefix: '-',
    textClass: 'text-expense',
    badgeClass: 'text-expense border-expense/30 bg-expense/12',
    iconWrapClass: 'text-expense border-expense/30 bg-expense/12',
  },
  transfer: {
    label: 'Transfer',
    prefix: '',
    textClass: 'text-transfer',
    badgeClass: 'text-transfer border-transfer/30 bg-transfer/12',
    iconWrapClass: 'text-transfer border-transfer/30 bg-transfer/12',
  },
};

const dateTimeFormatter = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

export function TransactionFeed({
  transactions,
  accountMap,
  categoryMap,
  loading = false,
  emptyTitle = 'Belum ada transaksi tercatat',
  emptyHint = 'Ketuk tombol + di dock bawah untuk mencatat transaksi.',
  onDeleteTransaction,
}: {
  transactions: Transaction[];
  accountMap: Record<string, Account>;
  categoryMap: Record<string, Category>;
  loading?: boolean;
  emptyTitle?: string;
  emptyHint?: string;
  onDeleteTransaction: (id: string) => Promise<string | null>;
}) {
  const [selectedTx, setSelectedTx] = useState<Transaction | null>(null);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedTx) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedTx(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedTx]);

  const groupedTransactions = useMemo(() => {
    const groups: { key: string; label: string; items: Transaction[] }[] = [];
    const byKey = new Map<string, Transaction[]>();
    const now = new Date();

    for (const tx of transactions) {
      const key = getLocalDateKey(tx.transaction_date);
      let bucket = byKey.get(key);
      if (!bucket) {
        bucket = [];
        byKey.set(key, bucket);
        groups.push({
          key,
          label: formatTransactionGroupLabel(key, now),
          items: bucket,
        });
      }
      bucket.push(tx);
    }

    return groups;
  }, [transactions]);

  function openTxDetail(tx: Transaction) {
    setSelectedTx(tx);
    setConfirmDelete(false);
    setDeleteError(null);
  }

  async function handleConfirmDelete() {
    if (!selectedTx) return;
    setDeleting(true);
    setDeleteError(null);

    const err = await onDeleteTransaction(selectedTx.id);
    setDeleting(false);

    if (err) {
      setDeleteError(err);
      return;
    }
    setSelectedTx(null);
  }

  if (loading && transactions.length === 0) {
    return (
      <div className="space-y-2">
        {[1, 2, 3, 4].map((n) => (
          <div
            key={n}
            className="h-14 rounded-xl bg-surface-alt border border-hairline animate-pulse"
          />
        ))}
      </div>
    );
  }

  if (transactions.length === 0) {
    return (
      <div className="rounded-xl bg-surface-alt border border-hairline p-5 text-center space-y-1">
        <p className="text-xs font-medium text-primary">{emptyTitle}</p>
        <p className="text-xs text-muted leading-relaxed">{emptyHint}</p>
      </div>
    );
  }

  const selectedStyle = selectedTx ? TX_STYLE[selectedTx.type] : null;
  const selectedCategory = selectedTx?.category_id ? categoryMap[selectedTx.category_id] : undefined;
  const selectedFromAccount = selectedTx ? accountMap[selectedTx.account_id] : undefined;
  const selectedToAccount = selectedTx?.to_account_id
    ? accountMap[selectedTx.to_account_id]
    : undefined;

  return (
    <>
      <div className="space-y-2.5 sm:space-y-4">
        {groupedTransactions.map((group) => (
          <div key={group.key} className="space-y-1.5 sm:space-y-2">
            <h3 className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-muted px-0.5">
              {group.label}
            </h3>

            <div className="space-y-1.5 sm:space-y-2">
              {group.items.map((tx) => {
                const style = TX_STYLE[tx.type];
                const cat = tx.category_id ? categoryMap[tx.category_id] : undefined;
                const fromAcc = accountMap[tx.account_id];
                const toAcc = tx.to_account_id ? accountMap[tx.to_account_id] : undefined;

                const title =
                  tx.type === 'transfer'
                    ? `Transfer: ${fromAcc?.name ?? 'Rekening'} → ${toAcc?.name ?? 'Rekening'}`
                    : (cat?.name ?? style.label);

                return (
                  <button
                    key={tx.id}
                    type="button"
                    onClick={() => openTxDetail(tx)}
                    className="w-full min-h-[48px] sm:min-h-[54px] px-2.5 sm:px-3 py-2 rounded-xl bg-surface-alt border border-hairline flex items-center justify-between gap-2.5 text-left hover:bg-pill transition-all duration-150 active:scale-[0.97] cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${style.iconWrapClass}`}
                      >
                        {tx.type === 'transfer' ? (
                          <ArrowLeftRight className="w-3.5 h-3.5 sm:w-4 sm:h-4" strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <CategoryIcon
                            name={cat?.icon ?? (tx.type === 'income' ? 'plus-circle' : 'tag')}
                            className="w-3.5 h-3.5 sm:w-4 sm:h-4"
                          />
                        )}
                      </span>

                      <div className="min-w-0">
                        <p className="text-xs sm:text-sm font-medium text-primary truncate">{title}</p>
                        <div className="flex items-center gap-1 text-[10px] sm:text-[11px] text-muted min-w-0">
                          <span className="truncate">{fromAcc?.name ?? 'Rekening'}</span>
                          {!tx.is_operational && (
                            <span className="shrink-0 px-1.5 rounded bg-pill border border-hairline text-[9px] sm:text-[10px]">
                              Non-Op
                            </span>
                          )}
                          {tx.note && <span className="truncate text-muted">• {tx.note}</span>}
                        </div>
                      </div>
                    </div>

                    <span
                      className={`shrink-0 text-xs sm:text-sm font-semibold font-mono tabular-nums tracking-tight ${style.textClass}`}
                    >
                      {style.prefix}
                      {formatIDR(tx.amount)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {selectedTx && selectedStyle && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="tx-detail-title"
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => setSelectedTx(null)}
        >
          <div
            className="w-full sm:max-w-[440px] max-h-[90dvh] overflow-y-auto bg-surface border-t sm:border border-hairline shadow-card rounded-t-3xl sm:rounded-2xl p-4 sm:p-5 pb-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sm:hidden w-10 h-1 rounded-full bg-hairline mx-auto -mt-1" aria-hidden="true" />
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1">
                <span
                  className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded-md border ${selectedStyle.badgeClass}`}
                >
                  {selectedStyle.label}
                </span>
                <h2
                  id="tx-detail-title"
                  className={`text-2xl font-bold font-mono tabular-nums ${selectedStyle.textClass}`}
                >
                  {selectedStyle.prefix}
                  {formatIDR(selectedTx.amount)}
                </h2>
              </div>

              <button
                type="button"
                onClick={() => setSelectedTx(null)}
                aria-label="Tutup detail transaksi"
                className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 rounded-xl flex items-center justify-center text-muted hover:text-primary hover:bg-surface-alt transition-all duration-150 active:scale-[0.97] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl bg-surface-alt border border-hairline divide-y divide-hairline text-xs">
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                <span className="text-muted">Tanggal</span>
                <span className="text-primary font-mono tabular-nums">
                  {dateTimeFormatter.format(new Date(selectedTx.transaction_date))}
                </span>
              </div>

              {selectedTx.type === 'transfer' ? (
                <>
                  <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                    <span className="text-muted">Dari Rekening</span>
                    <span className="text-primary font-medium">
                      {selectedFromAccount?.name ?? '-'}
                    </span>
                  </div>
                  <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                    <span className="text-muted">Ke Rekening</span>
                    <span className="text-primary font-medium">
                      {selectedToAccount?.name ?? '-'}
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                    <span className="text-muted">Rekening</span>
                    <span className="text-primary font-medium">
                      {selectedFromAccount?.name ?? '-'}
                    </span>
                  </div>
                  <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                    <span className="text-muted">Kategori</span>
                    <span className="text-primary font-medium">
                      {selectedCategory?.name ?? 'Tanpa Kategori'}
                    </span>
                  </div>
                </>
              )}

              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                <span className="text-muted">Klasifikasi</span>
                <span className="text-primary">
                  {selectedTx.is_operational ? 'Operasional' : 'Non-Operasional'}
                </span>
              </div>

              {selectedTx.note && (
                <div className="px-3.5 py-2.5 flex items-start justify-between gap-3">
                  <span className="text-muted shrink-0">Catatan</span>
                  <span className="text-primary text-right">{selectedTx.note}</span>
                </div>
              )}
            </div>

            {deleteError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl bg-expense/12 border border-expense/30 p-3 text-xs text-expense"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{deleteError}</span>
              </div>
            )}

            {!confirmDelete ? (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const target = selectedTx;
                    setSelectedTx(null);
                    setEditingTx(target);
                  }}
                  className="min-h-[44px] rounded-xl bg-surface-alt border border-hairline text-primary text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-pill transition-all duration-150 active:scale-[0.97] cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5 text-muted" aria-hidden="true" />
                  <span>Edit Transaksi</span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="min-h-[44px] rounded-xl bg-surface-alt border border-expense/40 text-expense text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-expense/10 transition-all duration-150 active:scale-[0.97] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Hapus Transaksi</span>
                </button>
              </div>
            ) : (
              <div className="rounded-xl bg-expense/12 border border-expense/30 p-3 space-y-2.5">
                <p className="text-xs text-primary text-center">
                  Hapus transaksi ini dan kembalikan saldo rekening?
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => setConfirmDelete(false)}
                    className="min-h-[44px] rounded-xl bg-surface border border-hairline text-xs font-medium text-primary transition-all duration-150 active:scale-[0.97] cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => void handleConfirmDelete()}
                    className="min-h-[44px] rounded-xl bg-expense text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all duration-150 active:scale-[0.97] disabled:opacity-50 cursor-pointer"
                  >
                    {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                    <span>Ya, Hapus</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {editingTx && (
        <QuickTransactionModal
          open={Boolean(editingTx)}
          editingTransaction={editingTx}
          onClose={() => setEditingTx(null)}
        />
      )}
    </>
  );
}
