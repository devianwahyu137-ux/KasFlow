import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { AlertCircle, CalendarClock, Loader2, X } from 'lucide-react';
import { ACCOUNT_COLORS, CategoryIcon } from './CategoryIcon';
import type { MainAccountSummary } from '../hooks/useAccounts';
import {
  SAVINGS_CUSTOM_PURPOSE_KEY,
  SAVINGS_PURPOSE_PRESETS,
  computeMonthlySavingsRecommendation,
  formatIDR,
  formatThousandInput,
  parseIDRInput,
  resolveSavingsPurposeDefaults,
  type SavingsPurposeMeta,
} from '../lib/supabase';
import type { Account, PocketType } from '../types/database';

type SubPocketType = Exclude<PocketType, 'main'>;
type SavingsMode = 'bebas' | 'goal';

const SAVINGS_ICONS = [
  'heart',
  'shopping-bag',
  'shield',
  'plane',
  'graduation-cap',
  'car',
  'trending-up',
  'piggy-bank',
  'home',
  'laptop',
  'gamepad-2',
  'gift',
  'tag',
] as const;

export interface PocketCreateInput {
  parentAccountId: string;
  name: string;
  pocketType: SubPocketType;
  targetAmount: number | null;
  color: string;
  icon: string;
  initialAllocation?: number;
}

export interface PocketUpdateInput {
  parentAccountId: string;
  name: string;
  pocketType: SubPocketType;
  targetAmount: number | null;
  color: string;
  icon: string;
}

