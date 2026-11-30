export type AccountType = 'bank' | 'ewallet' | 'cash';
export type PocketType = 'main' | 'goal' | 'routine';
export type CategoryType = 'income' | 'expense';
export type TransactionType = 'income' | 'expense' | 'transfer';
export type TransactionSource = 'web' | 'telegram';

export interface Account {
  id: string;
  user_id: string;
  name: string;
  type: AccountType;
  parent_account_id: string | null;
  pocket_type: PocketType;
  target_amount: number | null;
  balance: number;
  color: string | null;
  icon: string | null;
  is_archived: boolean;
  created_at: string;
}

export interface AccountInsert {
  id?: string;
  user_id: string;
  name: string;
  type: AccountType;
  parent_account_id?: string | null;
  pocket_type?: PocketType;
  target_amount?: number | null;
  balance?: number;
  color?: string | null;
  icon?: string | null;
  is_archived?: boolean;
  created_at?: string;
}

export type AccountUpdate = Partial<AccountInsert>;

export interface Category {
  id: string;
  user_id: string;
  name: string;
  type: CategoryType;
  icon: string;
  created_at: string;
}

export interface CategoryInsert {
  id?: string;
  user_id: string;
  name: string;
  type: CategoryType;
  icon?: string;
  created_at?: string;
}

export type CategoryUpdate = Partial<CategoryInsert>;

export interface Transaction {
  id: string;
  user_id: string;
  type: TransactionType;
  amount: number;
  account_id: string;
  to_account_id: string | null;
  category_id: string | null;
  is_operational: boolean;
  note: string | null;
  source: TransactionSource;
  external_ref_id: string | null;
  transaction_date: string;
  created_at: string;
}

export interface TransactionInsert {
  id?: string;
  user_id: string;
  type: TransactionType;
  amount: number;
  account_id: string;
  to_account_id?: string | null;
  category_id?: string | null;
  is_operational?: boolean;
  note?: string | null;
  source?: TransactionSource;
  external_ref_id?: string | null;
  transaction_date?: string;
  created_at?: string;
}

export type TransactionUpdate = Partial<TransactionInsert>;

export interface TransactionPreset {
  id: string;
  user_id: string;
  title: string;
  type: TransactionType;
  amount: number;
  account_id: string;
  to_account_id: string | null;
  category_id: string | null;
  is_operational: boolean;
  note: string | null;
  created_at: string;
}

export interface TransactionPresetInsert {
  id?: string;
  user_id: string;
  title: string;
  type: TransactionType;
  amount: number;
  account_id: string;
  to_account_id?: string | null;
  category_id?: string | null;
  is_operational?: boolean;
  note?: string | null;
  created_at?: string;
}

export type TransactionPresetUpdate = Partial<TransactionPresetInsert>;

// Satisfies Supabase GenericTable's Record<string, unknown> constraint for interfaces.
type TableRow<T> = { [K in keyof T]: T[K] };

export interface Database {
  public: {
    Tables: {
      accounts: {
        Row: TableRow<Account>;
        Insert: TableRow<AccountInsert>;
        Update: TableRow<AccountUpdate>;
        Relationships: [];
      };
      categories: {
        Row: TableRow<Category>;
        Insert: TableRow<CategoryInsert>;
        Update: TableRow<CategoryUpdate>;
        Relationships: [];
      };
      transactions: {
        Row: TableRow<Transaction>;
        Insert: TableRow<TransactionInsert>;
        Update: TableRow<TransactionUpdate>;
        Relationships: [];
      };
      transaction_presets: {
        Row: TableRow<TransactionPreset>;
        Insert: TableRow<TransactionPresetInsert>;
        Update: TableRow<TransactionPresetUpdate>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      record_transaction: {
        Args: {
          p_type: TransactionType;
          p_amount: number;
          p_account_id: string;
          p_to_account_id?: string | null;
          p_category_id?: string | null;
          p_is_operational?: boolean;
          p_note?: string | null;
          p_transaction_date?: string;
          p_admin_fee?: number;
          p_pass_through_expense?: boolean;
        };
        Returns: string;
      };
      delete_transaction_and_revert: {
        Args: {
          p_transaction_id: string;
        };
        Returns: undefined;
      };
      update_transaction_and_adjust: {
        Args: {
          p_transaction_id: string;
          p_type: TransactionType;
          p_amount: number;
          p_account_id: string;
          p_to_account_id?: string | null;
          p_category_id?: string | null;
          p_is_operational?: boolean;
          p_note?: string | null;
          p_transaction_date?: string;
        };
        Returns: undefined;
      };
      reconcile_account_balance: {
        Args: {
          p_account_id: string;
          p_actual_balance: number;
          p_note?: string;
        };
        Returns: number;
      };
      reset_routine_pocket: {
        Args: {
          p_pocket_id: string;
          p_return_to_parent?: boolean;
        };
        Returns: undefined;
      };
      archive_pocket: {
        Args: {
          p_pocket_id: string;
        };
        Returns: undefined;
      };
    };
  };
}
