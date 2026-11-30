import { useEffect, useState, type FormEvent } from 'react';
import { AlertCircle, Loader2, X } from 'lucide-react';
import { ACCOUNT_COLORS } from './CategoryIcon';
import type { MainAccountSummary } from '../hooks/useAccounts';
import { formatThousandInput, parseIDRInput } from '../lib/supabase';
import type { Account, PocketType } from '../types/database';

type SubPocketType = Exclude<PocketType, 'main'>;

interface PocketPayload {
  parentAccountId: string;
  name: string;
  pocketType: SubPocketType;
  targetAmount: number;
  color: string;
}

export function PocketModal({
  open,
  onClose,
  mainAccounts,
  initialParentId,
  editingPocket,
  onCreatePocket,
  onUpdatePocket,
}: {
  open: boolean;
  onClose: () => void;
  mainAccounts: MainAccountSummary[];
  initialParentId?: string;
  editingPocket: Account | null;
  onCreatePocket: (input: PocketPayload) => Promise<string | null>;
  onUpdatePocket: (id: string, input: PocketPayload) => Promise<string | null>;
}) {
  const [parentAccountId, setParentAccountId] = useState('');
  const [name, setName] = useState('');
  const [pocketType, setPocketType] = useState<SubPocketType>('goal');
  const [targetInput, setTargetInput] = useState('');
  const [color, setColor] = useState<string>(ACCOUNT_COLORS[0]);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (editingPocket) {
      setParentAccountId(editingPocket.parent_account_id ?? mainAccounts[0]?.id ?? '');
      setName(editingPocket.name);
      setPocketType(editingPocket.pocket_type === 'routine' ? 'routine' : 'goal');
      setTargetInput(
        editingPocket.target_amount && editingPocket.target_amount > 0
          ? formatThousandInput(editingPocket.target_amount)
          : '',
      );
      setColor(editingPocket.color ?? ACCOUNT_COLORS[0]);
    } else {
      setParentAccountId(initialParentId || mainAccounts[0]?.id || '');
      setName('');
      setPocketType('goal');
      setTargetInput('');
      setColor(ACCOUNT_COLORS[0]);
    }
    setErrorMsg(null);
  }, [open, editingPocket, initialParentId, mainAccounts]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!parentAccountId) {
      setErrorMsg('Pilih rekening induk terlebih dahulu.');
      return;
    }
    if (!trimmed) {
      setErrorMsg('Nama pocket wajib diisi.');
      return;
    }

    setSaving(true);
    setErrorMsg(null);

    const payload: PocketPayload = {
      parentAccountId,
      name: trimmed,
      pocketType,
      targetAmount: parseIDRInput(targetInput),
      color,
    };

    const err = editingPocket
      ? await onUpdatePocket(editingPocket.id, payload)
      : await onCreatePocket(payload);

    setSaving(false);
    if (err) {
      setErrorMsg(err);
      return;
    }
    onClose();
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="pocket-modal-title"
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-[440px] max-h-[90dvh] overflow-y-auto bg-surface border-t sm:border border-hairline shadow-card rounded-t-3xl sm:rounded-2xl p-4 sm:p-5 pb-6 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sm:hidden w-10 h-1 rounded-full bg-hairline mx-auto -mt-1" aria-hidden="true" />
        <div className="flex items-center justify-between gap-2">
          <h2 id="pocket-modal-title" className="text-base font-semibold text-primary">
            {editingPocket ? 'Edit Pocket' : 'Buat Pocket Baru'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup modal pocket"
            className="min-h-[44px] min-w-[44px] -mr-2 rounded-xl flex items-center justify-center text-muted hover:text-primary hover:bg-surface-alt transition-all duration-150 active:scale-[0.97] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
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

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-muted">Rekening Induk</span>
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              {mainAccounts.map((acc) => {
                const selected = parentAccountId === acc.id;
                return (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => setParentAccountId(acc.id)}
                    className={`min-h-[44px] shrink-0 px-3.5 rounded-xl border text-xs font-medium transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                      selected
                        ? 'bg-pill border-primary text-primary'
                        : 'bg-surface-alt border-hairline text-muted hover:text-primary'
                    }`}
                  >
                    {acc.name}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="pocket-name" className="block text-xs font-medium text-muted">
              Nama Pocket
            </label>
            <input
              id="pocket-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Contoh: Pocket Sedekah, Beli Sepatu"
              className="w-full min-h-[44px] px-3.5 rounded-xl bg-surface-alt border border-hairline text-sm text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
            />
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-muted">Jenis Target</span>
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-surface-alt border border-hairline">
              {(
                [
                  { key: 'goal', label: 'Target Akumulasi' },
                  { key: 'routine', label: 'Target Rutin' },
                ] as const
              ).map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setPocketType(key)}
                  className={`min-h-[44px] px-2 rounded-lg text-xs font-medium transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                    pocketType === key
                      ? 'bg-surface text-primary border border-hairline shadow-card'
                      : 'text-muted hover:text-primary'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-muted">
              {pocketType === 'goal'
                ? 'Tabungan jangka panjang hingga target terkumpul.'
                : 'Alokasi berkala yang dapat di-reset ke saldo induk.'}
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="pocket-target" className="block text-xs font-medium text-muted">
              Nominal Target
            </label>
            <div className="relative">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-mono text-muted">
                Rp
              </span>
              <input
                id="pocket-target"
                type="text"
                inputMode="numeric"
                value={targetInput}
                onChange={(e) => {
                  const raw = e.target.value;
                  setTargetInput(raw === '' ? '' : formatThousandInput(parseIDRInput(raw), true));
                }}
                placeholder="0"
                className="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl bg-surface-alt border border-hairline text-sm font-mono tabular-nums text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-muted">Aksen Warna</span>
            <div className="flex items-center gap-2">
              {ACCOUNT_COLORS.map((swatch) => {
                const selected = color === swatch;
                return (
                  <button
                    key={swatch}
                    type="button"
                    onClick={() => setColor(swatch)}
                    aria-label={`Pilih warna ${swatch}`}
                    className={`min-h-[44px] min-w-[44px] rounded-xl border flex items-center justify-center transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                      selected
                        ? 'bg-pill border-primary'
                        : 'bg-surface-alt border-hairline'
                    }`}
                  >
                    <span className="w-4 h-4 rounded-full" style={{ backgroundColor: swatch }} />
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full min-h-[48px] rounded-xl bg-primary text-app text-sm font-semibold inline-flex items-center justify-center gap-2 transition-all duration-150 active:scale-[0.97] hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            <span>{editingPocket ? 'Simpan Perubahan' : 'Buat Pocket'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
