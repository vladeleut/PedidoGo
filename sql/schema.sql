-- =====================================================================
-- PEDIDOGO V1 - SCRIPT DE BANCO DE DADOS (SUPABASE / POSTGRESQL)
-- Execute este arquivo inteiro no SQL Editor do Supabase (Project > SQL Editor)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. EXTENSÕES
-- ---------------------------------------------------------------------
create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------
-- 1. TIPOS ENUM
-- ---------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_type where typname = 'user_role') then
    create type user_role as enum ('admin', 'atendente', 'cliente');
  end if;

  if not exists (select 1 from pg_type where typname = 'tipo_entrega_enum') then
    create type tipo_entrega_enum as enum ('ENTREGA', 'RETIRADA');
  end if;

  if not exists (select 1 from pg_type where typname = 'status_pedido_enum') then
    create type status_pedido_enum as enum (
      'PENDENTE',
      'EM_PREPARACAO',
      'SAIU_PARA_ENTREGA',
      'PRONTO_PARA_RETIRADA',
      'CONCLUIDO',
      'CANCELADO'
    );
  end if;
end
$$;

do $$
begin
  -- Compatibilidade: permite usar a role "funcionario" além de "atendente".
  -- Assim, admin continua acima de ambas e herda todas as permissões de staff.
  alter type user_role add value if not exists 'funcionario';
exception
  when duplicate_object then null;
end
$$;

-- ---------------------------------------------------------------------
-- 2. TABELA: profiles
-- ---------------------------------------------------------------------
-- OBS.: para clientes de balcão sem conta web (is_registrado = false), o
-- atendente cria um registro avulso com um novo uuid, sem vínculo com
-- auth.users. Por isso o "id" NÃO possui uma constraint de foreign key
-- rígida para auth.users (o que impediria a criação desses avulsos) —
-- para contas de funcionários/clientes com login, o id é sempre
-- preenchido com o mesmo uuid de auth.users.id (ver trigger abaixo).
create table if not exists public.profiles (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  telefone text unique,
  cep text,
  numero_endereco text,
  complemento_endereco text,
  referencia text,
  endereco_padrao text,
  bairro text,
  role user_role not null default 'cliente',
  is_registrado boolean not null default false,
  criado_em timestamptz not null default now()
);

alter table public.profiles add column if not exists cep text;
alter table public.profiles add column if not exists numero_endereco text;
alter table public.profiles add column if not exists complemento_endereco text;
alter table public.profiles add column if not exists referencia text;

create index if not exists idx_profiles_telefone on public.profiles (telefone);
create index if not exists idx_profiles_role on public.profiles (role);

do $$
begin
  -- Bootstrap: garante ao menos 1 admin (útil no primeiro deploy).
  -- Se já existir admin, não altera nada.
  if not exists (select 1 from public.profiles where role::text = 'admin') then
    update public.profiles
    set role = 'admin'
    where id = (
      select id
      from public.profiles
      where is_registrado = true
      order by criado_em asc
      limit 1
    );
  end if;
end
$$;

-- ---------------------------------------------------------------------
-- 3. TABELA: produtos
-- ---------------------------------------------------------------------
-- OBS. (migração): a categoria deixou de ser um ENUM fixo, pois o cardápio
-- real usa várias categorias (Lanches, Lanches de Hambúrguer, Lanches de
-- Frango, Lanches de Lombo, Lanches de Contra Filé, Bauru, Hot Dog,
-- Porções, Bebidas). Cada produto também pode ter até 2 preços (tamanho
-- Grande e Junior — este último opcional, nem todo item tem versão Junior)
-- e uma descrição livre de ingredientes que aparece no cardápio.
-- Se a tabela já existir de uma versão anterior (com "preco_base" e
-- categoria ENUM), ela é recriada do zero abaixo — os dados de exemplo
-- antigos são descartados e substituídos pelos itens reais do cardápio.
drop table if exists public.itens_pedido cascade;
drop table if exists public.produtos cascade;
drop type if exists categoria_produto;

