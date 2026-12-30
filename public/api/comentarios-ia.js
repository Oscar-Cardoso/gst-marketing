// Rotina diária dos comentários do portal: chamada por gst_comentarios_ia() (pg_cron), um pedido por cliente.
const { gerar, chaveCerta } = require('./_comentarios.js');
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  try {
    if (!(await chaveCerta(req.headers['x-chave']))) return res.status(401).json({ ok: false });
    const b = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    if (!/^[0-9a-f-]{36}$/i.test(b.cliente_id || '')) return res.status(400).json({ ok: false });
    const periodos = Array.isArray(b.periodos) ? b.periodos.filter((p) => /^(\d{4}-\d{2}|ultimos_\d{1,3})$/.test(p)) : null;
    return res.json({ ok: true, ...(await gerar({ cliente: b.cliente_id, periodos, previa: b.previa === true })) });
  } catch (e) { return res.status(e.status || 500).json({ ok: false, erro: String(e.message || e).slice(0, 160) }); }
};
module.exports.config = { maxDuration: 300 };
