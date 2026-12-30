-- Comentários do portal escritos pela IA, todo dia, nos portais ligados.
alter table public.clientes add column if not exists verba_mensal numeric check (verba_mensal >= 0); -- verba de anúncios combinada por mês
alter table public.portal_acessos add column if not exists comentarios_ia boolean not null default false;
alter table public.portal_comentarios add column if not exists origem text not null default 'equipe' check (origem in ('equipe', 'ia'));
alter table public.portal_comentarios add column if not exists ia_hash text;

-- A IA reescrever o próprio texto não gera versão; mudança feita por pessoa, ou exclusão, gera.
create or replace function public.gst_portal_comentarios_versao() returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  if new.cliente_id is distinct from old.cliente_id then raise exception 'O comentário não pode mudar de cliente'; end if;
  if old.origem = 'ia' and new.origem = 'ia' and new.excluido_em is null then return new; end if;
  insert into portal_comentarios_versoes (comentario_id, dados) values (old.id, to_jsonb(old));
  return new;
end $$;

insert into public.configuracoes (chave, valor)
values ('comentarios_ia_chave', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')) on conflict do nothing;

-- Chama o gerador, um pedido por portal ligado. Só escreve de novo quando os números mudaram.
create or replace function public.gst_comentarios_ia() returns integer
language plpgsql security definer set search_path to 'public' as $$
declare n integer;
begin
  select count(net.http_post(url := 'https://www.agenciagst.com.br/api/comentarios-ia',
      body := jsonb_build_object('cliente_id', a.cliente_id),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-chave', (select valor from configuracoes where chave = 'comentarios_ia_chave')),
      timeout_milliseconds := 280000)) into n
  from portal_acessos a join clientes c on c.id = a.cliente_id
  where a.ativo and a.comentarios_ia and c.status not in ('pausado', 'encerrado');
  return n;
end $$;
revoke all on function public.gst_comentarios_ia() from public, anon, authenticated;
select cron.schedule('gst-comentarios-ia', '35 11 * * *', 'select public.gst_comentarios_ia()');
