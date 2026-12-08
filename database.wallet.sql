-- Credit account schema and transactional procedures.
-- Run in Supabase SQL Editor after database.sql.

create extension if not exists pgcrypto;

create table if not exists public.wallet_accounts (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  ra text not null,
  student_name text not null,
  balance numeric(10, 2) not null default 0 check (balance >= 0),
  pin_hash text,
  pin_failed_attempts smallint not null default 0,
  pin_locked_until timestamptz,
  last_low_balance_email_at timestamptz,
  active boolean not null default true,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists wallet_accounts_email_lower_uidx
  on public.wallet_accounts (lower(email));
create unique index if not exists wallet_accounts_ra_upper_uidx
  on public.wallet_accounts (upper(ra));

create table if not exists public.wallet_topups (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.wallet_accounts(id),
  amount numeric(10, 2) not null check (amount > 0),
  idempotency_key text not null unique,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'expired', 'refunded')),
  mercado_pago_payment_id text unique,
  payment_status text,
  pix_qr_code text,
  pix_qr_code_base64 text,
  pix_ticket_url text,
  expires_at timestamptz,
  approved_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.wallet_ledger (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.wallet_accounts(id),
  kind text not null
    check (kind in ('topup', 'purchase', 'refund', 'adjustment', 'pin_change')),
  amount numeric(10, 2) not null,
  balance_after numeric(10, 2) not null check (balance_after >= 0),
  pedido_id uuid references public.pedidos(id),
  topup_id uuid references public.wallet_topups(id),
  related_transaction_id uuid references public.wallet_ledger(id),
  idempotency_key text not null unique,
  description text not null,
  created_at timestamptz not null default now(),
  check (
    (kind = 'topup' and amount > 0 and topup_id is not null)
    or (kind = 'purchase' and amount < 0 and pedido_id is not null)
    or (kind = 'refund' and amount > 0 and related_transaction_id is not null)
    or (kind = 'adjustment' and amount <> 0)
    or (kind = 'pin_change' and amount = 0)
  )
);

create index if not exists wallet_ledger_account_created_idx
  on public.wallet_ledger (account_id, created_at desc);
create index if not exists wallet_ledger_pedido_idx
  on public.wallet_ledger (pedido_id)
  where pedido_id is not null;

