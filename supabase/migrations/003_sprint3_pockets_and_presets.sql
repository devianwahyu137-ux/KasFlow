-- 003_sprint3_pockets_and_presets.sql
-- Idempotent migration for 1-tap transaction presets and atomic pocket lifecycle RPCs.

-- 1. TRANSACTION PRESETS TABLE
create table if not exists public.transaction_presets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  title text not null,
  type text not null check (type in ('income', 'expense', 'transfer')),
  amount numeric(15, 2) not null check (amount > 0),
  account_id uuid references public.accounts(id) on delete cascade not null,
  to_account_id uuid references public.accounts(id) on delete cascade,
  category_id uuid references public.categories(id) on delete set null,
  is_operational boolean not null default true,
  note text,
  created_at timestamptz default now()
);

create index if not exists transaction_presets_user_id_idx
  on public.transaction_presets(user_id, created_at asc);

alter table public.transaction_presets enable row level security;

drop policy if exists "transaction_presets_select_own" on public.transaction_presets;
create policy "transaction_presets_select_own" on public.transaction_presets
  for select using (auth.uid() = user_id);

drop policy if exists "transaction_presets_insert_own" on public.transaction_presets;
create policy "transaction_presets_insert_own" on public.transaction_presets
  for insert with check (auth.uid() = user_id);

drop policy if exists "transaction_presets_update_own" on public.transaction_presets;
create policy "transaction_presets_update_own" on public.transaction_presets
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "transaction_presets_delete_own" on public.transaction_presets;
create policy "transaction_presets_delete_own" on public.transaction_presets
  for delete using (auth.uid() = user_id);

-- 2. RESET ROUTINE POCKET RPC
create or replace function public.reset_routine_pocket(
  p_pocket_id uuid,
  p_return_to_parent boolean default true
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_pocket public.accounts%rowtype;
begin
  if v_user_id is null then
    raise exception 'Tidak terautentikasi';
  end if;

  select * into v_pocket
  from public.accounts
  where id = p_pocket_id
    and user_id = v_user_id
    and parent_account_id is not null
    and pocket_type = 'routine'
    and is_archived = false
  for update;

  if not found then
    raise exception 'Pocket rutin tidak ditemukan';
  end if;

  if coalesce(p_return_to_parent, true) and v_pocket.balance > 0 then
    perform id
    from public.accounts
    where id = v_pocket.parent_account_id
      and user_id = v_user_id
    for update;

    if not found then
      raise exception 'Rekening induk tidak ditemukan';
    end if;

    insert into public.transactions (
      user_id,
      type,
      amount,
      account_id,
      to_account_id,
      category_id,
      is_operational,
      note,
      source,
      transaction_date
    ) values (
      v_user_id,
      'transfer',
      v_pocket.balance,
      p_pocket_id,
      v_pocket.parent_account_id,
      null,
      false,
      'Reset Pocket Rutin',
      'web',
      now()
    );

    update public.accounts
    set balance = balance + v_pocket.balance
    where id = v_pocket.parent_account_id and user_id = v_user_id;
  end if;

  update public.accounts
  set balance = 0
  where id = p_pocket_id and user_id = v_user_id;
end;
$$;

-- 3. ARCHIVE POCKET RPC
create or replace function public.archive_pocket(
  p_pocket_id uuid
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_pocket public.accounts%rowtype;
begin
  if v_user_id is null then
    raise exception 'Tidak terautentikasi';
  end if;

  select * into v_pocket
  from public.accounts
  where id = p_pocket_id
    and user_id = v_user_id
    and parent_account_id is not null
    and is_archived = false
  for update;

  if not found then
    raise exception 'Pocket tidak ditemukan';
  end if;

  if v_pocket.balance > 0 then
    perform id
    from public.accounts
    where id = v_pocket.parent_account_id
      and user_id = v_user_id
    for update;

    if not found then
      raise exception 'Rekening induk tidak ditemukan';
    end if;

    insert into public.transactions (
      user_id,
      type,
      amount,
      account_id,
      to_account_id,
      category_id,
      is_operational,
      note,
      source,
      transaction_date
    ) values (
      v_user_id,
      'transfer',
      v_pocket.balance,
      p_pocket_id,
      v_pocket.parent_account_id,
      null,
      false,
      'Sisa Saldo Arsip Pocket',
      'web',
      now()
    );

    update public.accounts
    set balance = balance + v_pocket.balance
    where id = v_pocket.parent_account_id and user_id = v_user_id;
  end if;

  update public.accounts
  set balance = 0,
      is_archived = true
  where id = p_pocket_id and user_id = v_user_id;
end;
$$;

revoke all on function public.reset_routine_pocket(uuid, boolean) from public, anon;
grant execute on function public.reset_routine_pocket(uuid, boolean) to authenticated;

revoke all on function public.archive_pocket(uuid) from public, anon;
grant execute on function public.archive_pocket(uuid) to authenticated;
