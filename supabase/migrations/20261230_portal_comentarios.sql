-- Comentário estratégico + plano de ação por indicador do portal do cliente.
-- Um registro ativo por cliente + indicador + período. Mês é guardado como 'AAAA-MM' (o "Este mês" de hoje
-- vira o mês fechado depois); períodos móveis ('ultimos_7', 'ultimos_30'...) guardam a janela em ref_inicio/ref_fim.
create table if not exists public.portal_comentarios (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid not null references public.clientes(id),
  indicador text not null check (indicador ~ '^[a-z0-9_]{2,60}$'),
  rotulo text not null check (char_length(rotulo) between 1 and 120),
  periodo text not null check (periodo ~ '^(\d{4}-(0[1-9]|1[0-2])|ultimos_\d{1,3})$'),
  ref_inicio date not null,
  ref_fim date not null,
  valor text check (char_length(valor) <= 60),
  comentario text check (char_length(comentario) <= 1500),
  plano_acao text check (char_length(plano_acao) <= 1500),
  criado_em timestamptz not null default now(),
  criado_por text,
  atualizado_em timestamptz not null default now(),
  atualizado_por text,
  excluido_em timestamptz,
  constraint portal_comentarios_janela check (ref_fim >= ref_inicio),
  constraint portal_comentarios_texto check (coalesce(btrim(comentario), '') <> '' or coalesce(btrim(plano_acao), '') <> '')
);
create unique index if not exists portal_comentarios_unico
  on public.portal_comentarios (cliente_id, indicador, periodo, ref_fim) where excluido_em is null;

-- Cada edição ou exclusão guarda a versão anterior.
create table if not exists public.portal_comentarios_versoes (
  id bigint generated always as identity primary key,
  comentario_id uuid not null references public.portal_comentarios(id),
  dados jsonb not null,
  guardado_em timestamptz not null default now()
);
create index if not exists portal_comentarios_versoes_idx on public.portal_comentarios_versoes (comentario_id, id desc);

create or replace function public.gst_portal_comentarios_versao() returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  if new.cliente_id is distinct from old.cliente_id then raise exception 'O comentário não pode mudar de cliente'; end if;
  insert into portal_comentarios_versoes (comentario_id, dados) values (old.id, to_jsonb(old));
  return new;
end $$;
drop trigger if exists portal_comentarios_versao on public.portal_comentarios;
create trigger portal_comentarios_versao before update on public.portal_comentarios
  for each row execute function public.gst_portal_comentarios_versao();

-- Leitura do portal: o cliente sai do código do link, nunca de um parâmetro.
create or replace function public.gst_portal_comentarios(p_codigo text) returns jsonb
language sql stable security definer set search_path to 'public' as $$
  select coalesce(jsonb_agg(jsonb_build_object('indicador', c.indicador, 'periodo', c.periodo, 'inicio', c.ref_inicio, 'fim', c.ref_fim,
           'comentario', c.comentario, 'plano', c.plano_acao, 'atualizado_em', c.atualizado_em) order by c.ref_fim desc), '[]'::jsonb)
  from portal_comentarios c
  join portal_acessos a on a.cliente_id = c.cliente_id and a.codigo = p_codigo and a.ativo
  where c.excluido_em is null
$$;

-- Só o servidor (service_role) acessa; sem policy, o RLS bloqueia qualquer outro papel.
alter table public.portal_comentarios enable row level security;
alter table public.portal_comentarios_versoes enable row level security;
revoke all on public.portal_comentarios, public.portal_comentarios_versoes from anon, authenticated;
revoke all on function public.gst_portal_comentarios(text), public.gst_portal_comentarios_versao() from public, anon, authenticated;
grant execute on function public.gst_portal_comentarios(text) to service_role;