create table public.produtos (
  id serial primary key,
  categoria text not null,
  nome text not null,
  ingredientes text,
  preco_grande numeric(10, 2) not null check (preco_grande >= 0),
  preco_junior numeric(10, 2) check (preco_junior is null or preco_junior >= 0),
  ativo boolean not null default true
);

create index if not exists idx_produtos_categoria on public.produtos (categoria);
create index if not exists idx_produtos_ativo on public.produtos (ativo);

-- ---------------------------------------------------------------------
-- 4. TABELA: adicionais
-- ---------------------------------------------------------------------
create table if not exists public.adicionais (
  id serial primary key,
  nome text not null,
  preco numeric(10, 2) not null check (preco >= 0),
  ativo boolean not null default true
);

create index if not exists idx_adicionais_ativo on public.adicionais (ativo);

-- ---------------------------------------------------------------------
-- 5. TABELA: taxas_entrega
-- ---------------------------------------------------------------------
create table if not exists public.taxas_entrega (
  bairro text primary key,
  valor_taxa numeric(10, 2) not null check (valor_taxa >= 0),
  atualizado_em timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 6. TABELA: pedidos
-- ---------------------------------------------------------------------
create table if not exists public.pedidos (
  id serial primary key,
  cliente_id uuid references public.profiles (id) on delete set null,
  tipo_origem text not null default 'MANUAL',
  tipo_entrega tipo_entrega_enum not null,
  status status_pedido_enum not null default 'PENDENTE',
  taxa_entrega numeric(10, 2) not null default 0,
  valor_total numeric(10, 2) not null check (valor_total >= 0),
  forma_pagamento text,
  observacao_pedido text,
  criado_em timestamptz not null default now()
);

alter table public.pedidos add column if not exists observacao_pedido text;

create index if not exists idx_pedidos_status on public.pedidos (status);
create index if not exists idx_pedidos_cliente_id on public.pedidos (cliente_id);
create index if not exists idx_pedidos_criado_em on public.pedidos (criado_em desc);

-- ---------------------------------------------------------------------
-- 7. TABELA: itens_pedido
-- ---------------------------------------------------------------------
create table public.itens_pedido (
  id serial primary key,
  pedido_id integer not null references public.pedidos (id) on delete cascade,
  produto_id integer references public.produtos (id) on delete set null,
  tamanho text, -- 'Grande' | 'Junior' | null (produtos sem variação de tamanho)
  quantidade integer not null check (quantidade > 0),
  preco_unitario numeric(10, 2) not null check (preco_unitario >= 0),
  adicionais_selecionados jsonb not null default '[]'::jsonb,
  observacoes text
);

create index if not exists idx_itens_pedido_pedido_id on public.itens_pedido (pedido_id);
create index if not exists idx_itens_pedido_produto_id on public.itens_pedido (produto_id);

-- ---------------------------------------------------------------------
-- 8. FUNÇÃO/TRIGGER: cria profile automaticamente ao registrar no auth.users
-- ---------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, nome, role, is_registrado)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'nome', new.email),
    'cliente',
    true
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- ---------------------------------------------------------------------
-- 9. FUNÇÃO AUXILIAR: verifica se o usuário logado é admin ou staff
-- (evita recursão infinita de RLS ao consultar a própria tabela profiles)
-- ---------------------------------------------------------------------
create or replace function public.is_staff()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role::text in ('admin', 'atendente', 'funcionario')
  );
$$;

create or replace function public.is_admin()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$$;

