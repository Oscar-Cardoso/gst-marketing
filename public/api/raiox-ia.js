// Processa um ciclo concluído do Raio-X. Chamado pelo banco (gst_raiox_chamar) com a chave da rotina.
const { chaveCerta } = require('./_comentarios.js');
const { processar } = require('./_raiox.js');
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  try {
    if (!(await chaveCerta(req.headers['x-chave']))) return res.status(401).json({ ok: false });
    const b = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    if (!/^[0-9a-f-]{36}$/i.test(b.ciclo_id || '')) return res.status(400).json({ ok: false });
    return res.json({ ok: true, ...(await processar(b.ciclo_id)) });
  } catch (e) { return res.status(500).json({ ok: false, erro: String(e.message || e).slice(0, 160) }); }
};
module.exports.config = { maxDuration: 300 };
