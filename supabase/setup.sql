-- =============================================================================
-- CLaP-R — Portal de envio de fotos: configuracao do Supabase
--
-- Como usar: no painel do Supabase, abra "SQL Editor", cole este arquivo
-- inteiro e clique em "Run". Pode ser rodado de novo sem quebrar nada.
--
-- Modelo de seguranca:
--   * O publico (papel "anon", usado pela pagina) so consegue INSERIR:
--     subir uma foto em envios/pendentes/<uuid>.jpg e registrar a linha
--     correspondente na tabela. Nao consegue ler, listar, sobrescrever
--     nem apagar nada, nem o que ele mesmo enviou.
--   * O script scripts/importar_envios.py, com a chave SECRETA
--     (service_role / sb_secret_...), le e baixa os envios.
--   * A pagina portal/admin.html le, tria e apaga envios, mas so com o login
--     de uma conta que esteja na tabela public.admins (secao 3).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Bucket privado das fotos (5 MB por arquivo, apenas JPEG)
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('envios', 'envios', false, 5242880, array['image/jpeg'])
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Freio contra spam: o plano gratuito tem 1 GB. Ao passar de um dos limites, o
-- envio de novas fotos e recusado ate a hora virar ou a equipe liberar espaco
-- (importar_envios.py --limpar). Vale para todos juntos, e nao por pessoa: o banco
-- nao identifica quem envia. Para mudar, ajuste os numeros e rode o arquivo de novo.
create or replace function public.envio_liberado()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select count(*) filter (where created_at > now() - interval '1 hour') < 300  -- fotos por hora
     and coalesce(sum((metadata->>'size')::bigint), 0) < 800 * 1024 * 1024     -- 800 MB guardados
  from storage.objects
  where bucket_id = 'envios';
$$;
revoke all on function public.envio_liberado() from public;
grant execute on function public.envio_liberado() to anon;

drop policy if exists "publico envia fotos" on storage.objects;
create policy "publico envia fotos"
  on storage.objects for insert to anon
  with check (
    bucket_id = 'envios'
    and name ~ '^pendentes/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$'
    and (select public.envio_liberado())
  );
-- Sem politicas de SELECT/UPDATE/DELETE para anon: upsert e leitura ficam bloqueados.

-- ---------------------------------------------------------------------------
-- 2. Tabela de metadados (uma linha por foto)
-- ---------------------------------------------------------------------------
create table if not exists public.envios (
  id             uuid primary key,
  lote           uuid        not null,               -- agrupa as fotos de um mesmo envio
  criado_em      timestamptz not null default now(),
  arquivo        text        not null unique,        -- caminho no bucket
  sinais         text[]      not null default '{}',  -- o que a pessoa acha que aparece
  zona           text,
  bairro         text,
  largura        integer,
  altura         integer,
  versao_termo   text        not null,               -- versao do termo de consentimento aceito
  consentimento  boolean     not null,
  importado_em   timestamptz,                        -- preenchido pelo script de importacao

  constraint consentimento_obrigatorio check (consentimento),
  constraint arquivo_do_id   check (arquivo = 'pendentes/' || id::text || '.jpg'),
  constraint sinais_validos  check (sinais <@ array['cavidade','levantamento_pavimento',
                                                    'poda','raiz_exposta','nao_sei']::text[]),
  constraint zona_valida     check (zona is null or zona in ('centro','norte','sul','leste',
                                                             'oeste','outro_municipio')),
  constraint bairro_curto    check (bairro is null or char_length(bairro) <= 60),
  constraint termo_curto     check (char_length(versao_termo) <= 20),
  constraint dimensoes_ok    check ((largura is null or largura between 1 and 10000)
                                and (altura  is null or altura  between 1 and 10000))
);

create index if not exists envios_pendentes on public.envios (criado_em) where importado_em is null;

-- A linha so pode ser criada se a foto ja tiver sido enviada ao bucket.
-- SECURITY DEFINER porque o publico nao tem permissao de ler storage.objects.
create or replace function public.foto_enviada(caminho text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from storage.objects
    where bucket_id = 'envios' and name = caminho
  );
$$;
revoke all on function public.foto_enviada(text) from public;
grant execute on function public.foto_enviada(text) to anon;

