// Sorteio "Natal Premiado G2" — cadastro de cupom pela landing page /natalg2 (QR code nas lojas).
// Grava em g2_sorteio_natal (Supabase, privado), guarda a foto do cupom no bucket privado sorteio-g2
// e repassa o contato ao BotConversa da G2 Central pelo webhook (URL fica em configuracoes, não no repositório).
// GET ?acao=status -> { aberto, inicio, fim } para a página. POST -> cadastro.
const crypto = require('crypto');

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://rybbojxebmmtfhbmnopm.supabase.co';
const CHAVE = () => process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';
const LOJAS = ['Santo André', 'Diadema', 'Penha', 'Zona Norte', 'São Mateus', 'Sapopemba'];
const txt = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const dig = (v) => String(v || '').replace(/\D/g, '');

function headers(extra = {}) {
  const key = CHAVE();
  const h = { apikey: key, ...extra };
  if (!key.startsWith('sb_')) h.Authorization = 'Bearer ' + key;
  return h;
}

async function sb(caminho, { method = 'GET', body, prefer } = {}) {
  const h = headers({ 'Content-Type': 'application/json' });
  if (prefer) h.Prefer = prefer;
  const r = await fetch(SUPABASE_URL + '/rest/v1/' + caminho, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  if (!r.ok) throw Object.assign(new Error('banco ' + r.status + ' ' + t.slice(0, 200)), { status: r.status, corpo: t });
  try { return t ? JSON.parse(t) : null; } catch { return null; }
}

function cpfValido(c) {
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  for (const n of [9, 10]) {
    let s = 0;
    for (let i = 0; i < n; i++) s += Number(c[i]) * (n + 1 - i);
    const d = ((s * 10) % 11) % 10;
    if (d !== Number(c[n])) return false;
  }
  return true;
}

async function config() {
  const [linha] = await sb('configuracoes?select=valor&chave=eq.g2_sorteio_natal');
  return linha ? JSON.parse(linha.valor) : null;
}

function primeiroNome(n) {
  const p = n.split(/\s+/)[0] || '';
  return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!CHAVE()) return res.status(503).json({ ok: false, erro: 'Cadastro indisponível no momento.' });

  let cfg;
  try { cfg = await config(); } catch { cfg = null; }
  if (!cfg) return res.status(503).json({ ok: false, erro: 'Cadastro indisponível no momento.' });
  const agora = Date.now();
  const inicio = Date.parse(cfg.inicio), fim = Date.parse(cfg.fim);
  // Período de testes: abre antes do início oficial; tudo que entra antes de "inicio" fica marcado como teste
  const abre = cfg.inicio_testes ? Math.min(Date.parse(cfg.inicio_testes), inicio) : inicio;
  const aberto = agora >= abre && agora <= fim;
  const preLancamento = agora < inicio;

  if (req.method === 'GET') return res.json({ ok: true, aberto, inicio: cfg.inicio, fim: cfg.fim, lojas: LOJAS });
  if (req.method !== 'POST') return res.status(405).json({ ok: false });

  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = {}; } }
  b = b && typeof b === 'object' ? b : {};
  if (txt(b.site)) return res.json({ ok: true, numero_sorte: '-----' }); // campo-isca preenchido = robô

  const teste = preLancamento || !!(cfg.chave_teste && txt(b.teste, 80) === cfg.chave_teste);
  if (!aberto && !teste) {
    const msg = agora < inicio ? 'Os cadastros começam no dia 14/12. Guarde seu cupom!' : 'A promoção já foi encerrada. Obrigado por participar!';
    return res.status(403).json({ ok: false, erro: msg });
  }

  const d = {
    nome: txt(b.nome, 120).replace(/\s+/g, ' '),
    whatsapp: dig(b.whatsapp),
    cpf: dig(b.cpf),
    cupom: dig(b.cupom).replace(/^0+(?=\d)/, '').slice(0, 60),
    valor: Number(String(b.valor || '').replace(/[^\d,.]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')),
    loja: txt(b.loja, 40),
  };
  if (d.whatsapp.startsWith('55') && d.whatsapp.length >= 12) d.whatsapp = d.whatsapp.slice(2);

  const erro = (m) => res.status(400).json({ ok: false, erro: m });
  if (d.nome.split(' ').length < 2 || d.nome.length < 5) return erro('Digite seu nome completo.');
  if (d.whatsapp.length < 10 || d.whatsapp.length > 11) return erro('Confira o número de WhatsApp com DDD.');
  if (!cpfValido(d.cpf)) return erro('CPF inválido. Confira os números.');
  if (!d.cupom || d.cupom.length < 3) return erro('Digite o número do cupom fiscal.');
  if (!isFinite(d.valor) || d.valor < 150) return erro('A promoção vale para compras a partir de R$ 150,00.');
  if (d.valor > 100000) return erro('Confira o valor da compra.');
  if (!LOJAS.includes(d.loja)) return erro('Escolha a loja G2 onde você comprou.');
  if (b.aceite_regulamento !== true) return erro('Para participar, aceite o regulamento.');

  const foto = typeof b.foto === 'string' ? b.foto : '';
  const m = foto.match(/^data:image\/(jpeg|png|webp);base64,(.+)$/);
  if (!m) return erro('Tire ou envie a foto do cupom fiscal.');
  const bin = Buffer.from(m[2], 'base64');
  if (bin.length < 5000 || bin.length > 4.5e6) return erro('A foto do cupom não ficou boa. Tente de novo.');

  try {
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const origem_ip = ip ? crypto.createHash('sha256').update('sorteiog2:' + ip).digest('hex').slice(0, 24) : null;
    if (origem_ip && !teste) {
      const desde = new Date(agora - 3600e3).toISOString();
      const rec = await sb(`g2_sorteio_natal?select=id&origem_ip=eq.${origem_ip}&created_at=gte.${desde}`);
      if (rec.length >= 15) return res.status(429).json({ ok: false, erro: 'Muitos cadastros seguidos. Tente de novo mais tarde.' });
    }

    let novo;
    try {
      [novo] = await sb('g2_sorteio_natal', {
        method: 'POST', prefer: 'return=representation',
        body: { ...d, aceite_regulamento: true, aceite_ofertas: b.aceite_ofertas === true, origem_ip, teste },
      });
    } catch (e) {
      if (e.status === 409) return erro(`Este cupom da loja ${d.loja} já foi cadastrado.`);
      throw e;
    }

    // Foto do cupom no bucket privado + link assinado (vale até depois do sorteio)
    let foto_url = '';
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    const caminho = `natal2026/${novo.numero_sorte}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
    const up = await fetch(`${SUPABASE_URL}/storage/v1/object/sorteio-g2/${caminho}`, {
      method: 'POST', headers: headers({ 'Content-Type': 'image/' + m[1], 'x-upsert': 'false' }), body: bin,
    });
    if (up.ok) {
      await sb(`g2_sorteio_natal?id=eq.${novo.id}`, { method: 'PATCH', body: { foto_path: caminho } });
      const sg = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/sorteio-g2/${caminho}`, {
        method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ expiresIn: 90 * 24 * 3600 }),
      });
      const sj = sg.ok ? await sg.json() : null;
      if (sj && (sj.signedURL || sj.signedUrl)) foto_url = SUPABASE_URL + '/storage/v1' + (sj.signedURL || sj.signedUrl);
    }

    const todos = await sb(`g2_sorteio_natal?select=numero_sorte&cpf=eq.${d.cpf}&teste=eq.${teste}&order=id`);
    const numeros = todos.map((r) => r.numero_sorte);

    // Repassa ao BotConversa (G2 Central)
    let status = null, berro = null;
    const payload = {
      telefone: '55' + d.whatsapp, nome: d.nome, primeiro_nome: primeiroNome(d.nome), cpf: d.cpf,
      cupom: d.cupom, valor: d.valor.toFixed(2), loja: d.loja, numero_sorte: novo.numero_sorte,
      numeros_sorte: numeros.join(', '), qtd_cupons: String(numeros.length), foto_url,
      ofertas: b.aceite_ofertas === true ? 'sim' : 'nao', campanha: 'Sorteio Natal G2 2026',
    };
    const alvos = [cfg.webhook];
    if (b.aceite_ofertas === true && cfg.webhook_optin) alvos.push(cfg.webhook_optin);
    const envios = await Promise.allSettled(alvos.filter(Boolean).map((u) => fetch(u, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })));
    const p = envios[0];
    if (p && p.status === 'fulfilled') { status = p.value.status; if (!p.value.ok) berro = (await p.value.text()).slice(0, 300); }
    else if (p) berro = String(p.reason).slice(0, 300);
    await sb(`g2_sorteio_natal?id=eq.${novo.id}`, { method: 'PATCH', body: { botconversa_status: status, botconversa_erro: berro } }).catch(() => {});

    return res.json({ ok: true, numero_sorte: novo.numero_sorte, numeros, nome: primeiroNome(d.nome), loja: d.loja });
  } catch (e) {
    return res.status(500).json({ ok: false, erro: 'Não conseguimos cadastrar agora. Tente de novo em instantes.' });
  }
};