create table if not exists public.wallet_pin_challenges (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.wallet_accounts(id) on delete cascade,
  code_hash text not null,
  attempts smallint not null default 0,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists wallet_pin_challenges_account_created_idx
  on public.wallet_pin_challenges (account_id, created_at desc);

create table if not exists public.wallet_email_queue (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.wallet_accounts(id),
  event_type text not null
    check (event_type in ('topup_receipt', 'purchase_receipt', 'refund_receipt', 'low_balance', 'pin_changed')),
  recipient text not null,
  payload jsonb not null default '{}'::jsonb,
  event_key text not null unique,
  status text not null default 'pending'
    check (status in ('pending', 'sent', 'failed')),
  attempts smallint not null default 0,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists wallet_email_queue_status_created_idx
  on public.wallet_email_queue (status, created_at desc);

alter table public.pedidos add column if not exists forma_pagamento text;

create or replace view public.relatorio_vendas_confirmadas as
select
  p.id,
  p.numero_pedido,
  p.cliente_nome,
  p.cliente_email,
  p.canal_venda,
  p.turno,
  p.total,
  p.status,
  p.status_pagamento,
  p.created_at as horario_compra,
  coalesce(p.horario_pagamento_confirmado, p.pago_em) as horario_pagamento_confirmado,
  coalesce(
    json_agg(
      json_build_object(
        'produto_nome', i.produto_nome,
        'quantidade', i.quantidade,
        'preco_unitario', i.preco_unitario,
        'subtotal', i.subtotal
      ) order by i.created_at
    ) filter (where i.id is not null),
    '[]'::json
  ) as itens,
  p.forma_pagamento
from public.pedidos p
left join public.itens_pedido i on i.pedido_id = p.id
where p.status_pagamento = 'approved'
group by p.id;

alter table public.wallet_accounts enable row level security;
alter table public.wallet_topups enable row level security;
alter table public.wallet_ledger enable row level security;
alter table public.wallet_pin_challenges enable row level security;
alter table public.wallet_email_queue enable row level security;

revoke all on public.wallet_accounts from anon, authenticated;
revoke all on public.wallet_topups from anon, authenticated;
revoke all on public.wallet_ledger from anon, authenticated;
revoke all on public.wallet_pin_challenges from anon, authenticated;
revoke all on public.wallet_email_queue from anon, authenticated;

create or replace function public.wallet_admin_upsert_student(
  p_email text,
  p_ra text,
  p_student_name text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_ra text := upper(regexp_replace(coalesce(p_ra, ''), '\s', '', 'g'));
  v_name text := trim(coalesce(p_student_name, ''));
  v_account public.wallet_accounts%rowtype;
begin
  if not public.is_admin() then
    raise exception 'admin_required';
  end if;
  if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or length(v_email) > 254 then
    raise exception 'invalid_email';
  end if;
  if v_ra = '' or length(v_ra) > 32 then
    raise exception 'invalid_ra';
  end if;
  if v_name = '' or length(v_name) > 120 then
    raise exception 'invalid_student_name';
  end if;

  select * into v_account
  from public.wallet_accounts
  where lower(email) = v_email or upper(ra) = v_ra
  for update;

  if found then
    if lower(v_account.email) <> v_email or upper(v_account.ra) <> v_ra then
      raise exception 'email_or_ra_already_linked';
    end if;
    update public.wallet_accounts
    set student_name = v_name, active = true, updated_at = now()
    where id = v_account.id;
  else
    insert into public.wallet_accounts (email, ra, student_name, created_by)
    values (v_email, v_ra, v_name, auth.uid())
    returning * into v_account;
  end if;

  return jsonb_build_object(
    'id', v_account.id,
    'email', v_email,
    'ra', v_ra,
    'student_name', v_name,
    'balance', v_account.balance,
    'pin_configured', v_account.pin_hash is not null,
    'active', true
  );
end;
$$;

create or replace function public.wallet_admin_set_active(p_account_id uuid, p_active boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'admin_required';
  end if;
  update public.wallet_accounts
  set active = p_active, updated_at = now()
  where id = p_account_id;
  if not found then
    raise exception 'wallet_account_not_found';
  end if;
  return jsonb_build_object('ok', true, 'active', p_active);
end;
$$;

create or replace function public.wallet_admin_refund(
  p_transaction_id uuid,
  p_amount numeric,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_original public.wallet_ledger%rowtype;
  v_refund_id uuid;
  v_refunded numeric(10, 2);
  v_balance numeric(10, 2);
  v_reason text := trim(coalesce(p_reason, ''));
begin
  if not public.is_admin() then
    raise exception 'admin_required';
  end if;
  if p_amount is null or p_amount <= 0 or v_reason = '' or length(v_reason) > 240 then
    raise exception 'invalid_refund';
  end if;

  select * into v_original
  from public.wallet_ledger
  where id = p_transaction_id and kind = 'purchase'
  for update;
  if not found then
    raise exception 'purchase_not_found';
  end if;

  select coalesce(sum(amount), 0) into v_refunded
  from public.wallet_ledger
  where kind = 'refund' and related_transaction_id = v_original.id;
  if p_amount > abs(v_original.amount) - v_refunded then
    raise exception 'refund_exceeds_purchase';
  end if;

  update public.wallet_accounts
  set balance = balance + p_amount, updated_at = now()
  where id = v_original.account_id
  returning balance into v_balance;

  insert into public.wallet_ledger (
    account_id, kind, amount, balance_after, related_transaction_id,
    idempotency_key, description
  )
  values (
    v_original.account_id, 'refund', p_amount, v_balance, v_original.id,
    'refund:' || v_original.id::text || ':' || gen_random_uuid()::text,
    v_reason
  )
  returning id into v_refund_id;

  insert into public.wallet_email_queue (
    account_id, event_type, recipient, payload, event_key
  )
  select a.id, 'refund_receipt', a.email,
    jsonb_build_object('amount', p_amount, 'balance', v_balance, 'reason', v_reason),
    'refund:' || v_refund_id::text
  from public.wallet_accounts a
  where a.id = v_original.account_id;

  return jsonb_build_object(
    'ok', true, 'balance', v_balance, 'refunded', p_amount,
    'refund_id', v_refund_id
  );
end;
$$;

create or replace function public.wallet_admin_list_accounts()
returns setof jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'admin_required';
  end if;
  return query
  select jsonb_build_object(
    'id', a.id,
    'email', a.email,
    'ra', a.ra,
    'student_name', a.student_name,
    'balance', a.balance,
    'active', a.active,
    'pin_configured', a.pin_hash is not null,
    'created_at', a.created_at
  )
  from public.wallet_accounts a
  order by a.student_name;
end;
$$;

create or replace function public.wallet_admin_list_activity(p_limit integer default 200)
returns setof jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'admin_required';
  end if;
  return query
  select jsonb_build_object(
    'id', l.id,
    'account_id', l.account_id,
    'student_name', a.student_name,
    'email', a.email,
    'ra', a.ra,
    'kind', l.kind,
    'amount', l.amount,
    'balance_after', l.balance_after,
    'pedido_id', l.pedido_id,
    'description', l.description,
    'created_at', l.created_at
  )
  from public.wallet_ledger l
  join public.wallet_accounts a on a.id = l.account_id
  order by l.created_at desc
  limit greatest(1, least(coalesce(p_limit, 200), 1000));
end;
$$;

create or replace function public.wallet_admin_list_email_queue(p_limit integer default 200)
returns setof jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'admin_required';
  end if;
  return query
  select jsonb_build_object(
    'id', q.id,
    'student_name', a.student_name,
    'recipient', q.recipient,
    'event_type', q.event_type,
    'status', q.status,
    'attempts', q.attempts,
    'last_error', q.last_error,
    'created_at', q.created_at,
    'sent_at', q.sent_at
  )
  from public.wallet_email_queue q
  join public.wallet_accounts a on a.id = q.account_id
  order by q.created_at desc
  limit greatest(1, least(coalesce(p_limit, 200), 1000));
end;
$$;

create or replace function public.wallet_create_topup(
  p_email text,
  p_ra text,
  p_amount numeric,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account public.wallet_accounts%rowtype;
  v_topup public.wallet_topups%rowtype;
begin
  if p_amount is null or p_amount <= 0 or p_amount > 99999999 then
    raise exception 'invalid_topup_amount';
  end if;
  if coalesce(p_idempotency_key, '') !~ '^[0-9a-fA-F-]{36}$' then
    raise exception 'invalid_idempotency_key';
  end if;

  select * into v_account
  from public.wallet_accounts
  where lower(email) = lower(trim(coalesce(p_email, '')))
    and upper(ra) = upper(regexp_replace(coalesce(p_ra, ''), '\s', '', 'g'))
    and active = true
  for update;
  if not found then
    raise exception 'wallet_account_not_found';
  end if;

  select * into v_topup
  from public.wallet_topups
  where idempotency_key = p_idempotency_key
  for update;
  if found then
    if v_topup.account_id <> v_account.id or v_topup.amount <> round(p_amount, 2) then
      raise exception 'idempotency_key_conflict';
    end if;
    return jsonb_build_object(
      'topup_id', v_topup.id,
      'account_id', v_account.id,
      'student_name', v_account.student_name,
      'email', v_account.email,
      'amount', v_topup.amount,
      'status', v_topup.status,
      'payment_id', v_topup.mercado_pago_payment_id,
      'qr_code', v_topup.pix_qr_code,
      'qr_code_base64', v_topup.pix_qr_code_base64,
      'ticket_url', v_topup.pix_ticket_url,
      'expires_at', v_topup.expires_at
    );
  end if;

  insert into public.wallet_topups (account_id, amount, idempotency_key)
  values (v_account.id, round(p_amount, 2), p_idempotency_key)
  returning * into v_topup;

  return jsonb_build_object(
    'topup_id', v_topup.id,
    'account_id', v_account.id,
    'student_name', v_account.student_name,
    'email', v_account.email,
    'amount', v_topup.amount
  );
end;
$$;

create or replace function public.wallet_update_topup_payment(
  p_topup_id uuid,
  p_payment_id text,
  p_payment_status text,
  p_qr_code text,
  p_qr_code_base64 text,
  p_ticket_url text,
  p_expires_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.wallet_topups
  set mercado_pago_payment_id = p_payment_id,
      payment_status = p_payment_status,
      pix_qr_code = p_qr_code,
      pix_qr_code_base64 = p_qr_code_base64,
      pix_ticket_url = p_ticket_url,
      expires_at = p_expires_at
  where id = p_topup_id and status = 'pending';
  if not found then
    raise exception 'pending_topup_not_found';
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.wallet_confirm_topup(
  p_topup_id uuid,
  p_payment_id text,
  p_amount numeric
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_topup public.wallet_topups%rowtype;
  v_balance numeric(10, 2);
begin
  select * into v_topup
  from public.wallet_topups
  where id = p_topup_id
  for update;
  if not found then
    raise exception 'topup_not_found';
  end if;

  if v_topup.status = 'approved' then
    return jsonb_build_object('ok', true, 'credited', false, 'status', 'approved');
  end if;
  if v_topup.status <> 'pending'
    or v_topup.mercado_pago_payment_id <> p_payment_id
    or round(v_topup.amount, 2) <> round(coalesce(p_amount, 0), 2) then
    raise exception 'topup_payment_mismatch';
  end if;

  update public.wallet_accounts
  set balance = balance + v_topup.amount, updated_at = now()
  where id = v_topup.account_id
  returning balance into v_balance;

  update public.wallet_topups
  set status = 'approved', payment_status = 'approved', approved_at = now()
  where id = v_topup.id;

  insert into public.wallet_ledger (
    account_id, kind, amount, balance_after, topup_id, idempotency_key, description
  )
  values (
    v_topup.account_id, 'topup', v_topup.amount, v_balance, v_topup.id,
    'topup:' || v_topup.id::text, 'Recarga via Pix'
  );

  insert into public.wallet_email_queue (
    account_id, event_type, recipient, payload, event_key
  )
  select a.id, 'topup_receipt', a.email,
    jsonb_build_object('amount', v_topup.amount, 'balance', v_balance, 'topup_id', v_topup.id),
    'topup:' || v_topup.id::text
  from public.wallet_accounts a
  where a.id = v_topup.account_id
  on conflict (event_key) do nothing;

  return jsonb_build_object('ok', true, 'credited', true, 'balance', v_balance);
end;
$$;

create or replace function public.wallet_purchase(
  p_email text,
  p_ra text,
  p_pin text,
  p_items jsonb,
  p_idempotency_key text,
  p_turno text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_account public.wallet_accounts%rowtype;
  v_product public.produtos%rowtype;
  v_item record;
  v_order public.pedidos%rowtype;
  v_total numeric(10, 2) := 0;
  v_balance numeric(10, 2);
  v_quantity integer;
  v_order_items jsonb := '[]'::jsonb;
  v_now timestamptz := now();
  v_order_number integer;
begin
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'empty_purchase';
  end if;
  if exists (
    select 1
    from jsonb_to_recordset(p_items) as x(product_id uuid, quantity integer)
    where x.product_id is null or x.quantity is null or x.quantity < 1 or x.quantity > 99
  ) then
    raise exception 'invalid_purchase_item';
  end if;

  select * into v_account
  from public.wallet_accounts
  where lower(email) = lower(trim(coalesce(p_email, '')))
    and upper(ra) = upper(regexp_replace(coalesce(p_ra, ''), '\s', '', 'g'))
  for update;
  if not found or not v_account.active then
    return jsonb_build_object('ok', false, 'status', 'wallet_account_not_found');
  end if;
  if v_account.pin_hash is null then
    return jsonb_build_object('ok', false, 'status', 'pin_not_configured');
  end if;
  if v_account.pin_locked_until is not null and v_account.pin_locked_until > v_now then
    return jsonb_build_object(
      'ok', false, 'status', 'pin_locked',
      'retry_after', v_account.pin_locked_until
    );
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{6}$' then
    return jsonb_build_object('ok', false, 'status', 'invalid_pin');
  end if;
  if crypt(p_pin, v_account.pin_hash) <> v_account.pin_hash then
    update public.wallet_accounts
    set pin_failed_attempts = case
          when pin_locked_until is not null and pin_locked_until <= v_now then 1
          else pin_failed_attempts + 1
        end,
        pin_locked_until = case
          when pin_failed_attempts >= 4 then v_now + interval '15 minutes'
          else pin_locked_until
        end,
        updated_at = v_now
    where id = v_account.id
    returning * into v_account;
    return jsonb_build_object(
      'ok', false,
      'status', case when v_account.pin_locked_until > v_now then 'pin_locked' else 'invalid_pin' end,
      'attempts_remaining', greatest(0, 5 - v_account.pin_failed_attempts),
      'retry_after', v_account.pin_locked_until
    );
  end if;

  update public.wallet_accounts
  set pin_failed_attempts = 0, pin_locked_until = null, updated_at = v_now
  where id = v_account.id;

  if coalesce(p_idempotency_key, '') !~ '^[0-9a-fA-F-]{36}$' then
    raise exception 'invalid_idempotency_key';
  end if;
  select l.pedido_id, l.balance_after, p.numero_pedido, p.total
  into v_item
  from public.wallet_ledger l
  join public.pedidos p on p.id = l.pedido_id
  where l.account_id = v_account.id
    and l.kind = 'purchase'
    and l.idempotency_key = 'purchase:' || p_idempotency_key;
  if found then
    select coalesce(jsonb_agg(jsonb_build_object(
      'produto_id', i.produto_id,
      'produto_nome', i.produto_nome,
      'quantidade', i.quantidade,
      'preco_unitario', i.preco_unitario,
      'subtotal', i.subtotal
    ) order by i.created_at), '[]'::jsonb)
    into v_order_items
    from public.itens_pedido i
    where i.pedido_id = v_item.pedido_id;
    return jsonb_build_object(
      'ok', true, 'status', 'paid', 'order_id', v_item.pedido_id,
      'order_number', v_item.numero_pedido, 'total', v_item.total,
      'balance', v_item.balance_after, 'items', v_order_items,
      'duplicate', true
    );
  end if;

  for v_item in
    select x.product_id, sum(x.quantity)::integer as quantity
    from jsonb_to_recordset(p_items) as x(product_id uuid, quantity integer)
    group by x.product_id
  loop
    v_quantity := v_item.quantity;
    if v_item.product_id is null or v_quantity is null or v_quantity < 1 or v_quantity > 99 then
      raise exception 'invalid_purchase_item';
    end if;
    select * into v_product
    from public.produtos
    where id = v_item.product_id and ativo = true
    for update;
    if not found then
      raise exception 'product_unavailable';
    end if;
    if v_product.estoque < v_quantity then
      raise exception 'insufficient_stock';
    end if;

    v_total := v_total + round(v_product.preco * v_quantity, 2);
    v_order_items := v_order_items || jsonb_build_array(jsonb_build_object(
      'produto_id', v_product.id,
      'produto_nome', v_product.nome,
      'quantidade', v_quantity,
      'preco_unitario', v_product.preco,
      'subtotal', round(v_product.preco * v_quantity, 2)
    ));
  end loop;

  if v_total <= 0 then
    raise exception 'invalid_purchase_total';
  end if;
  if v_account.balance < v_total then
    if v_account.last_low_balance_email_at is null
      or v_account.last_low_balance_email_at < v_now - interval '1 day' then
      insert into public.wallet_email_queue (
        account_id, event_type, recipient, payload, event_key
      )
      values (
        v_account.id, 'low_balance', v_account.email,
        jsonb_build_object('required', v_total, 'balance', v_account.balance),
        'low-balance:' || v_account.id::text || ':' || to_char(v_now at time zone 'UTC', 'YYYY-MM-DD')
      )
      on conflict (event_key) do nothing;
      update public.wallet_accounts set last_low_balance_email_at = v_now where id = v_account.id;
    end if;
    return jsonb_build_object(
      'ok', false, 'status', 'insufficient_balance',
      'balance', v_account.balance, 'required', v_total
    );
  end if;

  v_order_number := floor(random() * 9000 + 1000)::integer;
  insert into public.pedidos (
    numero_pedido, cliente_nome, cliente_email, total, canal_venda, turno,
    forma_pagamento,
    status, status_pagamento, pago_em, horario_pagamento_confirmado
  )
  values (
    v_order_number, v_account.student_name, v_account.email, v_total, 'totem', p_turno,
    'saldo', 'pago', 'approved', v_now, v_now
  )
  returning * into v_order;

  for v_item in
    select x.product_id, sum(x.quantity)::integer as quantity
    from jsonb_to_recordset(p_items) as x(product_id uuid, quantity integer)
    group by x.product_id
  loop
    select * into v_product from public.produtos where id = v_item.product_id for update;
    insert into public.itens_pedido (
      pedido_id, produto_id, produto_nome, quantidade, preco_unitario, subtotal
    )
    values (
      v_order.id, v_product.id, v_product.nome, v_item.quantity,
      v_product.preco, round(v_product.preco * v_item.quantity, 2)
    );
    update public.produtos
    set estoque = estoque - v_item.quantity
    where id = v_product.id;
  end loop;

  update public.wallet_accounts
  set balance = balance - v_total, updated_at = v_now
  where id = v_account.id
  returning balance into v_balance;

  insert into public.wallet_ledger (
    account_id, kind, amount, balance_after, pedido_id, idempotency_key, description
  )
  values (
    v_account.id, 'purchase', -v_total, v_balance, v_order.id,
    'purchase:' || p_idempotency_key, 'Compra no totem'
  );

  insert into public.wallet_email_queue (
    account_id, event_type, recipient, payload, event_key
  )
  values (
    v_account.id, 'purchase_receipt', v_account.email,
    jsonb_build_object(
      'order_id', v_order.id, 'order_number', v_order_number,
      'amount', v_total, 'balance', v_balance, 'items', v_order_items
    ),
    'purchase:' || v_order.id::text
  )
  on conflict (event_key) do nothing;

  return jsonb_build_object(
    'ok', true, 'status', 'paid', 'order_id', v_order.id,
    'order_number', v_order_number, 'total', v_total,
    'balance', v_balance, 'items', v_order_items
  );
end;
$$;

create or replace function public.wallet_create_pin_challenge(p_email text, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_account public.wallet_accounts%rowtype;
begin
  if coalesce(p_code, '') !~ '^[0-9]{8}$' then
    raise exception 'invalid_challenge';
  end if;
  select * into v_account
  from public.wallet_accounts
  where lower(email) = lower(trim(coalesce(p_email, '')))
    and active = true
  for update;
  if not found then
    return jsonb_build_object('ok', true);
  end if;

  if exists (
    select 1 from public.wallet_pin_challenges
    where account_id = v_account.id
      and created_at > now() - interval '10 minutes'
      and consumed_at is null
  ) then
    return jsonb_build_object('ok', false, 'status', 'challenge_recently_sent');
  end if;

  insert into public.wallet_pin_challenges (account_id, code_hash, expires_at)
  values (v_account.id, crypt(p_code, gen_salt('bf', 12)), now() + interval '10 minutes');

  return jsonb_build_object('ok', true, 'account_id', v_account.id, 'email', v_account.email);
end;
$$;

create or replace function public.wallet_finish_pin_change(
  p_email text,
  p_code text,
  p_pin text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_account public.wallet_accounts%rowtype;
  v_challenge public.wallet_pin_challenges%rowtype;
begin
  if coalesce(p_pin, '') !~ '^[0-9]{6}$' or coalesce(p_code, '') !~ '^[0-9]{8}$' then
    return jsonb_build_object('ok', false, 'status', 'invalid_input');
  end if;
  select * into v_account
  from public.wallet_accounts
  where lower(email) = lower(trim(coalesce(p_email, '')))
    and active = true
  for update;
  if not found then
    return jsonb_build_object('ok', false, 'status', 'wallet_account_not_found');
  end if;

  select * into v_challenge
  from public.wallet_pin_challenges
  where account_id = v_account.id and consumed_at is null
  order by created_at desc
  limit 1
  for update;
  if not found or v_challenge.expires_at <= now() or v_challenge.attempts >= 5 then
    return jsonb_build_object('ok', false, 'status', 'challenge_expired');
  end if;
  if crypt(p_code, v_challenge.code_hash) <> v_challenge.code_hash then
    update public.wallet_pin_challenges set attempts = attempts + 1 where id = v_challenge.id;
    return jsonb_build_object('ok', false, 'status', 'invalid_code');
  end if;

  update public.wallet_accounts
  set pin_hash = crypt(p_pin, gen_salt('bf', 12)),
      pin_failed_attempts = 0,
      pin_locked_until = null,
      updated_at = now()
  where id = v_account.id;
  update public.wallet_pin_challenges set consumed_at = now() where id = v_challenge.id;

  insert into public.wallet_ledger (
    account_id, kind, amount, balance_after, idempotency_key, description
  )
  values (
    v_account.id, 'pin_change', 0, v_account.balance,
    'pin-change:' || v_challenge.id::text, 'PIN de compras atualizado'
  );

  insert into public.wallet_email_queue (
    account_id, event_type, recipient, payload, event_key
  )
  values (
    v_account.id, 'pin_changed', v_account.email,
    jsonb_build_object('changed_at', now()),
    'pin-changed:' || v_challenge.id::text
  )
  on conflict (event_key) do nothing;

  return jsonb_build_object(
    'ok', true, 'status', 'pin_changed',
    'challenge_id', v_challenge.id
  );
end;
$$;

create or replace function public.wallet_my_account()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account public.wallet_accounts%rowtype;
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if auth.uid() is null or v_email = '' then
    raise exception 'authentication_required';
  end if;
  select * into v_account
  from public.wallet_accounts
  where lower(email) = v_email and active = true;
  if not found then
    return jsonb_build_object('linked', false);
  end if;

  return jsonb_build_object(
    'linked', true,
    'student_name', v_account.student_name,
    'email', v_account.email,
    'balance', v_account.balance,
    'pin_configured', v_account.pin_hash is not null,
    'active', v_account.active
  );
end;
$$;

create or replace function public.wallet_my_history(p_limit integer default 100)
returns setof jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_account_id uuid;
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
begin
  if auth.uid() is null or v_email = '' then
    raise exception 'authentication_required';
  end if;
  select id into v_account_id
  from public.wallet_accounts
  where lower(email) = v_email and active = true;
  if v_account_id is null then
    return;
  end if;

  return query
  select jsonb_build_object(
    'id', l.id, 'kind', l.kind, 'amount', l.amount,
    'balance_after', l.balance_after, 'description', l.description,
    'created_at', l.created_at, 'pedido_id', l.pedido_id,
    'order_number', p.numero_pedido,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', i.produto_nome, 'quantity', i.quantidade,
        'unit_price', i.preco_unitario, 'subtotal', i.subtotal
      ) order by i.created_at)
      from public.itens_pedido i
      where i.pedido_id = l.pedido_id
    ), '[]'::jsonb)
  )
  from public.wallet_ledger l
  left join public.pedidos p on p.id = l.pedido_id
  where l.account_id = v_account_id
  order by l.created_at desc
  limit greatest(1, least(coalesce(p_limit, 100), 500));
end;
$$;

revoke all on function public.wallet_admin_upsert_student(text, text, text) from public, anon;
revoke all on function public.wallet_admin_set_active(uuid, boolean) from public, anon;
revoke all on function public.wallet_admin_refund(uuid, numeric, text) from public, anon;
revoke all on function public.wallet_admin_list_accounts() from public, anon;
revoke all on function public.wallet_admin_list_activity(integer) from public, anon;
revoke all on function public.wallet_admin_list_email_queue(integer) from public, anon;
revoke all on function public.wallet_create_topup(text, text, numeric, text) from public, anon, authenticated;
revoke all on function public.wallet_update_topup_payment(uuid, text, text, text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.wallet_confirm_topup(uuid, text, numeric) from public, anon, authenticated;
revoke all on function public.wallet_purchase(text, text, text, jsonb, text, text) from public, anon, authenticated;
revoke all on function public.wallet_create_pin_challenge(text, text) from public, anon, authenticated;
revoke all on function public.wallet_finish_pin_change(text, text, text) from public, anon, authenticated;
revoke all on function public.wallet_my_account() from public, anon;
revoke all on function public.wallet_my_history(integer) from public, anon;

grant execute on function public.wallet_admin_upsert_student(text, text, text) to authenticated;
grant execute on function public.wallet_admin_set_active(uuid, boolean) to authenticated;
grant execute on function public.wallet_admin_refund(uuid, numeric, text) to authenticated;
grant execute on function public.wallet_admin_list_accounts() to authenticated;
grant execute on function public.wallet_admin_list_activity(integer) to authenticated;
grant execute on function public.wallet_admin_list_email_queue(integer) to authenticated;
grant execute on function public.wallet_create_topup(text, text, numeric, text) to service_role;
grant execute on function public.wallet_update_topup_payment(uuid, text, text, text, text, text, timestamptz) to service_role;
grant execute on function public.wallet_confirm_topup(uuid, text, numeric) to service_role;
grant execute on function public.wallet_purchase(text, text, text, jsonb, text, text) to service_role;
grant execute on function public.wallet_create_pin_challenge(text, text) to service_role;
grant execute on function public.wallet_finish_pin_change(text, text, text) to service_role;
grant execute on function public.wallet_my_account() to authenticated;
grant execute on function public.wallet_my_history(integer) to authenticated;
