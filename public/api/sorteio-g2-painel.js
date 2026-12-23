// Painel em tempo real do sorteio "Natal Premiado G2" (página /natalg2-painel).
// Acesso só com a chave do painel (configuracoes.g2_sorteio_natal.chave_painel), passada pelo link.
// GET ?k=CHAVE[&testes=1]         -> resumo + cadastros
// GET ?k=CHAVE&foto=ID            -> redireciona para a foto do cupom (link assinado de 10 min)
const crypto = require('crypto');

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://rybbojxebmmtfhbmnopm.supabase.co';
const CHAVE = () => process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';

function headers(extra = {}) {
  const key = CHAVE();
  const h = { apikey: key, ...extra };
  if (!key.startsWith('sb_')) h.Authorization = 'Bearer ' + key;
  return h;
}
async function sb(caminho) {
  const r = await fetch(SUPABASE_URL + '/rest/v1/' + caminho, { headers: headers() });
  if (!r.ok) throw new Error('banco ' + r.status);
  return r.json();
}
// O banco devolve no máximo 1000 linhas por pedido: busca em páginas até acabar
async function sbTodos(caminho) {
  const todos = [];
  for (let ini = 0; ini < 50000; ini += 1000) {
    const pag = await sb(caminho + '&limit=1000&offset=' + ini);
    todos.push(...pag);
    if (pag.length < 1000) break;
  }
  return todos;
}
function igual(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}
const diaSP = (iso) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (!CHAVE()) return res.status(503).json({ ok: false, erro: 'indisponível' });
  let cfg;
  try { const [l] = await sb('configuracoes?select=valor&chave=eq.g2_sorteio_natal'); cfg = l ? JSON.parse(l.valor) : null; } catch { cfg = null; }
  if (!cfg) return res.status(503).json({ ok: false, erro: 'indisponível' });

  const q = req.query || {};
  if (!igual(q.k, cfg.chave_painel)) {
    await new Promise((r) => setTimeout(r, 600));
    return res.status(401).json({ ok: false, erro: 'Link inválido.' });
  }

  try {
    if (q.foto) {
      const id = String(q.foto).replace(/\D/g, '');
      const [l] = await sb(`g2_sorteio_natal?select=foto_path&id=eq.${id}`);
      if (!l || !l.foto_path) return res.status(404).send('Foto não encontrada.');
      const r = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/sorteio-g2/${l.foto_path}`, {
        method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ expiresIn: 600 }),
      });
      const j = r.ok ? await r.json() : null;
      const u = j && (j.signedURL || j.signedUrl);
      if (!u) return res.status(502).send('Não consegui abrir a foto agora.');
      res.statusCode = 302; res.setHeader('Location', SUPABASE_URL + '/storage/v1' + u); return res.end();
    }

    const testes = q.testes === '1';
    const filtro = testes ? '' : '&teste=eq.false';
    const linhas = await sbTodos(`g2_sorteio_natal?select=id,created_at,numero_sorte,nome,whatsapp,cpf,loja,cupom,valor,aceite_ofertas,ia_status,ia_obs,foto_path,teste,botconversa_status,itens${filtro}&order=id.desc`);
    const recusas = await sbTodos(`g2_sorteio_recusas?select=created_at,loja,motivo,ia_valor,ia_data,teste${filtro}&order=id.desc`).catch(() => []);

    const porLoja = {}, porDia = {}, motivos = {}, prod = {};
    let comItens = 0;
    const cpfs = new Set();
    let valor = 0, ofertas = 0, revisar = 0;
    for (const l of linhas) {
      porLoja[l.loja] = porLoja[l.loja] || { cupons: 0, valor: 0 };
      porLoja[l.loja].cupons++; porLoja[l.loja].valor += Number(l.valor) || 0;
      const d = diaSP(l.created_at); porDia[d] = (porDia[d] || 0) + 1;
      cpfs.add(l.cpf); valor += Number(l.valor) || 0;
      if (l.aceite_ofertas) ofertas++;
      if (l.ia_status === 'revisar') revisar++;
      if (Array.isArray(l.itens) && l.itens.length) {
        comItens++;
        const vistos = new Set();
        for (const it of l.itens) {
          const chave = String(it.descricao || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Z0-9 .,/%-]/g, '').replace(/\s+/g, ' ').trim();
          if (!chave) continue;
          const pr = prod[chave] = prod[chave] || { produto: chave, cupons: 0, qtd: 0, valor: 0, lojas: {} };
          const pl = pr.lojas[l.loja] = pr.lojas[l.loja] || { cupons: 0, qtd: 0, valor: 0 };
          if (!vistos.has(chave)) { pr.cupons++; pl.cupons++; vistos.add(chave); }
          const q = Number(it.qtd) || 1, v = Number(it.valor) || 0;
          pr.qtd += q; pr.valor += v; pl.qtd += q; pl.valor += v;
        }
      }
    }
    // Falha técnica de leitura (serviço fora do ar) não é recusa do cupom: fica fora do painel
    const recusasCupom = recusas.filter((r) => !/^leitura falhou/.test(r.motivo || '') && !(r.motivo === 'fora do período' && r.ia_data && r.ia_data < '2026-01-01'));
    for (const r of recusasCupom) {
      const m = r.motivo || 'outro';
      motivos[m] = (motivos[m] || 0) + 1;
    }

    return res.json({
      ok: true, agora: new Date().toISOString(), testes,
      campanha: { inicio: cfg.inicio, fim: cfg.fim, sorteio: cfg.sorteio || null },
      resumo: { cupons: linhas.length, participantes: cpfs.size, valor: Math.round(valor * 100) / 100, ofertas, revisar, recusas: recusasCupom.length },
      porLoja, porDia, motivos, comItens,
      produtos: Object.values(prod).sort((a, b) => b.cupons - a.cupons || b.valor - a.valor).map((p) => {
        const lojas = {};
        for (const [k, x] of Object.entries(p.lojas)) lojas[k] = { cupons: x.cupons, qtd: Math.round(x.qtd * 100) / 100, valor: Math.round(x.valor * 100) / 100 };
        return { produto: p.produto, cupons: p.cupons, qtd: Math.round(p.qtd * 100) / 100, valor: Math.round(p.valor * 100) / 100, lojas };
      }),
      cadastros: linhas.map((l) => ({
        id: l.id, em: l.created_at, numero: l.numero_sorte, nome: l.nome, whatsapp: l.whatsapp, cpf: l.cpf,
        loja: l.loja, cupom: l.cupom, valor: Number(l.valor), ofertas: !!l.aceite_ofertas,
        status: l.ia_status || 'ok', obs: l.ia_obs || '', foto: !!l.foto_path, teste: !!l.teste,
        itens: Array.isArray(l.itens) ? l.itens : [],
        whatsapp_ok: l.botconversa_status >= 200 && l.botconversa_status < 300,
      })),
    });
  } catch (e) {
    return res.status(500).json({ ok: false, erro: 'Não consegui carregar agora.' });
  }
};
