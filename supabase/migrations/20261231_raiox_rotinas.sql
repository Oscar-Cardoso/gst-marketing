-- Abre os ciclos novos todo dia às 0h10 (só cria no 1º dia do mês ou do trimestre) e reprocessa o que falhou a cada 15 minutos.
select cron.schedule('gst-raiox-abrir', '10 3 * * *', 'select public.gst_raiox_abrir()');
select cron.schedule('gst-raiox-fila', '*/15 * * * *', 'select public.gst_raiox_fila()');
