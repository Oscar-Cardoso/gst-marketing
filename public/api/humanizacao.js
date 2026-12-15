// Painel de humanização (agenciagst.com.br/humanizacao): missões de conteúdo dos supermercados.
// Cada mercado entra com usuário e senha; o administrador (usuário adm) vê todos e define os prazos.
// Os dados ficam nas tabelas hum_* (Supabase) e só passam pelas funções gst_hum_*, com a chave de serviço.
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

function corpo(req) {
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = {}; } }
  return b && typeof b === 'object' ? b : {};
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, erro: 'Use POST.' });
  const b = corpo(req);
  const acao = String(b.acao || '');
  try {
    if (acao === 'login') {
      const usuario = String(b.usuario || '').slice(0, 40);
      const senha = String(b.senha || '').slice(0, 100);
      if (!usuario || !senha) return res.status(400).json({ ok: false, erro: 'Digite o usuário e a senha.' });
      const r = await rpc('gst_hum_login', { p_usuario: usuario, p_senha: senha });
      if (!r || !r.ok) return res.status(401).json({ ok: false, erro: (r && r.erro) || 'Usuário ou senha incorretos.' });
      return res.json(r);
    }
    const token = String(b.token || '');
    if (!/^[a-f0-9]{48}$/.test(token)) return res.status(401).json({ ok: false, erro: 'Sua sessão expirou. Entre de novo.' });
    if (acao === 'estado') {
      const d = await rpc('gst_hum_estado', { p_token: token, p_slug: String(b.slug || '').slice(0, 40) });
      if (!d) return res.status(401).json({ ok: false, erro: 'Sua sessão expirou. Entre de novo.' });
      return res.json({ ok: true, ...d });
    }
    if (acao === 'salvar') {
      const valor = b.valor && typeof b.valor === 'object' && !Array.isArray(b.valor) ? b.valor : {};
      if (JSON.stringify(valor).length > 2000) return res.status(400).json({ ok: false, erro: 'Alteração grande demais.' });
      const r = await rpc('gst_hum_salvar', {
        p_token: token,
        p_slug: String(b.slug || '').slice(0, 40),
        p_tipo: String(b.tipo || '').slice(0, 20),
        p_chave: String(b.chave || '').slice(0, 60),
        p_valor: valor,
      });
      if (!r || !r.ok) {
        const expirou = r && /sess/.test(r.erro || '');
        return res.status(expirou ? 401 : 400).json(r || { ok: false, erro: 'Não consegui salvar.' });
      }
      return res.json(r);
    }
    if (acao === 'sair') {
      await rpc('gst_hum_sair', { p_token: token });
      return res.json({ ok: true });
    }
    return res.status(400).json({ ok: false, erro: 'Ação inválida.' });
  } catch (e) {
    return res.status(500).json({ ok: false, erro: 'Não consegui falar com o banco agora. Tente de novo.' });
  }
};
