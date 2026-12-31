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


// Chave de acesso da NFC-e (44 dígitos): o último dígito confere os outros (módulo 11).
// Se a chave lida confere, dela saem CNPJ, série, número e mês da nota sem depender da leitura do resto.
function chaveValida(c) {
  if (!/^\d{44}$/.test(c)) return false;
  let s = 0, p = 2;
  for (let i = 42; i >= 0; i--) { s += Number(c[i]) * p; p = p === 9 ? 2 : p + 1; }
  const dv = 11 - (s % 11);
  return (dv >= 10 ? 0 : dv) === Number(c[43]);
}

// Lê a foto do cupom: valor, chave, número da NFC-e, data, CNPJ e itens.
// Tenta a OpenAI e, se ela falhar (limite, sem crédito, fora do ar), usa o Claude (Anthropic) com o mesmo pedido.
const PEDIDO_CUPOM = 'Esta foto deveria ser um cupom fiscal (NFC-e, DANFE NFC-e) de um supermercado brasileiro. Responda só JSON: {"e_cupom_fiscal": true/false, "valor_total": número em reais do campo "Valor a Pagar" ou "Valor total" (ex.: 187.40) ou null se não der para ler com certeza, "chave_acesso": os 44 dígitos da chave de acesso só com números ou null, "numero_nfce": o número após "NFC-e nº" só com números ou null, "data_emissao": "AAAA-MM-DD" da data de emissão ou null, "cnpj": CNPJ do emitente (topo do cupom) só números ou null, "itens": lista dos produtos do cupom na ordem impressa, cada um {"descricao": texto do produto como impresso, "qtd": número, "valor": valor total do item em reais} (no máximo 80; deixe de fora as linhas que não der para ler; [] se nenhuma)}. Copie exatamente o que está impresso. Se algum campo estiver ilegível, cortado ou borrado, use null. Não invente nem deduza.';

async function lerCupomOpenAI(dataUrl) {
  if (!process.env.OPENAI_API_KEY) throw new Error('sem OPENAI_API_KEY');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 25000);
  try {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST', signal: ctl.signal,
      headers: { Authorization: 'Bearer ' + process.env.OPENAI_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: process.env.OPENAI_CUPOM_MODELO || 'gpt-4.1-mini', temperature: 0, max_tokens: 4000, response_format: { type: 'json_object' },
        messages: [{ role: 'user', content: [
          { type: 'text', text: PEDIDO_CUPOM },
          { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } }] }] }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('visão ' + r.status + (j.error && j.error.code ? ' ' + j.error.code : ''));
    return JSON.parse(j.choices[0].message.content);
  } finally { clearTimeout(t); }
}

async function lerCupomClaude(dataUrl) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('sem ANTHROPIC_API_KEY');
  const m = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  if (!m) throw new Error('imagem inválida');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 28000);
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: ctl.signal,
      headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: process.env.ANTHROPIC_CUPOM_MODELO || 'claude-sonnet-5-5', max_tokens: 4000,
        messages: [{ role: 'user', content: [
          { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } },
          { type: 'text', text: PEDIDO_CUPOM + ' Responda apenas com o objeto JSON, sem texto antes ou depois.' }] }] }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('claude ' + r.status + (j.error && j.error.message ? ' ' + String(j.error.message).slice(0, 120) : ''));
    const txt = ((j.content || []).find((b) => b.type === 'text') || {}).text || '';
    const a = txt.indexOf('{'), b = txt.lastIndexOf('}');
    if (a < 0 || b <= a) throw new Error('claude sem json');
    return JSON.parse(txt.slice(a, b + 1));
  } finally { clearTimeout(t); }
}

async function lerCupom(dataUrl) {
  try { return await lerCupomOpenAI(dataUrl); } catch (e1) {
    console.error('Leitura do cupom pela OpenAI falhou, tentando o Claude:', e1.message);
    try { return await lerCupomClaude(dataUrl); } catch (e2) {
      throw new Error(e1.message + ' / ' + e2.message);
    }
  }
}