export function PocketModal({
  open,
  onClose,
  mainAccounts,
  initialParentId,
  initialPresetKey,
  editingPocket,
  editingMeta,
  onCreatePocket,
  onUpdatePocket,
  onSaveSavingsMeta,
}: {
  open: boolean;
  onClose: () => void;
  mainAccounts: MainAccountSummary[];
  initialParentId?: string;
  initialPresetKey?: string | null;
  editingPocket: Account | null;
  editingMeta?: SavingsPurposeMeta | null;
  onCreatePocket: (input: PocketCreateInput) => Promise<{ error: string | null; accountId?: string }>;
  onUpdatePocket: (id: string, input: PocketUpdateInput) => Promise<string | null>;
  onSaveSavingsMeta: (accountId: string, meta: SavingsPurposeMeta) => Promise<string | null>;
}) {
  const [selectedPresetKey, setSelectedPresetKey] = useState<string>(SAVINGS_PURPOSE_PRESETS[2].key);
  const [customPurpose, setCustomPurpose] = useState('');
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [parentAccountId, setParentAccountId] = useState('');
  const [savingsMode, setSavingsMode] = useState<SavingsMode>('goal');
  const [targetInput, setTargetInput] = useState('');
  const [targetDate, setTargetDate] = useState('');
  const [initialAllocInput, setInitialAllocInput] = useState('');
  const [metaNote, setMetaNote] = useState('');
  const [icon, setIcon] = useState('shield');
  const [color, setColor] = useState<string>(ACCOUNT_COLORS[0]);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;

    if (editingPocket) {
      setParentAccountId(editingPocket.parent_account_id ?? mainAccounts[0]?.id ?? '');
      setName(editingPocket.name);
      setNameTouched(true);

      const resolved = resolveSavingsPurposeDefaults(
        editingMeta?.purposeLabel || editingPocket.name,
      );
      const hasPresetMatch =
        resolved.preset !== null &&
        (!editingMeta?.purposeLabel ||
          editingMeta.purposeLabel.trim().toLowerCase() === resolved.preset.label.toLowerCase());

      if (hasPresetMatch && resolved.preset) {
        setSelectedPresetKey(resolved.preset.key);
        setCustomPurpose(resolved.preset.label);
      } else if (editingMeta?.purposeLabel) {
        setSelectedPresetKey(SAVINGS_CUSTOM_PURPOSE_KEY);
        setCustomPurpose(editingMeta.purposeLabel);
      } else if (resolved.preset) {
        setSelectedPresetKey(resolved.preset.key);
        setCustomPurpose(resolved.preset.label);
      } else {
        setSelectedPresetKey(SAVINGS_CUSTOM_PURPOSE_KEY);
        setCustomPurpose(editingPocket.name);
      }

      const existingTarget = Number(editingPocket.target_amount) || 0;
      setSavingsMode(existingTarget > 0 ? 'goal' : 'bebas');
      setTargetInput(existingTarget > 0 ? formatThousandInput(existingTarget) : '');
      setTargetDate(editingMeta?.targetDate ?? '');
      setInitialAllocInput('');
      setMetaNote(editingMeta?.note ?? '');
      setIcon(editingMeta?.icon || editingPocket.icon || resolved.icon || 'piggy-bank');
      setColor(editingPocket.color ?? resolved.color);
    } else {
      const preset =
        SAVINGS_PURPOSE_PRESETS.find((p) => p.key === initialPresetKey) ??
        SAVINGS_PURPOSE_PRESETS[2]; // Dana Darurat default
      setSelectedPresetKey(preset.key);
      setCustomPurpose(preset.label);
      setName(initialPresetKey ? preset.defaultName : '');
      setNameTouched(false);
      setParentAccountId(initialParentId || mainAccounts[0]?.id || '');
      setSavingsMode(preset.key === 'darurat' ? 'bebas' : 'goal');
      setTargetInput('');
      setTargetDate('');
      setInitialAllocInput('');
      setMetaNote('');
      setIcon(preset.icon);
      setColor(preset.color);
    }

    setErrorMsg(null);
  }, [open, editingPocket, editingMeta, initialParentId, initialPresetKey, mainAccounts]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const selectedParent = useMemo(
    () => mainAccounts.find((a) => a.id === parentAccountId) ?? null,
    [mainAccounts, parentAccountId],
  );

  const parsedTarget = parseIDRInput(targetInput);
  const parsedInitialAlloc = editingPocket ? 0 : parseIDRInput(initialAllocInput);

  const monthlyRecommendation = useMemo(() => {
    if (savingsMode !== 'goal' || parsedTarget <= 0 || !targetDate) return null;
    const baseBalance = editingPocket ? editingPocket.balance : parsedInitialAlloc;
    return computeMonthlySavingsRecommendation(baseBalance, parsedTarget, targetDate);
  }, [savingsMode, parsedTarget, targetDate, editingPocket, parsedInitialAlloc]);

  if (!open) return null;

  function handleSelectPreset(presetKey: string) {
    setSelectedPresetKey(presetKey);
    if (presetKey === SAVINGS_CUSTOM_PURPOSE_KEY) {
      setCustomPurpose((prev) => {
        const isExistingPreset = SAVINGS_PURPOSE_PRESETS.some((p) => p.label === prev);
        return isExistingPreset ? '' : prev;
      });
      if (!nameTouched) setName('');
      return;
    }

    const preset = SAVINGS_PURPOSE_PRESETS.find((p) => p.key === presetKey);
    if (!preset) return;
    setCustomPurpose(preset.label);
    setIcon(preset.icon);
    setColor(preset.color);
    if (!editingPocket && !nameTouched) {
      setName(preset.defaultName);
    }
    if (preset.key === 'darurat' && !targetInput) {
      setSavingsMode('bebas');
    } else if (preset.key !== 'darurat') {
      setSavingsMode('goal');
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmedName = name.trim();
    const activePreset = SAVINGS_PURPOSE_PRESETS.find((p) => p.key === selectedPresetKey);
    const effectivePurpose =
      selectedPresetKey === SAVINGS_CUSTOM_PURPOSE_KEY
        ? customPurpose.trim() || trimmedName
        : activePreset?.label ?? (customPurpose.trim() || trimmedName);

    if (!parentAccountId) {
      setErrorMsg('Pilih rekening penempatan dana terlebih dahulu.');
      return;
    }
    if (!trimmedName) {
      setErrorMsg('Nama tabungan wajib diisi.');
      return;
    }
    if (selectedPresetKey === SAVINGS_CUSTOM_PURPOSE_KEY && !effectivePurpose) {
      setErrorMsg('Isi tujuan tabungan kustom terlebih dahulu.');
      return;
    }
    if (savingsMode === 'goal' && parsedTarget <= 0) {
      setErrorMsg('Masukkan nominal target lebih dari Rp 0 atau pilih mode Bebas Target.');
      return;
    }

    setSaving(true);
    setErrorMsg(null);

    const effectiveTargetAmount = savingsMode === 'goal' ? parsedTarget : null;
    const effectivePocketType: SubPocketType =
      editingPocket?.pocket_type === 'routine' && savingsMode === 'bebas' ? 'routine' : 'goal';
    const metaPayload: SavingsPurposeMeta = {
      purposeLabel: effectivePurpose,
      icon: icon || 'piggy-bank',
      targetDate: savingsMode === 'goal' && targetDate ? targetDate : null,
      note: metaNote.trim() || undefined,
    };

    if (editingPocket) {
      const updateErr = await onUpdatePocket(editingPocket.id, {
        parentAccountId,
        name: trimmedName,
        pocketType: effectivePocketType,
        targetAmount: effectiveTargetAmount,
        color,
        icon: metaPayload.icon,
      });
      if (updateErr) {
        setSaving(false);
        setErrorMsg(updateErr);
        return;
      }
      await onSaveSavingsMeta(editingPocket.id, metaPayload);
      setSaving(false);
      onClose();
      return;
    }

    const createRes = await onCreatePocket({
      parentAccountId,
      name: trimmedName,
      pocketType: 'goal',
      targetAmount: effectiveTargetAmount,
      color,
      icon: metaPayload.icon,
      initialAllocation: parsedInitialAlloc > 0 ? parsedInitialAlloc : undefined,
    });

    if (createRes.error) {
      setSaving(false);
      setErrorMsg(createRes.error);
      return;
    }

    if (createRes.accountId) {
      await onSaveSavingsMeta(createRes.accountId, metaPayload);
    }

    setSaving(false);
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
        className="w-full sm:max-w-[480px] max-h-[92dvh] overflow-y-auto bg-surface border-t sm:border border-hairline shadow-card rounded-t-3xl sm:rounded-2xl p-4 sm:p-5 pb-6 space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sm:hidden w-10 h-1 rounded-full bg-hairline mx-auto -mt-1" aria-hidden="true" />
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 id="pocket-modal-title" className="text-base font-semibold text-primary">
              {editingPocket ? 'Edit Tabunganku' : 'Buat Tabunganku Baru'}
            </h2>
            <p className="text-[11px] text-muted">
              Pisahkan dana tujuan dengan penempatan yang jelas di rekening Anda
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup modal tabungan"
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
          {/* 1. Jenis / Tujuan Tabungan */}
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-muted">Pilih Jenis / Tujuan Tabungan</span>
            <div className="flex flex-wrap gap-1.5">
              {SAVINGS_PURPOSE_PRESETS.map((preset) => {
                const selected = selectedPresetKey === preset.key;
                return (
                  <button
                    key={preset.key}
                    type="button"
                    onClick={() => handleSelectPreset(preset.key)}
                    className={`min-h-[38px] px-2.5 py-1.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                      selected
                        ? 'bg-pill border-primary text-primary'
                        : 'bg-surface-alt border-hairline text-muted hover:text-primary'
                    }`}
                  >
                    <span style={{ color: preset.color }}>
                      <CategoryIcon name={preset.icon} className="w-3.5 h-3.5" />
                    </span>
                    <span>{preset.shortLabel}</span>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => handleSelectPreset(SAVINGS_CUSTOM_PURPOSE_KEY)}
                className={`min-h-[38px] px-2.5 py-1.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                  selectedPresetKey === SAVINGS_CUSTOM_PURPOSE_KEY
                    ? 'bg-pill border-primary text-primary'
                    : 'bg-surface-alt border-hairline text-muted hover:text-primary'
                }`}
              >
                <CategoryIcon name={icon} className="w-3.5 h-3.5 text-income" />
                <span>Kustom (Tulis Sendiri)</span>
              </button>
            </div>
          </div>

          {/* Custom Purpose Label & Icon Picker */}
          {selectedPresetKey === SAVINGS_CUSTOM_PURPOSE_KEY && (
            <div className="rounded-xl bg-surface-alt border border-hairline p-3 space-y-3">
              <div className="space-y-1">
                <label htmlFor="custom-purpose-label" className="block text-xs font-medium text-muted">
                  Tujuan Tabungan Kustom
                </label>
                <input
                  id="custom-purpose-label"
                  type="text"
                  value={customPurpose}
                  onChange={(e) => setCustomPurpose(e.target.value)}
                  placeholder="Contoh: Beli Laptop Baru, Renovasi Kamar, Kurban"
                  className="w-full min-h-[42px] px-3 rounded-lg bg-surface border border-hairline text-xs text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                />
              </div>

              <div className="space-y-1">
                <span className="block text-[11px] font-medium text-muted">Pilih Ikon</span>
                <div className="flex flex-wrap gap-1.5">
                  {SAVINGS_ICONS.map((iconKey) => {
                    const active = icon === iconKey;
                    return (
                      <button
                        key={iconKey}
                        type="button"
                        onClick={() => setIcon(iconKey)}
                        aria-label={`Pilih ikon ${iconKey}`}
                        className={`w-9 h-9 rounded-lg border flex items-center justify-center transition-all cursor-pointer ${
                          active
                            ? 'bg-pill border-primary text-primary'
                            : 'bg-surface border-hairline text-muted hover:text-primary'
                        }`}
                      >
                        <CategoryIcon name={iconKey} className="w-4 h-4" />
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* 2. Nama Tabungan */}
          <div className="space-y-1.5">
            <label htmlFor="pocket-name" className="block text-xs font-medium text-muted">
              Nama Tabungan
            </label>
            <input
              id="pocket-name"
              type="text"
              required
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNameTouched(true);
              }}
              placeholder="Contoh: Tabungan Nikah 2028, Dana Darurat Utama, Beli MacBook"
              className="w-full min-h-[44px] px-3.5 rounded-xl bg-surface-alt border border-hairline text-sm text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
            />
          </div>

          {/* 3. Lokasi Penempatan Dana */}
          <div className="space-y-1.5">
            <label htmlFor="pocket-parent-select" className="block text-xs font-medium text-muted">
              Lokasi Penempatan Dana
            </label>
            <select
              id="pocket-parent-select"
              value={parentAccountId}
              onChange={(e) => setParentAccountId(e.target.value)}
              className="w-full min-h-[44px] px-3 rounded-xl bg-surface-alt border border-hairline text-xs sm:text-sm font-medium text-primary focus:outline-none focus:border-primary cursor-pointer"
            >
              {mainAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} (Bebas Pakai: {formatIDR(acc.freeBalance)})
                </option>
              ))}
            </select>
          </div>

          {/* 4. Mode Tabungan (2-Tab Toggle) */}
          <div className="space-y-2">
            <span className="block text-xs font-medium text-muted">Mode Tabungan</span>
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-surface-alt border border-hairline">
              {(
                [
                  { key: 'bebas', label: 'Bebas Target (Akumulatif)' },
                  { key: 'goal', label: 'Berbasis Target (Goal)' },
                ] as const
              ).map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSavingsMode(key)}
                  className={`min-h-[42px] px-2 rounded-lg text-[11px] sm:text-xs font-medium transition-all duration-150 active:scale-[0.97] cursor-pointer ${
                    savingsMode === key
                      ? 'bg-surface text-primary border border-hairline shadow-card'
                      : 'text-muted hover:text-primary'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-muted leading-snug">
              {savingsMode === 'bebas'
                ? 'Tanpa batas nominal — cocok untuk dana darurat atau tabungan rutin yang terus bertumbuh.'
                : 'Tetapkan target nominal dan estimasi tanggal agar progres dan setoran bulanan terhitung otomatis.'}
            </p>
          </div>

          {/* Goal Mode Inputs: Target Nominal + Optional Estimasi Tanggal + Rekomendasi Bulanan */}
          {savingsMode === 'goal' && (
            <div className="rounded-xl bg-surface-alt border border-hairline p-3 space-y-3">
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
                      setTargetInput(
                        raw === '' ? '' : formatThousandInput(parseIDRInput(raw), true),
                      );
                    }}
                    placeholder="5.000.000"
                    className="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl bg-surface border border-hairline text-sm font-mono tabular-nums text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="pocket-target-date" className="block text-xs font-medium text-muted">
                  Estimasi Tanggal Tercapai (Opsional)
                </label>
                <input
                  id="pocket-target-date"
                  type="date"
                  value={targetDate}
                  onChange={(e) => setTargetDate(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-xl bg-surface border border-hairline text-xs font-mono text-primary focus:outline-none focus:border-primary"
                />
              </div>

              {monthlyRecommendation && monthlyRecommendation.remainingAmount > 0 && (
                <div className="rounded-lg bg-income/10 border border-income/30 px-3 py-2 flex items-start gap-2 text-[11px] text-income">
                  <CalendarClock className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    Rekomendasi setor:{' '}
                    <strong className="font-mono tabular-nums">
                      {formatIDR(monthlyRecommendation.monthlyAmount)} / bulan
                    </strong>{' '}
                    (sisa {monthlyRecommendation.monthsRemaining} bulan untuk kekurangan{' '}
                    <span className="font-mono tabular-nums">
                      {formatIDR(monthlyRecommendation.remainingAmount)}
                    </span>
                    )
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Saldo Awal Alokasi (Create Only) */}
          {!editingPocket && (
            <div className="space-y-1.5">
              <label htmlFor="pocket-init-alloc" className="block text-xs font-medium text-muted">
                Saldo Awal Alokasi (Opsional)
              </label>
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-mono text-muted">
                  Rp
                </span>
                <input
                  id="pocket-init-alloc"
                  type="text"
                  inputMode="numeric"
                  value={initialAllocInput}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setInitialAllocInput(
                      raw === '' ? '' : formatThousandInput(parseIDRInput(raw), true),
                    );
                  }}
                  placeholder="0"
                  className="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl bg-surface-alt border border-hairline text-sm font-mono tabular-nums text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
                />
              </div>
              {selectedParent && (
                <p
                  className={`text-[11px] ${
                    parsedInitialAlloc > selectedParent.freeBalance ? 'text-transfer' : 'text-muted'
                  }`}
                >
                  {parsedInitialAlloc > selectedParent.freeBalance
                    ? `Perhatian: Melebihi Saldo Bebas Pakai ${selectedParent.name} (${formatIDR(selectedParent.freeBalance)}).`
                    : `Dipindahkan via transfer dari Saldo Bebas Pakai ${selectedParent.name} (${formatIDR(selectedParent.freeBalance)}).`}
                </p>
              )}
            </div>
          )}

          {/* Optional Placement Note */}
          <div className="space-y-1.5">
            <label htmlFor="pocket-meta-note" className="block text-xs font-medium text-muted">
              Catatan Penempatan (Opsional)
            </label>
            <input
              id="pocket-meta-note"
              type="text"
              value={metaNote}
              onChange={(e) => setMetaNote(e.target.value)}
              placeholder="Contoh: Autodebet gajian tgl 25 / Rekening terpisah"
              className="w-full min-h-[42px] px-3.5 rounded-xl bg-surface-alt border border-hairline text-xs text-primary placeholder:text-muted/60 focus:outline-none focus:border-primary"
            />
          </div>

          {/* Aksen Warna */}
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-muted">Aksen Warna</span>
            <div className="flex items-center gap-1.5 flex-wrap">
              {ACCOUNT_COLORS.map((swatch) => {
                const selected = color === swatch;
                return (
                  <button
                    key={swatch}
                    type="button"
                    onClick={() => setColor(swatch)}
                    aria-label={`Pilih warna ${swatch}`}
                    className={`min-h-[40px] min-w-[40px] rounded-xl border flex items-center justify-center transition-all duration-150 active:scale-[0.97] cursor-pointer ${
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
            <span>{editingPocket ? 'Simpan Perubahan' : 'Buat Tabunganku'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
