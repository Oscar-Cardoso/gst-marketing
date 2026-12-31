-- Raio-X em ciclos (mensal e trimestral), propostas de ação com aprovação da GST e histórico.
-- portal_raio_x continua existindo como "última resposta de cada pergunta"; o histórico mora aqui.

create table if not exists public.raiox_ciclos (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid not null references public.clientes(id),
  tipo text not null check (tipo in ('mensal', 'trimestral')),
  referencia text not null check (referencia ~ '^\d{4}-(0[1-9]|1[0-2]|T[1-4])$'),
  status text not null default 'pendente' check (status in ('pendente', 'em_preenchimento', 'concluido')),
  respostas jsonb not null default '{}'::jsonb,
  aberto_em timestamptz not null default now(),
  atualizado_em timestamptz,
  concluido_em timestamptz,
  -- processamento da IA (idempotente: só roda de novo se os dados mudarem ou se a GST pedir)
  ia_status text not null default 'nao' check (ia_status in ('nao', 'pendente', 'processando', 'ok', 'erro')),
  ia_erro text, ia_tentativas int not null default 0, ia_em timestamptz, ia_hash text,
  temas text[] not null default '{}',
  -- leitura da GST sobre o mês (não atribui o resultado ao marketing)
  avaliacao text check (avaliacao in ('evolucao', 'estabilidade', 'piora')),
  avaliacao_nota text, avaliado_por text, avaliado_em timestamptz,
  unique (cliente_id, tipo, referencia),
  check ((tipo = 'mensal') = (referencia ~ '-\d\d$')),
  check ((status = 'concluido') = (concluido_em is not null))
);
create index if not exists raiox_ciclos_fila on public.raiox_ciclos (ia_status) where ia_status in ('pendente', 'processando', 'erro');

create table if not exists public.raiox_alteracoes (
  id bigint generated always as identity primary key,
  ciclo_id uuid not null references public.raiox_ciclos(id),
  campo text not null, antes text, depois text,
  em timestamptz not null default now()
);
create index if not exists raiox_alteracoes_idx on public.raiox_alteracoes (ciclo_id, id desc);