// Avisa o Oscar pelo Fiscal quando a recusa é falha do sistema (leitura fora do ar, ano lido errado), no máximo 1 aviso a cada 30 min por tipo
async function alertarFalha(motivo, ia, guardado) {
  let tipo = null, texto = null;
  if (/^leitura falhou/.test(motivo)) {
    tipo = 'leitura';
    const saldo = /429|credit|quota|balance/i.test(motivo);
    texto = `⚠️ *Natal Premiado G2*: a leitura da foto do cupom não está funcionando${saldo ? ' (OpenAI sem saldo)' : ''}. ${guardado ? 'Os cupons estão sendo guardados para conferir depois; o cliente não vê erro.' : 'Os clientes estão vendo erro.'}\nDetalhe técnico: ${motivo.slice(15, 120)}\n_Fiscal · GST_`;
  } else if (motivo === 'fora do período' && ia && ia.ia_data && ia.ia_data < '2026-01-01') {
    tipo = 'data';
    texto = `⚠️ *Natal Premiado G2*: um cupom foi recusado porque a data foi lida como ${ia.ia_data.split('-').reverse().join('/')}. Pode ser tinta fraca no cupom; vale conferir.\n_Fiscal · GST_`;
  }
  if (!tipo) return;
  const origem = 'alerta natal g2 ' + tipo;
  const desde = new Date(Date.now() - 30 * 60e3).toISOString();
  const ja = await sb(`whatsapp_fila?select=id&origem=eq.${encodeURIComponent(origem)}&created_at=gte.${desde}&limit=1`);
  if (ja.length) return;
  await sb('whatsapp_fila', { method: 'POST', body: { destino: 'oscar', tipo: 'texto', texto, origem } });
}

