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
--   * Somente o script scripts/importar_envios.py, com a chave SECRETA
--     (service_role / sb_secret_...), le e baixa os envios.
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
