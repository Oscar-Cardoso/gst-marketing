-- 'combinada' = verba acertada com o cliente; 'media' = média investida nos últimos meses (não é acordo, e o texto diz isso)
alter table public.clientes add column if not exists verba_tipo text not null default 'combinada' check (verba_tipo in ('combinada', 'media'));