create table if not exists public.raiox_acoes (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid not null references public.clientes(id),
  ciclo_id uuid references public.raiox_ciclos(id),
  gatilho text not null,
  visibilidade text not null default 'interna' check (visibilidade in ('cliente', 'interna')),
  titulo text not null check (char_length(titulo) between 1 and 160),
  diagnostico text, origem_info text,
  fatos jsonb not null default '[]'::jsonb,
  indicador text check (indicador ~ '^[a-z0-9_]{2,60}$'),
  acao text not null, prioridade text not null default 'normal' check (prioridade in ('baixa', 'normal', 'alta', 'urgente')),
  meta text, responsavel_id uuid references public.equipe(id), prazo date,
  periodo text not null check (periodo ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  criterio text,
  aprovacao text not null default 'proposta' check (aprovacao in ('proposta', 'aprovada', 'rejeitada')),
  execucao text not null default 'nao_iniciada' check (execucao in ('nao_iniciada', 'em_andamento', 'concluida', 'cancelada')),
  resultado text check (resultado in ('evolucao', 'estabilidade', 'piora')),
  origem text not null default 'ia' check (origem in ('ia', 'regra', 'equipe')),
  comentario_id uuid references public.portal_comentarios(id),
  tarefa_id uuid references public.tarefas(id),
  criado_em timestamptz not null default now(), criado_por text,
  decidido_em timestamptz, decidido_por text, motivo_rejeicao text,
  atualizado_em timestamptz not null default now(), concluida_em timestamptz,
  -- informação interna nunca pode estar ligada a um comentário do portal
  constraint raiox_interna_nao_publica check (visibilidade = 'cliente' or comentario_id is null),
  constraint raiox_publica_so_aprovada check (comentario_id is null or aprovacao = 'aprovada')
);
-- no máximo uma ação em aberto por cliente e assunto, mesmo com dois processamentos ao mesmo tempo
create unique index if not exists raiox_acoes_aberta on public.raiox_acoes (cliente_id, gatilho)
  where origem <> 'equipe' and aprovacao <> 'rejeitada' and execucao in ('nao_iniciada', 'em_andamento');
create unique index if not exists raiox_acoes_ciclo on public.raiox_acoes (ciclo_id, gatilho) where origem <> 'equipe';
create index if not exists raiox_acoes_cliente on public.raiox_acoes (cliente_id, criado_em desc);

-- "11.915", "R$ 52,01", "492.000,00", "52.01" -> número. Texto que não é número vira null.
create or replace function public.gst_num_br(t text) returns numeric language plpgsql immutable set search_path to 'public' as $$
declare s text := regexp_replace(coalesce(t, ''), '(R\$|\s)', '', 'gi');
begin
  if s !~ '^\d[\d.,]*$' then return null; end if;
  if s ~ ',' then s := replace(replace(s, '.', ''), ',', '.');
  elsif s ~ '^\d{1,3}(\.\d{3})+$' then s := replace(s, '.', ''); end if;
  return s::numeric;
exception when others then return null; end $$;

create or replace function public.gst_raiox_ref(p_tipo text, p_dia date) returns text language sql immutable set search_path to 'public' as $$
  select case p_tipo when 'mensal' then to_char(p_dia, 'YYYY-MM') else to_char(p_dia, 'YYYY') || '-T' || to_char(p_dia, 'Q') end
$$;

-- Abre os ciclos do mês e do trimestre para quem tem portal com Raio-X. Pode rodar quantas vezes quiser.
create or replace function public.gst_raiox_abrir(p_cliente uuid default null) returns integer
language plpgsql security definer set search_path to 'public' as $$
declare v_hoje date := (now() at time zone 'America/Sao_Paulo')::date; n int;
begin
  insert into raiox_ciclos (cliente_id, tipo, referencia, respostas)
  select c.id, t.tipo, gst_raiox_ref(t.tipo, v_hoje),
    -- no trimestral, o que é operação da loja já vem com a última resposta, para o cliente só conferir; nota e opinião vêm em branco
    case when t.tipo = 'trimestral' then coalesce((select jsonb_object_agg(e.key, e.value) from portal_raio_x r, jsonb_each(r.respostas) e
      where r.cliente_id = c.id and e.key in ('setores','concorrentes','oferta_dias','oferta_envio','oferta_aprova') and btrim(e.value #>> '{}') <> ''), '{}') else '{}' end
  from clientes c cross join (values ('mensal'), ('trimestral')) t(tipo)
  where (p_cliente is null or c.id = p_cliente) and not c.portal_sem_raiox and c.status not in ('pausado', 'encerrado', 'interno')
    and exists (select 1 from portal_acessos a where a.cliente_id = c.id and a.ativo and not ('artistas' = any(coalesce(a.portal_modulos, '{}'))))
  on conflict (cliente_id, tipo, referencia) do nothing;
  get diagnostics n = row_count; return n;
end $$;

-- Números da loja por mês: fechado (informado no mês seguinte) vale mais que parcial (informado durante o mês).
create or replace function public.gst_loja_historico(p_cliente uuid default null) returns jsonb
language sql stable security definer set search_path to 'public' as $$
  with v as (
    select c.cliente_id, replace(right(e.key, 7), '_', '-') mes, left(e.key, length(e.key) - 8) ind, gst_num_br(e.value #>> '{}') val,
      replace(right(e.key, 7), '_', '-') < c.referencia fechado, coalesce(c.concluido_em, c.atualizado_em) em
    from raiox_ciclos c, jsonb_each(c.respostas) e
    where c.tipo = 'mensal' and (p_cliente is null or c.cliente_id = p_cliente) and e.key ~ '^(cupons|ticket|faturamento)_\d{4}_\d{2}$'
  ), u as (
    select distinct on (cliente_id, mes, ind) * from v where val > 0 order by cliente_id, mes, ind, fechado desc, em desc
  ), f as ( -- faturamento não informado: cupons x ticket, só quando os dois são do mesmo tipo
    select * from (select cliente_id, mes, ind, val, fechado, em, false calc from u) a
    union all
    select c.cliente_id, c.mes, 'faturamento', round(c.val * t.val, 2), c.fechado, c.em, true from u c
      join u t on t.cliente_id = c.cliente_id and t.mes = c.mes and t.ind = 'ticket' and t.fechado = c.fechado
      where c.ind = 'cupons' and not exists (select 1 from u x where x.cliente_id = c.cliente_id and x.mes = c.mes and x.ind = 'faturamento')
  ), m as (
    select cliente_id, mes, jsonb_object_agg(ind, jsonb_build_object('v', val, 'fechado', fechado, 'em', em, 'calculado', calc)) j from f group by 1, 2
  ), k as (select cliente_id, jsonb_object_agg(mes, j) j from m group by 1)
  select case when p_cliente is null then coalesce(jsonb_object_agg(cliente_id, j), '{}') else coalesce((select j from k), '{}') end from k
$$;

-- O que o portal mostra. O cliente sai do código do link; nada interno (IA, avaliação, propostas) sai daqui.
create or replace function public.gst_raiox_estado(p_codigo text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare v_cli uuid; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  select a.cliente_id into v_cli from portal_acessos a join clientes c on c.id = a.cliente_id where a.codigo = p_codigo and a.ativo and not c.portal_sem_raiox;
  if v_cli is null then return null; end if;
  perform gst_raiox_abrir(v_cli);
  return jsonb_build_object(
    'ciclos', coalesce((select jsonb_agg(jsonb_build_object('tipo', tipo, 'ref', referencia, 'status', status, 'respostas', respostas,
        'aberto_em', aberto_em, 'atualizado_em', atualizado_em, 'concluido_em', concluido_em) order by referencia desc)
      from raiox_ciclos where cliente_id = v_cli and (status <> 'pendente' or referencia = gst_raiox_ref(tipo, v_hoje))), '[]'),
    'atual', jsonb_build_object('mensal', gst_raiox_ref('mensal', v_hoje), 'trimestral', gst_raiox_ref('trimestral', v_hoje)),
    'proximo', jsonb_build_object('mensal', (date_trunc('month', v_hoje) + interval '1 month')::date, 'trimestral', (date_trunc('quarter', v_hoje) + interval '3 months')::date),
    'loja', gst_loja_historico(v_cli));
end $$;

-- Avisa o servidor para processar um ciclo concluído. Se falhar, a rotina de 15 em 15 minutos pega depois.
create or replace function public.gst_raiox_chamar(p_ciclo uuid) returns void
language plpgsql security definer set search_path to 'public' as $$
begin
  perform net.http_post(url := 'https://www.agenciagst.com.br/api/raiox-ia', body := jsonb_build_object('ciclo_id', p_ciclo),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-chave', (select valor from configuracoes where chave = 'comentarios_ia_chave')),
    timeout_milliseconds := 200000);
exception when others then null; end $$;

create or replace function public.gst_raiox_fila() returns integer
language plpgsql security definer set search_path to 'public' as $$
declare r record; n int := 0;
begin
  update raiox_ciclos set ia_status = 'erro', ia_erro = 'O processamento foi interrompido' where ia_status = 'processando' and ia_em < now() - interval '10 minutes';
  for r in select id from raiox_ciclos where status = 'concluido' and ia_status in ('pendente', 'erro') and ia_tentativas < 3
      and coalesce(ia_em, atualizado_em) < now() - interval '5 minutes' order by atualizado_em limit 5 loop
    perform gst_raiox_chamar(r.id); n := n + 1;
  end loop;
  return n;
end $$;

-- Salva respostas de um ciclo. Parcial a qualquer hora; p_concluir fecha o ciclo. Correção depois de concluído fica registrada.
create or replace function public.gst_raiox_salvar(p_codigo text, p_tipo text, p_ref text, p_respostas jsonb, p_concluir boolean default false) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare v_cli uuid; c raiox_ciclos; k text; val text; ant text; novas jsonb := '{}'; permitidos text[]; m_ref text; m_ant text; mudou boolean := false; v_final jsonb; i text;
begin
  select a.cliente_id into v_cli from portal_acessos a join clientes x on x.id = a.cliente_id where a.codigo = p_codigo and a.ativo and not x.portal_sem_raiox;
  if v_cli is null then return null; end if;
  if jsonb_typeof(p_respostas) is distinct from 'object' then return jsonb_build_object('erro', 'Respostas inválidas.'); end if;
  perform gst_raiox_abrir(v_cli);
  select * into c from raiox_ciclos where cliente_id = v_cli and tipo = p_tipo and referencia = p_ref for update;
  if c.id is null then return jsonb_build_object('erro', 'Este período do Raio-X não existe.'); end if;
  if p_tipo = 'mensal' then
    m_ref := replace(p_ref, '-', '_'); m_ant := to_char(to_date(p_ref || '-01', 'YYYY-MM-DD') - 1, 'YYYY_MM');
    permitidos := array['dor']; foreach i in array array['cupons','ticket','faturamento'] loop permitidos := permitidos || (i || '_' || m_ant) || (i || '_' || m_ref); end loop;
  else permitidos := array['setores','concorrentes','oferta_dias','oferta_envio','oferta_aprova','nota','nota_motivo','melhorar']; end if;
  for k, val in select e.key, btrim(left(e.value #>> '{}', 2000)) from jsonb_each(p_respostas) e where e.key = any(permitidos) and jsonb_typeof(e.value) in ('string', 'number', 'null') loop
    val := coalesce(val, ''); ant := coalesce(c.respostas ->> k, '');
    if val = ant then continue; end if;
    if val <> '' and k ~ '^(cupons|ticket|faturamento)_' and gst_num_br(val) is null then return jsonb_build_object('erro', 'Use só números em cupons, ticket e faturamento.', 'campo', k); end if;
    if val <> '' and k = 'nota' and val !~ '^(10|[0-9])$' then return jsonb_build_object('erro', 'A nota vai de 0 a 10.', 'campo', k); end if;
    novas := novas || jsonb_build_object(k, val); mudou := true;
  end loop;
  v_final := c.respostas || novas;
  if p_concluir or c.status = 'concluido' then
    foreach k in array (case when p_tipo = 'mensal' then array['cupons_' || m_ant, 'ticket_' || m_ant, 'dor'] else array['setores','concorrentes','oferta_dias','oferta_envio','oferta_aprova','nota'] end) loop
      if coalesce(v_final ->> k, '') = '' then return jsonb_build_object('erro', 'Falta responder para concluir.', 'campo', k); end if;
    end loop;
  end if;
  if c.status = 'concluido' then
    insert into raiox_alteracoes (ciclo_id, campo, antes, depois) select c.id, e.key, nullif(c.respostas ->> e.key, ''), nullif(e.value, '') from jsonb_each_text(novas) e;
  end if;
  update raiox_ciclos set respostas = v_final,
    atualizado_em = case when mudou or (p_concluir and c.status <> 'concluido') then now() else atualizado_em end,
    status = case when c.status = 'concluido' or p_concluir then 'concluido' when mudou then 'em_preenchimento' else status end,
    concluido_em = case when c.status = 'concluido' then concluido_em when p_concluir then now() end,
    ia_status = case when (p_concluir and c.status <> 'concluido') or (c.status = 'concluido' and mudou) then 'pendente' else ia_status end,
    ia_tentativas = case when (p_concluir and c.status <> 'concluido') or (c.status = 'concluido' and mudou) then 0 else ia_tentativas end
  where id = c.id;
  -- última resposta de cada pergunta (usada na nota de preenchimento). Correção de ciclo antigo não volta por cima de um mais novo.
  if mudou then
    insert into portal_raio_x (cliente_id, respostas, atualizado_em, atualizacoes) values (v_cli, novas, now(), 1)
    on conflict (cliente_id) do update set atualizado_em = now(), atualizacoes = portal_raio_x.atualizacoes + 1,
      respostas = portal_raio_x.respostas || coalesce((select jsonb_object_agg(e.key, e.value) from jsonb_each(novas) e
        where not exists (select 1 from raiox_ciclos n where n.cliente_id = v_cli and n.tipo = p_tipo and n.referencia > p_ref and coalesce(n.respostas ->> e.key, '') <> '')), '{}');
  end if;
  if (p_concluir and c.status <> 'concluido') or (c.status = 'concluido' and mudou) then perform gst_raiox_chamar(c.id); end if;
  return gst_raiox_estado(p_codigo);
end $$;

-- Formato antigo (página do portal que já estava aberta): continua gravando como antes e leva as respostas para os ciclos atuais.
create or replace function public.gst_portal_raiox_salvar(p_codigo text, p_respostas jsonb) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare v_cli uuid; v_limpo jsonb := '{}'::jsonb; k text; val jsonb; v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  select cliente_id into v_cli from portal_acessos where codigo = p_codigo and ativo;
  if v_cli is null then return null; end if;
  if jsonb_typeof(p_respostas) <> 'object' then raise exception 'formato'; end if;
  for k, val in select * from jsonb_each(p_respostas) loop
    if k ~ '^[a-z0-9_]{1,40}$' and jsonb_typeof(val) in ('string','number','null') then
      v_limpo := v_limpo || jsonb_build_object(k, case when jsonb_typeof(val) = 'string' then to_jsonb(left(val #>> '{}', 2000)) else val end);
    end if;
  end loop;
  insert into portal_raio_x (cliente_id, respostas, atualizado_em, atualizacoes) values (v_cli, v_limpo, now(), 1)
  on conflict (cliente_id) do update set respostas = portal_raio_x.respostas || excluded.respostas, atualizado_em = now(), atualizacoes = portal_raio_x.atualizacoes + 1;
  perform gst_raiox_salvar(p_codigo, t, gst_raiox_ref(t, v_hoje), v_limpo, false) from unnest(array['mensal', 'trimestral']) t;
  return (select jsonb_build_object('respostas', respostas, 'atualizado_em', atualizado_em) from portal_raio_x where cliente_id = v_cli);
end $$;

-- A tarefa manda no andamento da ação ligada a ela, por onde quer que a tarefa mude (painel, WhatsApp, integração).
create or replace function public.gst_raiox_tarefa() returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  update raiox_acoes set execucao = case when new.status in ('triagem', 'a_fazer') then 'nao_iniciada' when new.status in ('concluida', 'cancelada') then new.status else 'em_andamento' end,
    concluida_em = case when new.status = 'concluida' then now() end, atualizado_em = now() where tarefa_id = new.id;
  return null;
exception when unique_violation then return null; -- já existe ação mais nova do mesmo assunto em aberto
end $$;
drop trigger if exists gst_raiox_tarefa on public.tarefas;
create trigger gst_raiox_tarefa after update of status on public.tarefas for each row when (old.status is distinct from new.status) execute function public.gst_raiox_tarefa();

-- Só o servidor acessa.
alter table public.raiox_ciclos enable row level security;
alter table public.raiox_alteracoes enable row level security;
alter table public.raiox_acoes enable row level security;
revoke all on public.raiox_ciclos, public.raiox_alteracoes, public.raiox_acoes from anon, authenticated;
do $$ declare f text; begin
  foreach f in array array['gst_raiox_abrir(uuid)','gst_loja_historico(uuid)','gst_raiox_estado(text)','gst_raiox_chamar(uuid)','gst_raiox_fila()','gst_portal_raiox_salvar(text,jsonb)','gst_raiox_tarefa()','gst_raiox_salvar(text,text,text,jsonb,boolean)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- Respostas que já existem entram no ciclo atual. Só conta como concluído quem já respondeu tudo que é obrigatório.
select public.gst_raiox_abrir();
with r as (
  select x.cliente_id, x.atualizado_em, c.id ciclo, c.tipo, c.referencia, m.ant,
    (select coalesce(jsonb_object_agg(e.key, e.value), '{}') from jsonb_each(x.respostas) e where btrim(e.value #>> '{}') <> '' and (
      (c.tipo = 'mensal' and (e.key = 'dor' or (e.key ~ '^(cupons|ticket|faturamento)_\d{4}_\d{2}$' and gst_num_br(e.value #>> '{}') is not null
        and right(e.key, 7) in (replace(c.referencia, '-', '_'), m.ant))))
      or (c.tipo = 'trimestral' and e.key in ('setores','concorrentes','oferta_dias','oferta_envio','oferta_aprova','nota')))) resp
  from portal_raio_x x join raiox_ciclos c on c.cliente_id = x.cliente_id and c.status = 'pendente' and c.atualizado_em is null
  cross join lateral (select case when c.tipo = 'mensal' then to_char(to_date(c.referencia || '-01', 'YYYY-MM-DD') - 1, 'YYYY_MM') end ant) m
), s as (
  select *, case when tipo = 'mensal' then resp ? 'dor' and resp ?& array['cupons_' || ant, 'ticket_' || ant]
    else resp ?& array['setores','concorrentes','oferta_dias','oferta_envio','oferta_aprova','nota'] end completo from r where resp <> '{}'
)
update raiox_ciclos c set respostas = s.resp, atualizado_em = s.atualizado_em, status = case when s.completo then 'concluido' else 'em_preenchimento' end,
  concluido_em = case when s.completo then s.atualizado_em end
from s where c.id = s.ciclo;
