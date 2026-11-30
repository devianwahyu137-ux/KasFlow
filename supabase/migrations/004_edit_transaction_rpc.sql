-- 004_edit_transaction_rpc.sql
-- Idempotent atomic PostgreSQL RPC function (SECURITY INVOKER) to edit an existing
-- transaction and atomically revert the old balance effect before applying the new one.

create or replace function public.update_transaction_and_adjust(
  p_transaction_id uuid,
  p_type text,
  p_amount numeric,
  p_account_id uuid,
  p_to_account_id uuid default null,
  p_category_id uuid default null,
  p_is_operational boolean default true,
  p_note text default null,
  p_transaction_date timestamptz default now()
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_old public.transactions%rowtype;
  v_new_to_id uuid := case when p_type = 'transfer' then p_to_account_id else null end;
  v_tx_date timestamptz := coalesce(p_transaction_date, now());
  v_is_op boolean := coalesce(p_is_operational, true);
  v_note text := nullif(trim(p_note), '');
  v_new_valid_count int;
begin
  if v_user_id is null then
    raise exception 'Tidak terautentikasi';
  end if;

  if p_type not in ('income', 'expense', 'transfer') then
    raise exception 'Tipe transaksi tidak valid: %', p_type;
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'Nominal transaksi harus lebih dari 0';
  end if;

  if p_type = 'transfer' and (p_to_account_id is null or p_to_account_id = p_account_id) then
    raise exception 'Rekening tujuan transfer harus berbeda dari rekening asal';
  end if;

  select * into v_old
  from public.transactions
  where id = p_transaction_id and user_id = v_user_id
  for update;

  if not found then
    raise exception 'Transaksi tidak ditemukan';
  end if;

  if p_category_id is not null and not exists (
    select 1 from public.categories where id = p_category_id and user_id = v_user_id
  ) then
    raise exception 'Kategori tidak ditemukan';
  end if;

  -- Lock all involved accounts (old + new) in deterministic UUID order to prevent deadlocks.
  perform id
  from public.accounts
  where id in (v_old.account_id, v_old.to_account_id, p_account_id, v_new_to_id)
    and user_id = v_user_id
  order by id
  for update;

  -- Validate ownership of new target account(s).
  select count(*) into v_new_valid_count
  from public.accounts
  where id in (p_account_id, v_new_to_id)
    and user_id = v_user_id;

  if (p_type = 'transfer' and v_new_valid_count <> 2)
     or (p_type <> 'transfer' and v_new_valid_count <> 1) then
    raise exception 'Rekening yang dipilih tidak valid atau tidak memiliki akses';
  end if;

  -- 1. Revert old transaction's exact balance effect.
  if v_old.type = 'income' then
    update public.accounts
    set balance = balance - v_old.amount
    where id = v_old.account_id and user_id = v_user_id;
  elsif v_old.type = 'expense' then
    update public.accounts
    set balance = balance + v_old.amount
    where id = v_old.account_id and user_id = v_user_id;
  elsif v_old.type = 'transfer' then
    update public.accounts
    set balance = balance + v_old.amount
    where id = v_old.account_id and user_id = v_user_id;

    if v_old.to_account_id is not null then
      update public.accounts
      set balance = balance - v_old.amount
      where id = v_old.to_account_id and user_id = v_user_id;
    end if;
  end if;

  -- 2. Update the transaction row.
  update public.transactions
  set type = p_type,
      amount = p_amount,
      account_id = p_account_id,
      to_account_id = v_new_to_id,
      category_id = case when p_type = 'transfer' then null else p_category_id end,
      is_operational = v_is_op,
      note = v_note,
      transaction_date = v_tx_date
  where id = p_transaction_id and user_id = v_user_id;

  -- 3. Apply new transaction's exact balance effect.
  if p_type = 'income' then
    update public.accounts
    set balance = balance + p_amount
    where id = p_account_id and user_id = v_user_id;
  elsif p_type = 'expense' then
    update public.accounts
    set balance = balance - p_amount
    where id = p_account_id and user_id = v_user_id;
  elsif p_type = 'transfer' then
    update public.accounts
    set balance = balance - p_amount
    where id = p_account_id and user_id = v_user_id;

    update public.accounts
    set balance = balance + p_amount
    where id = v_new_to_id and user_id = v_user_id;
  end if;
end;
$$;

revoke all on function public.update_transaction_and_adjust(uuid, text, numeric, uuid, uuid, uuid, boolean, text, timestamptz) from public, anon;
grant execute on function public.update_transaction_and_adjust(uuid, text, numeric, uuid, uuid, uuid, boolean, text, timestamptz) to authenticated;