-- ---------------------------------------------------------------------
-- 9.1 FUNÇÃO PÚBLICA (RPC): cria pedido do cardápio público com segurança
-- ---------------------------------------------------------------------
create or replace function public.create_public_order(
  p_nome text,
  p_telefone text,
  p_tipo_entrega tipo_entrega_enum,
  p_forma_pagamento text default null,
  p_observacao_pedido text default null,
  p_cep text default null,
  p_endereco text default null,
  p_numero_endereco text default null,
  p_complemento_endereco text default null,
  p_referencia text default null,
  p_bairro text default null,
  p_itens jsonb default '[]'::jsonb
)
returns table (pedido_id integer, valor_total numeric, taxa_entrega numeric)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cliente_id uuid;
  v_telefone text;
  v_taxa numeric(10, 2) := 0;
  v_subtotal numeric(10, 2) := 0;
  v_valor_total numeric(10, 2) := 0;
  v_pedido_id integer;
  v_item jsonb;
  v_qtd integer;
  v_preco_unit numeric(10, 2);
  v_adicionais jsonb;
  v_observacoes text;
  v_produto_id integer;
  v_tamanho text;
  v_add_total numeric(10, 2);
begin
  v_telefone := regexp_replace(coalesce(p_telefone, ''), '\\D', '', 'g');

  if coalesce(trim(p_nome), '') = '' then
    raise exception 'Nome é obrigatório';
  end if;

  if length(v_telefone) < 8 then
    raise exception 'Telefone inválido';
  end if;

  if p_tipo_entrega = 'ENTREGA' and (coalesce(trim(p_endereco), '') = '' or coalesce(trim(p_bairro), '') = '') then
    raise exception 'Endereço e bairro são obrigatórios para entrega';
  end if;

  if jsonb_typeof(p_itens) <> 'array' or jsonb_array_length(p_itens) = 0 then
    raise exception 'Carrinho vazio';
  end if;

  select id into v_cliente_id
  from public.profiles
  where telefone = v_telefone
  limit 1;

  if v_cliente_id is null then
    insert into public.profiles (
      nome,
      telefone,
      cep,
      endereco_padrao,
      numero_endereco,
      complemento_endereco,
      referencia,
      bairro,
      role,
      is_registrado
    )
    values (
      trim(p_nome),
      v_telefone,
      nullif(trim(coalesce(p_cep, '')), ''),
      nullif(trim(coalesce(p_endereco, '')), ''),
      nullif(trim(coalesce(p_numero_endereco, '')), ''),
      nullif(trim(coalesce(p_complemento_endereco, '')), ''),
      nullif(trim(coalesce(p_referencia, '')), ''),
      nullif(trim(coalesce(p_bairro, '')), ''),
      'cliente',
      false
    )
    returning id into v_cliente_id;
  else
    update public.profiles
    set
      nome = trim(p_nome),
      telefone = v_telefone,
      cep = nullif(trim(coalesce(p_cep, '')), ''),
      endereco_padrao = nullif(trim(coalesce(p_endereco, '')), ''),
      numero_endereco = nullif(trim(coalesce(p_numero_endereco, '')), ''),
      complemento_endereco = nullif(trim(coalesce(p_complemento_endereco, '')), ''),
      referencia = nullif(trim(coalesce(p_referencia, '')), ''),
      bairro = nullif(trim(coalesce(p_bairro, '')), '')
    where id = v_cliente_id;
  end if;

  if p_tipo_entrega = 'ENTREGA' then
    select t.valor_taxa into v_taxa
    from public.taxas_entrega t
    where lower(trim(t.bairro)) = lower(trim(coalesce(p_bairro, '')))
    limit 1;
    v_taxa := coalesce(v_taxa, 0);
  end if;

  for v_item in select value from jsonb_array_elements(p_itens)
  loop
    v_qtd := coalesce((v_item ->> 'quantidade')::integer, 0);
    v_preco_unit := coalesce((v_item ->> 'preco_unitario')::numeric, 0);
    v_adicionais := coalesce(v_item -> 'adicionais_selecionados', '[]'::jsonb);
    v_observacoes := nullif(trim(coalesce(v_item ->> 'observacoes', '')), '');
    v_produto_id := nullif(v_item ->> 'produto_id', '')::integer;
    v_tamanho := nullif(trim(coalesce(v_item ->> 'tamanho', '')), '');

    if v_qtd <= 0 then
      raise exception 'Quantidade inválida no item';
    end if;
    if v_preco_unit < 0 then
      raise exception 'Preço inválido no item';
    end if;

    select coalesce(sum((coalesce(a ->> 'preco', '0'))::numeric), 0)
    into v_add_total
    from jsonb_array_elements(v_adicionais) a;

    v_subtotal := v_subtotal + ((v_preco_unit + coalesce(v_add_total, 0)) * v_qtd);
  end loop;

  v_valor_total := v_subtotal + v_taxa;

  insert into public.pedidos (
    cliente_id,
    tipo_origem,
    tipo_entrega,
    status,
    taxa_entrega,
    valor_total,
    forma_pagamento,
    observacao_pedido
  )
  values (
    v_cliente_id,
    'PUBLICO_WHATSAPP',
    p_tipo_entrega,
    'PENDENTE',
    v_taxa,
    v_valor_total,
    nullif(trim(coalesce(p_forma_pagamento, '')), ''),
    nullif(trim(coalesce(p_observacao_pedido, '')), '')
  )
  returning id into v_pedido_id;

  for v_item in select value from jsonb_array_elements(p_itens)
  loop
    insert into public.itens_pedido (
      pedido_id,
      produto_id,
      tamanho,
      quantidade,
      preco_unitario,
      adicionais_selecionados,
      observacoes
    )
    values (
      v_pedido_id,
      nullif(v_item ->> 'produto_id', '')::integer,
      nullif(trim(coalesce(v_item ->> 'tamanho', '')), ''),
      coalesce((v_item ->> 'quantidade')::integer, 0),
      coalesce((v_item ->> 'preco_unitario')::numeric, 0),
      coalesce(v_item -> 'adicionais_selecionados', '[]'::jsonb),
      nullif(trim(coalesce(v_item ->> 'observacoes', '')), '')
    );
  end loop;

  return query
    select v_pedido_id, v_valor_total, v_taxa;
