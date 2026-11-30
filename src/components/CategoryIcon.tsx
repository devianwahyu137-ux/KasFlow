import {
  Banknote,
  BookOpen,
  Briefcase,
  Car,
  Coffee,
  Dumbbell,
  Gamepad2,
  Gift,
  GraduationCap,
  HandCoins,
  Heart,
  Home,
  Landmark,
  Laptop,
  MoreHorizontal,
  PiggyBank,
  Plane,
  PlusCircle,
  Receipt,
  Shield,
  ShoppingBag,
  Smartphone,
  Tag,
  TrendingUp,
  Utensils,
  type LucideIcon,
} from 'lucide-react';
import type { AccountType } from '../types/database';
export { ACCOUNT_TYPE_LABELS } from '../lib/supabase';

const ICON_MAP: Record<string, LucideIcon> = {
  utensils: Utensils,
  coffee: Coffee,
  car: Car,
  dumbbell: Dumbbell,
  'graduation-cap': GraduationCap,
  'hand-coins': HandCoins,
  receipt: Receipt,
  'shopping-bag': ShoppingBag,
  heart: Heart,
  shield: Shield,
  plane: Plane,
  'piggy-bank': PiggyBank,
  home: Home,
  laptop: Laptop,
  landmark: Landmark,
  'more-horizontal': MoreHorizontal,
  briefcase: Briefcase,
  'trending-up': TrendingUp,
  gift: Gift,
  'plus-circle': PlusCircle,
  'gamepad-2': Gamepad2,
  smartphone: Smartphone,
  'book-open': BookOpen,
  tag: Tag,
};

export const SELECTABLE_CATEGORY_ICONS = [
  'utensils',
  'coffee',
  'dumbbell',
  'graduation-cap',
  'car',
  'hand-coins',
  'receipt',
  'shopping-bag',
  'heart',
  'shield',
  'plane',
  'piggy-bank',
  'landmark',
  'briefcase',
  'trending-up',
  'gift',
  'gamepad-2',
  'smartphone',
  'book-open',
  'home',
  'laptop',
  'tag',
] as const;

const ACCOUNT_ICON_MAP: Record<AccountType, LucideIcon> = {
  bank: Landmark,
  ewallet: Smartphone,
  cash: Banknote,
};

export const ACCOUNT_COLORS = [
  '#10B981',
  '#3B82F6',
  '#EC4899',
  '#F59E0B',
  '#8B5CF6',
  '#06B6D4',
  '#6366F1',
  '#F43F5E',
  '#64748B',
] as const;

export interface BankPreset {
  name: string;
  type: AccountType;
  color: string;
}

export const BANK_PRESETS: BankPreset[] = [
  { name: 'Bank Jago', type: 'bank', color: '#F59E0B' },
  { name: 'SeaBank', type: 'bank', color: '#FB923C' },
  { name: 'BCA', type: 'bank', color: '#3B82F6' },
  { name: 'Mandiri', type: 'bank', color: '#EAB308' },
  { name: 'BRI', type: 'bank', color: '#0EA5E9' },
  { name: 'GoPay', type: 'ewallet', color: '#10B981' },
  { name: 'DANA', type: 'ewallet', color: '#38BDF8' },
  { name: 'OVO', type: 'ewallet', color: '#8B5CF6' },
  { name: 'Tunai', type: 'cash', color: '#64748B' },
];

export const ONBOARDING_BANK_PRESETS: BankPreset[] = [
  BANK_PRESETS[0], // Bank Jago
  BANK_PRESETS[1], // SeaBank
  BANK_PRESETS[2], // BCA
  BANK_PRESETS[5], // GoPay
  BANK_PRESETS[8], // Tunai
];

export function CategoryIcon({
  name,
  className = 'w-4 h-4',
}: {
  name: string;
  className?: string;
}) {
  const Icon = ICON_MAP[name] ?? Tag;
  return <Icon className={className} strokeWidth={1.75} aria-hidden="true" />;
}

export function AccountTypeIcon({
  type,
  className = 'w-4 h-4',
}: {
  type: AccountType;
  className?: string;
}) {
  const Icon = ACCOUNT_ICON_MAP[type] ?? Landmark;
  return <Icon className={className} strokeWidth={1.75} aria-hidden="true" />;
}
