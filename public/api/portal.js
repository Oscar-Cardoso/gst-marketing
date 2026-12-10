// Portal do cliente GST — página de resultado que o supermercado acompanha por um link próprio.
// O link é agenciagst.com.br/portal?c=<codigo>. O código fica em portal_acessos (Supabase).
// Só devolve dados de resultado: atendimento no WhatsApp, anúncios, comunidade, ofertas e entregas.
// Nada de financeiro da agência (mensalidade, custos, sócio) passa por aqui.
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://rybbojxebmmtfhbmnopm.supabase.co';
const CHAVE = () => process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';

async function rpc(nome, body) {
  const key = CHAVE();
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (!key.startsWith('sb_')) headers.Authorization = 'Bearer ' + key;
  const r = await fetch(SUPABASE_URL + '/rest/v1/rpc/' + nome, { method: 'POST', headers, body: JSON.stringify(body) });
  const t = await r.text();
  if (!r.ok) throw new Error('banco');
  return t ? JSON.parse(t) : null;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const codigo = String((req.query && req.query.c) || '').trim();
  if (!/^[A-Za-z0-9]{8,32}$/.test(codigo)) return res.status(404).json({ ok: false, erro: 'Link inválido.' });
  try {
    // ?i=1 = aberto de dentro do escritório: não conta como visita do cliente
    const dados = await rpc('gst_portal_cliente', { p_codigo: codigo, p_contar: String(req.query.i || '') !== '1' });
    if (!dados) return res.status(404).json({ ok: false, erro: 'Link não encontrado ou desativado.' });
    return res.json({ ok: true, v: 'portal-1', ...dados });
  } catch (e) {
    return res.status(500).json({ ok: false, erro: 'Não consegui carregar agora. Tente de novo em instantes.' });
  }
};
