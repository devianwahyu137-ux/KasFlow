-- 001_initial_schema.sql
-- Idempotent initial schema for personal finance app (accounts, categories, transactions),
-- strict RLS policies, and automatic Indonesian default categories for new users.

-- 1. ACCOUNTS (Main accounts & virtual sub-pockets)
create table if not exists public.accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  name text not null,
  type text not null check (type in ('bank', 'ewallet', 'cash')),
  parent_account_id uuid references public.accounts(id) on delete cascade,
  pocket_type text not null default 'main' check (pocket_type in ('main', 'goal', 'routine')),
  target_amount numeric(15, 2) default 0,
  balance numeric(15, 2) not null default 0,
  color text default '#10B981',
  icon text default 'wallet',
  is_archived boolean not null default false,
  created_at timestamptz default now()
);

create index if not exists accounts_user_id_idx on public.accounts(user_id);
create index if not exists accounts_parent_account_id_idx on public.accounts(parent_account_id);

-- 2. CATEGORIES
create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  name text not null,
  type text not null check (type in ('income', 'expense')),
  icon text not null default 'tag',
  created_at timestamptz default now()
);

create index if not exists categories_user_id_idx on public.categories(user_id);

-- 3. TRANSACTIONS
create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  type text not null check (type in ('income', 'expense', 'transfer')),
  amount numeric(15, 2) not null check (amount > 0),
  account_id uuid references public.accounts(id) on delete restrict not null,
  to_account_id uuid references public.accounts(id) on delete restrict,
  category_id uuid references public.categories(id) on delete set null,
  is_operational boolean not null default true,
  note text,
  source text not null default 'web' check (source in ('web', 'telegram')),
  external_ref_id text,
  transaction_date timestamptz not null default now(),
  created_at timestamptz default now()
);

create index if not exists transactions_user_id_date_idx
  on public.transactions(user_id, transaction_date desc);
create unique index if not exists transactions_source_external_ref_uidx
  on public.transactions(user_id, source, external_ref_id)
  where external_ref_id is not null;

-- 4. ROW LEVEL SECURITY (RLS)
alter table public.accounts enable row level security;
alter table public.categories enable row level security;
alter table public.transactions enable row level security;

-- Accounts policies
drop policy if exists "accounts_select_own" on public.accounts;
create policy "accounts_select_own" on public.accounts
  for select using (auth.uid() = user_id);

drop policy if exists "accounts_insert_own" on public.accounts;
create policy "accounts_insert_own" on public.accounts
  for insert with check (auth.uid() = user_id);

drop policy if exists "accounts_update_own" on public.accounts;
create policy "accounts_update_own" on public.accounts
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "accounts_delete_own" on public.accounts;
create policy "accounts_delete_own" on public.accounts
  for delete using (auth.uid() = user_id);

-- Categories policies
drop policy if exists "categories_select_own" on public.categories;
create policy "categories_select_own" on public.categories
  for select using (auth.uid() = user_id);

drop policy if exists "categories_insert_own" on public.categories;
create policy "categories_insert_own" on public.categories
  for insert with check (auth.uid() = user_id);

drop policy if exists "categories_update_own" on public.categories;
create policy "categories_update_own" on public.categories
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "categories_delete_own" on public.categories;
create policy "categories_delete_own" on public.categories
  for delete using (auth.uid() = user_id);

-- Transactions policies
drop policy if exists "transactions_select_own" on public.transactions;
create policy "transactions_select_own" on public.transactions
  for select using (auth.uid() = user_id);

drop policy if exists "transactions_insert_own" on public.transactions;
create policy "transactions_insert_own" on public.transactions
  for insert with check (auth.uid() = user_id);

drop policy if exists "transactions_update_own" on public.transactions;
create policy "transactions_update_own" on public.transactions
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "transactions_delete_own" on public.transactions;
create policy "transactions_delete_own" on public.transactions
  for delete using (auth.uid() = user_id);

-- 5. AUTO-SEED DEFAULT INDONESIAN CATEGORIES ON SIGN-UP
create or replace function public.seed_default_categories(target_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.categories where user_id = target_user_id
  ) then
    insert into public.categories (user_id, name, type, icon)
    values
      -- Expense categories
      (target_user_id, 'Makan & Minum', 'expense', 'utensils'),
      (target_user_id, 'Kopi & Jajan', 'expense', 'coffee'),
      (target_user_id, 'Transportasi', 'expense', 'car'),
      (target_user_id, 'Tagihan & Kos', 'expense', 'receipt'),
      (target_user_id, 'Belanja & Gaya Hidup', 'expense', 'shopping-bag'),
      (target_user_id, 'Sedekah & Sosial', 'expense', 'heart'),
      (target_user_id, 'Biaya Admin Bank', 'expense', 'landmark'),
      (target_user_id, 'Lainnya', 'expense', 'more-horizontal'),
      -- Income categories
      (target_user_id, 'Pemasukan Utama', 'income', 'briefcase'),
      (target_user_id, 'Profit Trading & Investasi', 'income', 'trending-up'),
      (target_user_id, 'Bonus & Cashback', 'income', 'gift'),
      (target_user_id, 'Lainnya', 'income', 'plus-circle');
  end if;
end;
$$;

-- Restrict direct RPC calls from clients; only internal triggers/admins should invoke this.
revoke all on function public.seed_default_categories(uuid) from public, anon, authenticated;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.seed_default_categories(new.id);
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Backfill existing users who have no categories yet (safe/idempotent on empty or populated DBs).
do $$
declare
  u record;
begin
  for u in select id from auth.users loop
    perform public.seed_default_categories(u.id);
  end loop;
end;
$$;
