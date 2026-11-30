import { createClient } from '@supabase/supabase-js';
import type { AccountType, Database } from '../types/database';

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
