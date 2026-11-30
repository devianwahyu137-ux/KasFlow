import { createClient } from '@supabase/supabase-js';
import type { AccountType, CategoryType, Database } from '../types/database';

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  bank: 'Bank',
  ewallet: 'E-Wallet',
  cash: 'Tunai',
};

const supabaseUrl = import.meta.env?.VITE_SUPABASE_URL?.trim() ?? '';
const supabaseAnonKey = import.meta.env?.VITE_SUPABASE_ANON_KEY?.trim() ?? '';

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

// Fallback prevents module-init crash before .env is created; UI checks isSupabaseConfigured.
export const supabase = createClient<Database>(
  supabaseUrl || 'https://placeholder.supabase.co',
  supabaseAnonKey || 'placeholder-anon-key',
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
    },
  },
);

const idrFormatter = new Intl.NumberFormat('id-ID', {
  style: 'currency',
  currency: 'IDR',
  minimumFractionDigits: 0,
});

const integerFormatter = new Intl.NumberFormat('id-ID', {
  maximumFractionDigits: 0,
});

export function formatIDR(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return idrFormatter.format(Object.is(safe, -0) ? 0 : safe);
}

export function parseIDRInput(raw: string): number {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return 0;
  const parsed = Number.parseInt(digits, 10);
  return Number.isFinite(parsed) ? Math.min(parsed, 999_999_999_999) : 0;
}

export function formatThousandInput(amount: number, allowZero = false): string {
  if (!Number.isFinite(amount) || amount < 0) return '';
  const whole = Math.trunc(amount);
  if (whole === 0) return allowZero ? '0' : '';
  return integerFormatter.format(whole);
}

export const DATA_CHANGED_EVENT = 'kasflow:data-changed';

export function emitDataChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(DATA_CHANGED_EVENT));
  }
}