const diaSP = (ms) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
const br = (iso) => iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4);
const reais = (v) => 'R$ ' + v.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');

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
    cupom: '', // número e valor vêm da leitura da foto
    valor: null,
    loja: txt(b.loja, 40),
  };
  if (d.whatsapp.startsWith('55') && d.whatsapp.length >= 12) d.whatsapp = d.whatsapp.slice(2);

  const erro = (m) => res.status(400).json({ ok: false, erro: m });
  if (d.nome.split(' ').length < 2 || d.nome.length < 5) return erro('Digite seu nome completo.');
  if (d.whatsapp.length < 10 || d.whatsapp.length > 11) return erro('Confira o número de WhatsApp com DDD.');
  if (!cpfValido(d.cpf)) return erro('CPF inválido. Confira os números.');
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

    // Confere a foto do cupom antes de gerar o número da sorte
    const ia = { ia_status: 'ok', ia_obs: null, ia_valor: null, ia_data: null, ia_cnpj: null, chave_nfce: null };
    const obs = [];
    const recusa = async (motivo, msg) => {
      await sb('g2_sorteio_recusas', { method: 'POST', body: { loja: d.loja, cupom: d.cupom, valor_digitado: d.valor, ia_valor: ia.ia_valor, ia_data: ia.ia_data, ia_cnpj: ia.ia_cnpj, chave_nfce: ia.chave_nfce, motivo, teste } }).catch(() => {});
      if (!teste) await alertarFalha(motivo, ia).catch(() => {});
      return erro(msg);
    };
    let lido = null;
    try { lido = await lerCupom(foto); } catch (e) {
      const motivo = 'leitura falhou: ' + String(e.message || e).slice(0, 160);
      // Leitura fora do ar: guarda a foto e os dados para conferir depois, em vez de travar o cliente
      try {
        const ext0 = m[1] === 'jpeg' ? 'jpg' : m[1];
        const cam = `natal2026/pendentes/${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext0}`;
        const up0 = await fetch(`${SUPABASE_URL}/storage/v1/object/sorteio-g2/${cam}`, {
          method: 'POST', headers: headers({ 'Content-Type': 'image/' + m[1], 'x-upsert': 'false' }), body: bin,
        });
        if (!up0.ok) throw new Error('upload ' + up0.status);
        await sb('g2_sorteio_pendentes', { method: 'POST', body: { nome: d.nome, whatsapp: d.whatsapp, cpf: d.cpf, loja: d.loja, aceite_ofertas: b.aceite_ofertas === true, teste, origem_ip, foto_path: cam, motivo } });
        if (!teste) await alertarFalha(motivo, ia, true).catch(() => {});
        return res.json({ ok: true, pendente: true, nome: primeiroNome(d.nome), loja: d.loja });
      } catch (e2) {
        return recusa(motivo + ' / pendente: ' + String(e2.message || e2).slice(0, 40), 'Não conseguimos conferir a foto agora. Tente de novo em instantes.');
      }
    }
    {
      if (lido.e_cupom_fiscal === false) return recusa('não é cupom', 'A foto não parece um cupom fiscal. Fotografe o cupom inteiro, de perto e com boa luz.');
      const chave = dig(lido.chave_acesso);
      if (chaveValida(chave)) {
        ia.chave_nfce = chave;
        ia.ia_cnpj = chave.slice(6, 20);
        const numero = chave.slice(25, 34).replace(/^0+(?=\d)/, '');
        d.cupom = numero;
      } else {
        ia.ia_cnpj = dig(lido.cnpj).length === 14 ? dig(lido.cnpj) : null;
        const numero = dig(lido.numero_nfce).replace(/^0+(?=\d)/, '');
        if (!numero) return recusa('número ilegível', 'Não conseguimos ler o número da NFC-e na foto. Tire outra foto do cupom inteiro, de perto e com boa luz.');
        d.cupom = numero; ia.ia_status = 'revisar';
        obs.push('chave de acesso não lida');
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(lido.data_emissao || ''))) ia.ia_data = lido.data_emissao;
      // Ano/mês lidos errados (tinta falhando: "2026" vira "2022"). A chave de acesso traz AAMM da emissão (posições 3 a 6):
      // se ela é válida, vale o ano e o mês dela; sem chave, se só o ano não bate mas dia/mês caem no período, corrige para o ano da campanha.
      if (ia.ia_data) {
        const anoCamp = diaSP(inicio).slice(0, 4);
        if (ia.chave_nfce) {
          const aamm = '20' + ia.chave_nfce.slice(2, 4) + '-' + ia.chave_nfce.slice(4, 6);
          if (ia.ia_data.slice(0, 7) !== aamm) { obs.push('data lida ' + ia.ia_data + ', corrigida pela chave'); ia.ia_data = aamm + ia.ia_data.slice(7); }
        } else if (ia.ia_data.slice(0, 4) !== anoCamp) {
          const tent = anoCamp + ia.ia_data.slice(4);
          if (tent >= diaSP(inicio) && tent <= diaSP(fim)) { obs.push('ano lido ' + ia.ia_data.slice(0, 4) + ', corrigido'); ia.ia_data = tent; ia.ia_status = 'revisar'; }
        }
      }

      const v = Number(lido.valor_total);
      if (!isFinite(v) || v <= 0) return recusa('valor ilegível', 'Não conseguimos ler o valor na foto. Tire outra foto do cupom inteiro, de perto e com boa luz, mostrando o "Valor a Pagar".');
      ia.ia_valor = Math.round(v * 100) / 100;
      if (ia.ia_valor < 150) return recusa('abaixo de 150', `Este cupom é de ${reais(ia.ia_valor)}. A promoção vale para compras a partir de R$ 150,00 em um único cupom.`);
      d.valor = ia.ia_valor;

      if (ia.ia_cnpj && !(cfg.cnpjs_raiz || ['23459215']).includes(ia.ia_cnpj.slice(0, 8))) {
        if (cfg.bloquear_cnpj) return recusa('cnpj de fora', 'Este cupom não é de uma loja G2. Cadastre um cupom de compra feita na G2.');
        ia.ia_status = 'revisar'; obs.push('CNPJ fora da lista: ' + ia.ia_cnpj);
      }
      if (!teste && ia.ia_data) {
        const ini = diaSP(inicio), fimD = diaSP(fim);
        if (ia.ia_data < ini || ia.ia_data > fimD) return recusa('fora do período', `Este cupom é de ${br(ia.ia_data)}. Valem compras de ${br(ini).slice(0, 5)} a ${br(fimD)}.`);
      }
      if (!ia.ia_data) { ia.ia_status = 'revisar'; obs.push('data não lida'); }
    }
    ia.ia_obs = obs.join('; ') || null;
    // Produtos lidos da foto (aproximado: cupom longo pode sair cortado na foto)
    if (lido && Array.isArray(lido.itens)) {
      ia.itens = lido.itens.slice(0, 80).map((it) => ({
        descricao: String((it && it.descricao) || '').replace(/^[^A-Za-zÀ-ÿ0-9]+/, '').replace(/\s+/g, ' ').trim().slice(0, 80),
        qtd: Number(it && it.qtd) > 0 ? Math.round(Number(it.qtd) * 1000) / 1000 : 1,
        valor: Number(it && it.valor) > 0 ? Math.round(Number(it.valor) * 100) / 100 : null,
      })).filter((it) => it.descricao.length >= 2);
    }
    // Mesmo número de NFC-e com o mesmo valor em qualquer loja = mesmo cupom (pega a foto sem chave legível cadastrada em outra loja)
    const igual = await sb(`g2_sorteio_natal?select=id&cupom=eq.${d.cupom}&valor=eq.${d.valor.toFixed(2)}&teste=eq.${teste}&limit=1`);
    if (igual.length) return recusa('repetido', 'Este cupom já foi cadastrado na promoção.');

    let novo;
    try {
      [novo] = await sb('g2_sorteio_natal', {
        method: 'POST', prefer: 'return=representation',
        body: { ...d, ...ia, aceite_regulamento: true, aceite_ofertas: b.aceite_ofertas === true, origem_ip, teste },
      });
    } catch (e) {
      if (e.status === 409) return recusa('repetido', 'Este cupom já foi cadastrado na promoção.');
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
      if (cfg.webhook) {
      const sg = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/sorteio-g2/${caminho}`, {
        method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ expiresIn: 90 * 24 * 3600 }),
      });
      const sj = sg.ok ? await sg.json() : null;
      if (sj && (sj.signedURL || sj.signedUrl)) foto_url = SUPABASE_URL + '/storage/v1' + (sj.signedURL || sj.signedUrl);
      }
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
    // Sem webhook configurado (G2 pediu para não ligar ao BotConversa), nada é enviado para fora
    const alvos = [cfg.webhook];
    if (b.aceite_ofertas === true && cfg.webhook_optin) alvos.push(cfg.webhook_optin);
    const envios = await Promise.allSettled(alvos.filter(Boolean).map((u) => fetch(u, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })));
    const p = envios[0];
    if (p && p.status === 'fulfilled') { status = p.value.status; if (!p.value.ok) berro = (await p.value.text()).slice(0, 300); }
    else if (p) berro = String(p.reason).slice(0, 300);
    await sb(`g2_sorteio_natal?id=eq.${novo.id}`, { method: 'PATCH', body: { botconversa_status: status, botconversa_erro: berro } }).catch(() => {});

    return res.json({ ok: true, numero_sorte: novo.numero_sorte, numeros, nome: primeiroNome(d.nome), loja: d.loja, cupom: d.cupom, valor: reais(d.valor) });
  } catch (e) {
    return res.status(500).json({ ok: false, erro: 'Não conseguimos cadastrar agora. Tente de novo em instantes.' });
  }
};

module.exports.config = { maxDuration: 60 };