-- Permissoes por coluna: o publico nao escolhe criado_em nem importado_em.
alter table public.envios enable row level security;
revoke all on public.envios from anon, authenticated;
-- o script de importacao (chave secreta) le, marca como importado e remove a pedido
grant select, update, delete on public.envios to service_role;
grant insert (id, lote, arquivo, sinais, zona, bairro, largura, altura,
              versao_termo, consentimento)
  on public.envios to anon;

drop policy if exists "publico registra envio" on public.envios;
create policy "publico registra envio"
  on public.envios for insert to anon
  with check (public.foto_enviada(arquivo));

-- ---------------------------------------------------------------------------
-- 3. Administracao (pagina portal/admin.html)
--
-- Ter login no projeto NAO da acesso: a conta precisa estar em public.admins.
-- Para liberar alguem: Authentication -> Users -> Add user, e depois rode
--   insert into public.admins (user_id)
--   select id from auth.users where email = 'pessoa@exemplo.com';
-- Para retirar:
--   delete from public.admins
--   where user_id = (select id from auth.users where email = 'pessoa@exemplo.com');
-- ---------------------------------------------------------------------------
alter table public.envios
  add column if not exists triagem     text not null default 'pendente',
  add column if not exists obs_triagem text;
alter table public.envios drop constraint if exists triagem_valida;
alter table public.envios add  constraint triagem_valida
  check (triagem in ('pendente', 'aprovada', 'descartada'));
alter table public.envios drop constraint if exists obs_curta;
alter table public.envios add  constraint obs_curta
  check (obs_triagem is null or char_length(obs_triagem) <= 300);

create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);
-- Ninguem le nem altera esta lista pela API; so pelo SQL Editor.
alter table public.admins enable row level security;
revoke all on public.admins from anon, authenticated;

create or replace function public.eh_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;
revoke all on function public.eh_admin() from public, anon, authenticated;
grant execute on function public.eh_admin() to authenticated;

-- Espaco ocupado pelas fotos, em bytes (nulo para quem nao e administrador).
create or replace function public.espaco_usado()
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.eh_admin() then (
    select coalesce(sum((metadata->>'size')::bigint), 0)::bigint
    from storage.objects where bucket_id = 'envios'
  ) end;
$$;
revoke all on function public.espaco_usado() from public, anon, authenticated;
grant execute on function public.espaco_usado() to authenticated;

-- O administrador so altera os campos da triagem; o resto do envio fica como chegou.
grant select, delete on public.envios to authenticated;
grant update (triagem, obs_triagem, sinais) on public.envios to authenticated;

drop policy if exists "admin ve envios" on public.envios;
create policy "admin ve envios" on public.envios
  for select to authenticated using ((select public.eh_admin()));
drop policy if exists "admin tria envios" on public.envios;
create policy "admin tria envios" on public.envios
  for update to authenticated using ((select public.eh_admin())) with check ((select public.eh_admin()));
drop policy if exists "admin apaga envios" on public.envios;
create policy "admin apaga envios" on public.envios
  for delete to authenticated using ((select public.eh_admin()));

drop policy if exists "admin ve fotos" on storage.objects;
create policy "admin ve fotos" on storage.objects
  for select to authenticated using (bucket_id = 'envios' and (select public.eh_admin()));
drop policy if exists "admin apaga fotos" on storage.objects;
create policy "admin apaga fotos" on storage.objects
  for delete to authenticated using (bucket_id = 'envios' and (select public.eh_admin()));

-- ---------------------------------------------------------------------------
-- Conferencia: o resultado deve mostrar true em todas as colunas
-- ---------------------------------------------------------------------------
notify pgrst, 'reload schema';
select
  (select with_check like '%envio_liberado%' from pg_policies
   where schemaname = 'storage' and policyname = 'publico envia fotos')   as limite_ativo,
  (select count(*) = 5 from pg_policies
   where policyname in ('admin ve envios', 'admin tria envios', 'admin apaga envios',
                        'admin ve fotos', 'admin apaga fotos'))           as admin_ativo,
  not has_table_privilege('anon', 'public.envios', 'select')              as publico_nao_le;