export function getLocalDateKey(dateInput: Date | string): string {
  const d = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (Number.isNaN(d.getTime())) return 'unknown';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const idDateFormatter = new Intl.DateTimeFormat('id-ID', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

export function formatTransactionGroupLabel(dateKey: string, now = new Date()): string {
  if (dateKey === 'unknown') return 'Tanggal Lainnya';
  const todayKey = getLocalDateKey(now);
  if (dateKey === todayKey) return 'Hari Ini';

  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (dateKey === getLocalDateKey(yesterday)) return 'Kemarin';

  const [y, m, d] = dateKey.split('-').map(Number);
  return idDateFormatter.format(new Date(y, m - 1, d));
}

export function getPocketProgress(
  balance: number,
  targetAmount: number | null,
): { percent: number; remaining: number } {
  const safeBalance = Number.isFinite(balance) ? balance : 0;
  const safeTarget =
    targetAmount !== null && Number.isFinite(targetAmount) && targetAmount > 0 ? targetAmount : 0;
  if (safeTarget === 0) {
    return { percent: 0, remaining: 0 };
  }
  const percent = Math.min(100, Math.max(0, Math.round((safeBalance / safeTarget) * 100)));
  const remaining = Math.max(0, safeTarget - safeBalance);
  return { percent, remaining };
}

export interface SavingsPurposeMeta {
  purposeLabel: string;
  icon: string;
  targetDate?: string | null;
  note?: string;
}

export interface SavingsPurposePreset {
  key: string;
  label: string;
  shortLabel: string;
  icon: string;
  color: string;
  defaultName: string;
  keywords: string[];
}

export const SAVINGS_CUSTOM_PURPOSE_KEY = 'kustom';

export const SAVINGS_PURPOSE_PRESETS: readonly SavingsPurposePreset[] = [
  {
    key: 'nikah',
    label: 'Tabungan Nikah',
    shortLabel: 'Tabungan Nikah',
    icon: 'heart',
    color: '#EC4899',
    defaultName: 'Tabungan Nikah',
    keywords: ['nikah', 'menikah', 'wedding', 'walimah', 'lamaran'],
  },
  {
    key: 'barang',
    label: 'Beli Barang / Gadget',
    shortLabel: 'Beli Barang',
    icon: 'shopping-bag',
    color: '#3B82F6',
    defaultName: 'Beli Gadget',
    keywords: ['beli', 'barang', 'gadget', 'hp', 'iphone', 'laptop', 'macbook', 'kamera'],
  },
  {
    key: 'darurat',
    label: 'Dana Darurat',
    shortLabel: 'Dana Darurat',
    icon: 'shield',
    color: '#10B981',
    defaultName: 'Dana Darurat',
    keywords: ['darurat', 'emergency', 'cadangan', 'jaga'],
  },
  {
    key: 'liburan',
    label: 'Liburan & Travel',
    shortLabel: 'Liburan',
    icon: 'plane',
    color: '#06B6D4',
    defaultName: 'Liburan & Travel',
    keywords: ['liburan', 'travel', 'jalan', 'tiket', 'wisata', 'trip'],
  },
  {
    key: 'pendidikan',
    label: 'Pendidikan & Karier',
    shortLabel: 'Pendidikan',
    icon: 'graduation-cap',
    color: '#6366F1',
    defaultName: 'Dana Pendidikan',
    keywords: ['pendidikan', 'kuliah', 'kursus', 'sertifikasi', 's2', 'skripsi', 'karier'],
  },
  {
    key: 'kendaraan',
    label: 'Kendaraan & Properti',
    shortLabel: 'Kendaraan',
    icon: 'car',
    color: '#F59E0B',
    defaultName: 'Kendaraan & Properti',
    keywords: ['kendaraan', 'motor', 'mobil', 'rumah', 'properti', 'dp', 'kos'],
  },
  {
    key: 'investasi',
    label: 'Modal Investasi / Trading',
    shortLabel: 'Investasi',
    icon: 'trending-up',
    color: '#8B5CF6',
    defaultName: 'Modal Investasi',
    keywords: ['investasi', 'trading', 'modal', 'saham', 'kripto', 'crypto', 'usdt', 'emas', 'reksadana'],
  },
];

export function resolveSavingsPurposeDefaults(purposeOrName?: string | null): {
  preset: SavingsPurposePreset | null;
  purposeLabel: string;
  icon: string;
  color: string;
} {
  const raw = purposeOrName?.trim() ?? '';
  const lower = raw.toLowerCase();
  if (lower) {
    const matched = SAVINGS_PURPOSE_PRESETS.find(
      (p) =>
        p.key === lower ||
        p.label.toLowerCase() === lower ||
        p.shortLabel.toLowerCase() === lower ||
        p.keywords.some((kw) => lower.includes(kw)),
    );
    if (matched) {
      return {
        preset: matched,
        purposeLabel: raw && !['nikah', 'barang', 'darurat', 'liburan', 'pendidikan', 'kendaraan', 'investasi'].includes(lower) && raw.toLowerCase() === matched.shortLabel.toLowerCase()
          ? matched.label
          : matched.label,
        icon: matched.icon,
        color: matched.color,
      };
    }
  }
  return {
    preset: null,
    purposeLabel: raw || 'Tabungan Kustom',
    icon: 'piggy-bank',
    color: '#10B981',
  };
}

export function computeMonthlySavingsRecommendation(
  currentBalance: number,
  targetAmount: number | null,
  targetDateIso?: string | null,
  now = new Date(),
): { monthsRemaining: number; monthlyAmount: number; remainingAmount: number } | null {
  if (targetAmount === null || !Number.isFinite(targetAmount) || targetAmount <= 0) return null;
  if (!targetDateIso || !targetDateIso.trim()) return null;

  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(targetDateIso.trim());
  const target = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(targetDateIso);
  if (Number.isNaN(target.getTime())) return null;

  const { remaining } = getPocketProgress(currentBalance, targetAmount);
  const rawMonths =
    (target.getFullYear() - now.getFullYear()) * 12 + (target.getMonth() - now.getMonth());
  const monthsRemaining = Math.max(1, rawMonths);
  const monthlyAmount = remaining > 0 ? Math.ceil(remaining / monthsRemaining) : 0;
  return { monthsRemaining, monthlyAmount, remainingAmount: remaining };
}

export interface DefaultCategorySeed {
  name: string;
  type: CategoryType;
  icon: string;
  color: string;
  isOperationalDefault: boolean;
}

export const DEFAULT_CATEGORY_SEEDS: readonly DefaultCategorySeed[] = [
  // Expense categories
  { name: 'Makan & Minum', type: 'expense', icon: 'utensils', color: '#F43F5E', isOperationalDefault: true },
  { name: 'Kopi & Jajan', type: 'expense', icon: 'coffee', color: '#FB923C', isOperationalDefault: true },
  { name: 'Gym & Kesehatan', type: 'expense', icon: 'dumbbell', color: '#10B981', isOperationalDefault: true },
  { name: 'Kuliah & Akademik', type: 'expense', icon: 'graduation-cap', color: '#3B82F6', isOperationalDefault: true },
  { name: 'Transportasi & Bensin', type: 'expense', icon: 'car', color: '#F59E0B', isOperationalDefault: true },
  { name: 'Belanja & Gaya Hidup', type: 'expense', icon: 'shopping-bag', color: '#EC4899', isOperationalDefault: true },
  { name: 'Tagihan & Kos', type: 'expense', icon: 'receipt', color: '#06B6D4', isOperationalDefault: true },
  { name: 'Sedekah & Sosial', type: 'expense', icon: 'heart', color: '#14B8A6', isOperationalDefault: true },
  { name: 'Investasi & Trading', type: 'expense', icon: 'trending-up', color: '#8B5CF6', isOperationalDefault: false },
  { name: 'Piutang & Talangan', type: 'expense', icon: 'hand-coins', color: '#64748B', isOperationalDefault: false },
  { name: 'Biaya Admin Bank', type: 'expense', icon: 'landmark', color: '#64748B', isOperationalDefault: true },
  { name: 'Lainnya', type: 'expense', icon: 'more-horizontal', color: '#64748B', isOperationalDefault: true },
  // Income categories
  { name: 'Pemasukan Utama', type: 'income', icon: 'briefcase', color: '#10B981', isOperationalDefault: true },
  { name: 'Bonus & Dividen', type: 'income', icon: 'gift', color: '#F59E0B', isOperationalDefault: false },
  { name: 'Hasil Trading / Investasi', type: 'income', icon: 'trending-up', color: '#8B5CF6', isOperationalDefault: false },
  { name: 'Pengembalian Talangan', type: 'income', icon: 'hand-coins', color: '#06B6D4', isOperationalDefault: false },
  { name: 'Lainnya', type: 'income', icon: 'plus-circle', color: '#64748B', isOperationalDefault: true },
];

export function findMissingDefaultCategories(
  existingCategories: ReadonlyArray<{ name: string; type: CategoryType }>,
): DefaultCategorySeed[] {
  const existingKeys = new Set(
    existingCategories.map((c) => `${c.type}:${c.name.trim().toLowerCase()}`),
  );
  return DEFAULT_CATEGORY_SEEDS.filter(
    (seed) => !existingKeys.has(`${seed.type}:${seed.name.trim().toLowerCase()}`),
  );
}

const NON_OP_CATEGORY_LOWER = new Set([
  'investasi & trading',
  'piutang & talangan',
]);

export function isNonOperationalCategoryName(name?: string | null): boolean {
  if (!name) return false;
  return NON_OP_CATEGORY_LOWER.has(name.trim().toLowerCase());
}

export function getCategoryColor(name?: string | null): string {
  if (!name) return '#64748B';
  const lower = name.trim().toLowerCase();
  const seed = DEFAULT_CATEGORY_SEEDS.find((s) => s.name.trim().toLowerCase() === lower);
  return seed?.color ?? '#64748B';
}
