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
  if (req.method === 'POST') { // Raio-X da loja: o cliente (ou a GST na reunião) salva as respostas pelo próprio link
    let b = req.body;
    if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = {}; } }
    if (b && typeof b.dispensar === 'string') { // Central de Atendimento: "Já atendi" tira o cliente da fila
      const k = b.dispensar.slice(0, 120);
      if (!/^\d+-\d{1,6}-[\dT:\-]+$/.test(k)) return res.status(400).json({ ok: false, erro: 'Pedido inválido.' });
      try {
        const ok = await rpc('gst_portal_ia_dispensar', { p_codigo: codigo, p_chave: k });
        return ok ? res.json({ ok: true }) : res.status(404).json({ ok: false, erro: 'Link não encontrado.' });
      } catch (e) {
        return res.status(500).json({ ok: false, erro: 'Não consegui salvar agora. Tente de novo.' });
      }
    }
    if (b && (b.ciclo === 'mensal' || b.ciclo === 'trimestral')) { // Raio-X em ciclos
      if (!/^\d{4}-(\d{2}|T[1-4])$/.test(b.ref || '') || !b.respostas || typeof b.respostas !== 'object' || JSON.stringify(b.respostas).length > 40000) return res.status(400).json({ ok: false, erro: 'Respostas inválidas.' });
      try {
        const r = await rpc('gst_raiox_salvar', { p_codigo: codigo, p_tipo: b.ciclo, p_ref: b.ref, p_respostas: b.respostas, p_concluir: b.concluir === true });
        if (!r) return res.status(404).json({ ok: false, erro: 'Link não encontrado ou desativado.' });
        return r.erro ? res.status(400).json({ ok: false, ...r }) : res.json({ ok: true, raiox: r });
      } catch (e) { return res.status(500).json({ ok: false, erro: 'Não consegui salvar agora. Tente de novo.' }); }
    }
    const resp = b && typeof b.respostas === 'object' && !Array.isArray(b.respostas) ? b.respostas : null;
    if (!resp || JSON.stringify(resp).length > 40000) return res.status(400).json({ ok: false, erro: 'Respostas inválidas.' });
    try {
      const r = await rpc('gst_portal_raiox_salvar', { p_codigo: codigo, p_respostas: resp });
      if (!r) return res.status(404).json({ ok: false, erro: 'Link não encontrado ou desativado.' });
      return res.json({ ok: true, ...r });
    } catch (e) {
      return res.status(500).json({ ok: false, erro: 'Não consegui salvar agora. Tente de novo.' });
    }
  }
  try {
    // ?i=1 = aberto de dentro do escritório: não conta como visita do cliente
    const dados = await rpc('gst_portal_cliente', { p_codigo: codigo, p_contar: String(req.query.i || '') !== '1' });
    if (!dados) return res.status(404).json({ ok: false, erro: 'Link não encontrado ou desativado.' });
    // Painéis extras do menu lateral (Natal Premiado, Central de Atendimento); se falhar, o portal abre sem eles
    let mods = null;
    try { mods = await rpc('gst_portal_modulos', { p_codigo: codigo }); } catch (e) { mods = null; }
    // Portal de artistas (Bold e Showtime): devolve só o que as abas mostram
    if (mods && Array.isArray(mods.modulos) && mods.modulos.includes('artistas')) {
      return res.json({ ok: true, v: 'portal-2', cliente: dados.cliente, hoje: dados.hoje, modulos: mods.modulos, artistas: mods.artistas || [] });
    }
    // Comentários da GST por indicador; se falhar, o portal abre sem eles
    let comentarios = [];
    try { comentarios = (await rpc('gst_portal_comentarios', { p_codigo: codigo })) || []; } catch (e) { comentarios = []; }
    let raiox = null;
    if (!dados.raio_x_oculto) { try { raiox = await rpc('gst_raiox_estado', { p_codigo: codigo }); } catch (e) { raiox = null; } }
    return res.json({ ok: true, v: 'portal-2', ...dados, ...(mods || {}), comentarios, raiox });
  } catch (e) {
    return res.status(500).json({ ok: false, erro: 'Não consegui carregar agora. Tente de novo em instantes.' });
  }
};