end;
$$;

create or replace function public.promover_cliente_para_funcionario(
  p_profile_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer;
begin
  if not public.is_admin() then
    raise exception 'Apenas admin pode promover usuários';
  end if;

  update public.profiles
  set role = 'funcionario'
  where id = p_profile_id
    and role = 'cliente';

  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'Perfil não encontrado ou já não é cliente';
  end if;
end;
$$;

create or replace function public.mesclar_perfis_cliente(
  p_source_profile_id uuid,
  p_target_profile_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_source public.profiles%rowtype;
  v_target public.profiles%rowtype;
  v_transferir_telefone boolean := false;
begin
  if not public.is_admin() then
    raise exception 'Apenas admin pode mesclar perfis';
  end if;

  if p_source_profile_id is null or p_target_profile_id is null then
    raise exception 'Origem e destino são obrigatórios';
  end if;

  if p_source_profile_id = p_target_profile_id then
    raise exception 'Origem e destino devem ser diferentes';
  end if;

  select * into v_source from public.profiles where id = p_source_profile_id;
  select * into v_target from public.profiles where id = p_target_profile_id;

  if v_source.id is null then
    raise exception 'Perfil de origem não encontrado';
  end if;
  if v_target.id is null then
    raise exception 'Perfil de destino não encontrado';
  end if;

  if v_source.is_registrado then
    raise exception 'Somente perfis avulsos podem ser usados como origem na mesclagem';
  end if;

  v_transferir_telefone := coalesce(nullif(trim(v_target.telefone), ''), '') = ''
    and coalesce(nullif(trim(v_source.telefone), ''), '') <> '';

  if v_transferir_telefone then
    update public.profiles
    set telefone = null
    where id = p_source_profile_id;
  end if;

  update public.profiles
  set
    nome = coalesce(nullif(trim(v_target.nome), ''), nullif(trim(v_source.nome), ''), v_target.nome),
    telefone = case
      when v_transferir_telefone then nullif(trim(v_source.telefone), '')
      else v_target.telefone
    end,
    cep = coalesce(nullif(trim(v_target.cep), ''), nullif(trim(v_source.cep), ''), v_target.cep),
    numero_endereco = coalesce(nullif(trim(v_target.numero_endereco), ''), nullif(trim(v_source.numero_endereco), ''), v_target.numero_endereco),
    complemento_endereco = coalesce(nullif(trim(v_target.complemento_endereco), ''), nullif(trim(v_source.complemento_endereco), ''), v_target.complemento_endereco),
    referencia = coalesce(nullif(trim(v_target.referencia), ''), nullif(trim(v_source.referencia), ''), v_target.referencia),
    endereco_padrao = coalesce(nullif(trim(v_target.endereco_padrao), ''), nullif(trim(v_source.endereco_padrao), ''), v_target.endereco_padrao),
    bairro = coalesce(nullif(trim(v_target.bairro), ''), nullif(trim(v_source.bairro), ''), v_target.bairro)
  where id = p_target_profile_id;

  update public.pedidos
  set cliente_id = p_target_profile_id
  where cliente_id = p_source_profile_id;

  delete from public.profiles where id = p_source_profile_id;
end;
$$;

create or replace function public.reivindicar_telefone_avulso(
  p_telefone text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_avulso_id uuid;
begin
  if v_user_id is null then
    raise exception 'Não autenticado';
  end if;

  -- Busca o perfil avulso com esse telefone
  select id into v_avulso_id
  from public.profiles
  where telefone = p_telefone
    and is_registrado = false
  limit 1;

  if v_avulso_id is not null then
    -- Transfere pedidos do avulso para o usuário logado
    update public.pedidos
    set cliente_id = v_user_id
    where cliente_id = v_avulso_id;

    -- Deleta o perfil avulso
    delete from public.profiles
    where id = v_avulso_id;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 10. ROW LEVEL SECURITY (RLS)
-- ---------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.produtos enable row level security;
alter table public.adicionais enable row level security;
alter table public.taxas_entrega enable row level security;
alter table public.pedidos enable row level security;
alter table public.itens_pedido enable row level security;

grant usage on schema public to anon, authenticated;
grant select on public.produtos to anon, authenticated;
grant select on public.adicionais to anon, authenticated;
grant insert, update, delete on public.produtos to authenticated;
grant insert, update, delete on public.adicionais to authenticated;
grant select, insert, update, delete on public.taxas_entrega to authenticated;
grant select, insert, update on public.pedidos to authenticated;
grant select, insert on public.itens_pedido to authenticated;
grant select, insert, update on public.profiles to authenticated;
grant execute on function public.create_public_order(text, text, tipo_entrega_enum, text, text, text, text, text, text, text, text, jsonb) to anon, authenticated;
grant execute on function public.promover_cliente_para_funcionario(uuid) to authenticated;
grant execute on function public.mesclar_perfis_cliente(uuid, uuid) to authenticated;
grant execute on function public.reivindicar_telefone_avulso(text) to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- profiles: usuário vê/edita o próprio perfil; staff vê e edita todos
drop policy if exists "profiles_select_own_or_staff" on public.profiles;
create policy "profiles_select_own_or_staff"
  on public.profiles for select
  using (auth.uid() = id or public.is_staff());

drop policy if exists "profiles_insert_own_or_staff" on public.profiles;
create policy "profiles_insert_own_or_staff"
  on public.profiles for insert
  with check (auth.uid() = id or public.is_staff());

drop policy if exists "profiles_update_own_or_staff" on public.profiles;
create policy "profiles_update_own_or_staff"
  on public.profiles for update
  using (auth.uid() = id or public.is_staff());

-- produtos: leitura pública (cardápio), escrita somente admin
drop policy if exists "produtos_select_public" on public.produtos;
create policy "produtos_select_public"
  on public.produtos for select
  using (true);

drop policy if exists "produtos_write_admin" on public.produtos;
create policy "produtos_write_admin"
  on public.produtos for all
  using (public.is_admin())
  with check (public.is_admin());

-- adicionais: leitura pública, escrita somente admin
drop policy if exists "adicionais_select_public" on public.adicionais;
create policy "adicionais_select_public"
  on public.adicionais for select
  using (true);

drop policy if exists "adicionais_write_admin" on public.adicionais;
create policy "adicionais_write_admin"
  on public.adicionais for all
  using (public.is_admin())
  with check (public.is_admin());

-- taxas_entrega: leitura e escrita restritas a staff (atendente precisa gravar nova taxa)
drop policy if exists "taxas_entrega_select_staff" on public.taxas_entrega;
create policy "taxas_entrega_select_staff"
  on public.taxas_entrega for select
  using (public.is_staff());

drop policy if exists "taxas_entrega_write_staff" on public.taxas_entrega;
create policy "taxas_entrega_write_staff"
  on public.taxas_entrega for all
  using (public.is_staff())
  with check (public.is_staff());

-- pedidos: staff vê e gerencia tudo; cliente vê apenas os próprios pedidos
drop policy if exists "pedidos_select_staff_or_owner" on public.pedidos;
create policy "pedidos_select_staff_or_owner"
  on public.pedidos for select
  using (public.is_staff() or cliente_id = auth.uid());

drop policy if exists "pedidos_write_staff" on public.pedidos;
create policy "pedidos_write_staff"
  on public.pedidos for insert
  with check (public.is_staff());

drop policy if exists "pedidos_update_staff" on public.pedidos;
create policy "pedidos_update_staff"
  on public.pedidos for update
  using (public.is_staff());

-- itens_pedido: segue a mesma regra do pedido pai
drop policy if exists "itens_pedido_select_staff_or_owner" on public.itens_pedido;
create policy "itens_pedido_select_staff_or_owner"
  on public.itens_pedido for select
  using (
    public.is_staff()
    or exists (
      select 1 from public.pedidos p
      where p.id = itens_pedido.pedido_id and p.cliente_id = auth.uid()
    )
  );

drop policy if exists "itens_pedido_write_staff" on public.itens_pedido;
create policy "itens_pedido_write_staff"
  on public.itens_pedido for insert
  with check (public.is_staff());

-- ---------------------------------------------------------------------
-- 11. REALTIME: habilita a tabela pedidos para o painel da cozinha
-- ---------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1
    from pg_publication_rel pr
    join pg_publication p on p.oid = pr.prpubid
    join pg_class c on c.oid = pr.prrelid
    join pg_namespace n on n.oid = c.relnamespace
    where p.pubname = 'supabase_realtime'
      and n.nspname = 'public'
      and c.relname = 'pedidos'
  ) then
    alter publication supabase_realtime add table public.pedidos;
  end if;
end
$$;

-- ---------------------------------------------------------------------
-- 12. SEEDS: CARDÁPIO REAL E ACRÉSCIMOS
-- ---------------------------------------------------------------------
insert into public.produtos (categoria, nome, ingredientes, preco_grande, preco_junior, ativo) values
  ('Lanches', 'Misto Quente', 'Tomate, presunto e queijo', 30, 20, true),
  ('Lanches de Hambúrguer', 'Burguer', 'Hambúrguer, queijo e tomate', 30, 20, true),
  ('Lanches de Hambúrguer', 'Salada', 'Hambúrguer, queijo, tomate e alface', 32, 22, true),
  ('Lanches de Hambúrguer', 'Hamburgão', 'Hambúrguer, presunto, ovo, queijo e tomate', 35, 24, true),
  ('Lanches de Hambúrguer', 'Acebolado', 'Hambúrguer, queijo, tomate e cebola', 33, 23, true),
  ('Lanches', 'Vegetariano', 'Queijo, ovo, milho, azeitona, alface, tomate e cebola', 30, 20, true),
  ('Lanches de Hambúrguer', 'Milho', 'Hambúrguer, queijo, tomate e milho', 33, 23, true),
  ('Lanches de Hambúrguer', 'Azeitonado', 'Hambúrguer, queijo, tomate e azeitona', 34, 24, true),
  ('Lanches de Hambúrguer', 'Bacon', 'Hambúrguer, queijo, bacon e tomate', 37, 25, true),
  ('Lanches de Hambúrguer', 'Calabresa', 'Hambúrguer, queijo, calabresa e tomate', 35, 24, true),
  ('Lanches de Hambúrguer', 'Americano', 'Hambúrguer, alface, presunto, ovo, queijo e tomate', 35, 24, true),
  ('Lanches de Hambúrguer', 'Catupiry', 'Hambúrguer, queijo, catupiry e tomate', 38, 26, true),
  ('Lanches de Hambúrguer', 'Palmito', 'Hambúrguer, queijo, palmito e tomate', 36, 24, true),
  ('Lanches de Hambúrguer', 'Cheddar', 'Hambúrguer, cheddar, queijo e tomate', 35, 24, true),
  ('Lanches de Hambúrguer', 'Tudo', 'Hambúrguer, queijo, presunto, bacon, ovo, milho, azeitona, alface, tomate e cebola', 41, 28, true),
  ('Lanches de Hambúrguer', 'A Moda', 'Hambúrguer, queijo, catupiry, presunto, bacon, ovo, azeitona, milho, cebola, alface e tomate', 44, 30, true),
  ('Lanches de Hambúrguer', '3 Queijos', 'Hambúrguer, queijo, catupiry, cheddar e mussarela', 38, 26, true),
  ('Lanches de Hambúrguer', 'Brócolis', 'Hambúrguer, brócolis, queijo, bacon e catupiry', 38, 26, true),
  ('Lanches de Frango', 'Frango', 'Frango, queijo e tomate', 32, 22, true),
  ('Lanches de Frango', 'Frango Salada', 'Frango, queijo, tomate e alface', 34, 24, true),
  ('Lanches de Frango', 'Frango Acebolado', 'Frango, queijo, tomate e cebola', 35, 25, true),
  ('Lanches de Frango', 'Frango Azeitonado', 'Frango, queijo, tomate e azeitona', 35, 25, true),
  ('Lanches de Frango', 'Frango Milho', 'Frango, queijo, tomate e milho', 35, 25, true),
  ('Lanches de Frango', 'Frango Bacon', 'Frango, queijo, bacon e tomate', 37, 25, true),
  ('Lanches de Frango', 'Frango Americano', 'Frango, alface, presunto, ovo, queijo e tomate', 37, 25, true),
  ('Lanches de Frango', 'Frango Catupiry', 'Frango, queijo, catupiry e tomate', 39, 26, true),
  ('Lanches de Frango', 'Frango à Moda', 'Frango, queijo, presunto, bacon, ovo, milho, azeitona, alface e tomate', 44, 30, true),
  ('Lanches de Frango', 'Frango Tudo', 'Frango, queijo, presunto, bacon, ovo, milho, azeitona, alface e tomate', 42, 30, true),
  ('Lanches de Frango', 'Frango Especial', 'Frango, catupiry, milho, palmito, queijo e tomate', 40, 29, true),
  ('Lanches de Lombo', 'Lombo', 'Lombo, queijo e tomate', 35, 25, true),
  ('Lanches de Lombo', 'Lombo Salada', 'Lombo, queijo, tomate e alface', 37, 25, true),
  ('Lanches de Lombo', 'Lombo Azeitonado', 'Lombo, queijo, tomate e azeitona', 37, 25, true),
  ('Lanches de Lombo', 'Lombo Hambúrguer', 'Lombo, presunto, ovo, queijo e tomate', 37, 25, true),
  ('Lanches de Lombo', 'Lombo Acebolado', 'Lombo, queijo, tomate e cebola', 37, 25, true),
  ('Lanches de Lombo', 'Lombo Milho', 'Lombo, queijo, tomate e milho', 37, 25, true),
  ('Lanches de Lombo', 'Lombo Bacon', 'Lombo, queijo, bacon e tomate', 38, 26, true),
  ('Lanches de Lombo', 'Lombo Americano', 'Lombo, alface, presunto, ovo, queijo e tomate', 38, 26, true),
  ('Lanches de Lombo', 'Lombo Catupiry', 'Lombo, queijo, catupiry e tomate', 40, 27, true),
  ('Lanches de Lombo', 'Lombo Tudo', 'Lombo, queijo, presunto, bacon, ovo, azeitona, alface, tomate e milho', 42, 30, true),
  ('Lanches de Lombo', 'Lombo à Moda', 'Lombo, queijo, presunto, bacon, ovo, azeitona, milho, alface, tomate e catupiry', 44, 31, true),
  ('Lanches de Contra Filé', 'Contra Filé', 'Contra filé, queijo, tomate e cebola', 40, 28, true),
  ('Lanches de Contra Filé', 'Contra Filé Tudo', 'Contra filé, queijo, presunto, bacon, ovo, milho, azeitona, alface, tomate e cebola', 45, 32, true),
  ('Lanches de Contra Filé', 'Contra Filé Catupiry', 'Contra filé, queijo, catupiry e tomate', 42, 30, true),
  ('Bauru', 'Linguiça', 'Pão francês, linguiça, queijo, cebola e tomate', 35, null, true),
  ('Bauru', 'Linguiça Apimentada', 'Pão francês, linguiça apimentada, queijo, cebola e tomate', 35, null, true),
  ('Bauru', 'Lombo', 'Pão francês, lombo, queijo, cebola e tomate', 37, null, true),
  ('Bauru', 'Frango', 'Pão francês, frango, queijo, cebola e tomate', 35, null, true),
  ('Bauru', 'Contra Filé', 'Pão francês, contra filé, queijo, cebola e tomate', 40, null, true),
  ('Hot Dog', 'Dog Simples', null, 16, null, true),
  ('Hot Dog', 'Simples c/ Ovo', null, 17, null, true),
  ('Hot Dog', 'Duplo', null, 18, null, true),
  ('Hot Dog', 'Duplo c/ Ovo', null, 20, null, true),
  ('Hot Dog', 'Dog Milho', null, 20, null, true),
  ('Hot Dog', 'Dog Salada', null, 20, null, true),
  ('Hot Dog', 'Dog Bacon', null, 25, null, true),
  ('Hot Dog', 'Dog Catupiry', null, 26, null, true),
  ('Hot Dog', 'Dog Especial', null, 28, null, true),
  ('Hot Dog', 'Dog Frango Catupiry', null, 28, null, true),
  ('Hot Dog', 'Dog Presunto Mussarela', null, 25, null, true),
  ('Hot Dog', 'Dog Calabresa', null, 25, null, true),
  ('Porções', 'Contra-filé', null, 60, 45, true),
  ('Porções', 'Lombo', null, 50, 40, true),
  ('Porções', 'Linguiça', null, 45, 40, true),
  ('Porções', 'Frango', null, 50, 40, true),
  ('Porções', 'Batata-Frita', null, 27, 22, true),
  ('Bebidas', 'Coca Cola 2l', null, 15, null, true),
  ('Bebidas', 'Sabores 2l', null, 14, null, true),
  ('Bebidas', 'Coca Cola 600ml', null, 9, null, true),
  ('Bebidas', 'Coca Cola Lata', null, 6, null, true),
  ('Bebidas', 'Sabores Lata', null, 6, null, true),
  ('Bebidas', 'Cervejas Lata', null, 6, null, true);

truncate table public.adicionais restart identity;
insert into public.adicionais (nome, preco, ativo) values
  ('Milho', 4, true),
  ('Cebola', 4, true),
  ('Azeitona', 6, true),
  ('Ovo', 2, true),
  ('Mussarela (fatia)', 3, true),
  ('Palmito', 7, true),
  ('Catupiry', 10, true),
  ('Cheddar', 8, true),
  ('Carne de Hambúrguer', 8, true),
  ('Bacon', 8, true);
