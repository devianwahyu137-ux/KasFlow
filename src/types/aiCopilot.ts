import type { AccountType, CategoryType, TransactionType } from './database.ts';

export const NEW_ACCOUNT_SENTINEL = '__NEW_ACCOUNT__';

export type AiCopilotIntent =
  | 'create_transactions'
  | 'create_account'
  | 'create_category'
  | 'edit_transaction'
  | 'reconcile_balance'
  | 'query_analytics'
  | 'needs_clarification'
  | 'unsupported';

export interface AiNewAccountProposal {
  name: string;
  account_type: AccountType;
  initial_balance: number;
  is_pocket: boolean;
  parent_account_id?: string | null;
  target_amount?: number | null;
  purpose_label?: string | null;
  target_date?: string | null;
  color: string;
}

export interface AiNewCategoryProposal {
  name: string;
  category_type: CategoryType;
  icon?: string;
  color?: string;
}

export interface AiProposedTransaction {
  type: TransactionType;
  amount: number;
  account_id: string;
  to_account_id?: string | null;
  category_id?: string | null;
  is_operational: boolean;
  note: string;
  transaction_date?: string;
}

export interface AiReconcileTarget {
  account_id: string;
  actual_balance: number;
  note: string;
}

export interface AiModelResponse {
  intent: AiCopilotIntent;
  reply: string;
  clarificationQuestion?: string;
  clarificationOptions?: string[];
  transactions?: AiProposedTransaction[];
  newAccount?: AiNewAccountProposal;
  newCategory?: AiNewCategoryProposal;
  editTargetId?: string;
  reconcileTarget?: AiReconcileTarget;
}

export interface AiAccountContext {
  id: string;
  name: string;
  type: AccountType;
  balance: number;
  free_balance: number;
  is_pocket: boolean;
  parent_name: string | null;
  target_amount: number | null;
}

export interface AiCategoryContext {
  id: string;
  name: string;
  type: CategoryType;
}

export interface AiSummaryContext {
  totalBalance: number;
  freeCash: number;
  lockedPocket: number;
  monthlyIncome: number;
  monthlyExpense: number;
  operationalExpense: number;
  nonOperationalExpense: number;
  dailyAverage: number;
  safeDailySpend: number;
  savingsRate: number;
}

export interface AiRecentTransactionContext {
  id: string;
  type: TransactionType;
  amount: number;
  account_name: string;
  to_account_name: string | null;
  category_name: string | null;
  is_operational: boolean;
  note: string | null;
  transaction_date: string;
}

export interface AiCategoryBreakdownContext {
  categoryId: string;
  categoryName: string;
  expenseAmount: number;
  incomeAmount: number;
  count: number;
  expenseSharePct: number;
}

export interface AiCategoryBudgetContext {
  categoryId: string;
  categoryName: string;
  limit: number;
  spent: number;
  remaining: number;
  pct: number;
}

export interface AiSavingsPlacementContext {
  id: string;
  name: string;
  purposeLabel: string;
  parent_name: string | null;
  balance: number;
  target_amount: number | null;
  targetDate: string | null;
  mode: 'bebas_target' | 'berbasis_target' | 'rutin';
}

export interface AiRecurringBillContext {
  name: string;
  amount: number;
  dueDay: number;
  accountName: string | null;
}

export interface AiCopilotContextPayload {
  accounts: AiAccountContext[];
  categories: AiCategoryContext[];
  summary: AiSummaryContext;
  recentTransactions: AiRecentTransactionContext[];
  categoryBreakdown?: AiCategoryBreakdownContext[];
  categoryBudgets?: AiCategoryBudgetContext[];
  savingsPlacements?: AiSavingsPlacementContext[];
  totalSavings?: number;
  recurringBills?: AiRecurringBillContext[];
  todayIso: string;
  timezone: string;
}

export interface AiChatHistoryItem {
  role: 'user' | 'assistant';
  text: string;
}

export interface AiImageAttachment {
  base64: string;
  mimeType: string;
}

export interface AiCopilotRequestPayload {
  message: string;
  imageBase64?: string;
  imageMimeType?: string;
  images?: AiImageAttachment[];
  history?: AiChatHistoryItem[];
  context: AiCopilotContextPayload;
}
