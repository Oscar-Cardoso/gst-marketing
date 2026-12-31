// Escritório Virtual GST — API do painel interno.
// Os dados ficam no Supabase e só este servidor acessa (chave secreta).
// Variáveis de ambiente na Vercel:
//   SUPABASE_SERVICE_ROLE_KEY  -> chave secreta do Supabase (colocada pela integração Supabase ↔ Vercel)
//   ESCRITORIO_SENHA           -> senha do Oscar e da Jéssica (acesso total)
//   ESCRITORIO_SENHA_EQUIPE    -> senha da equipe (opcional; sem financeiro, sócio e cobrança)
// Opcionais: SUPABASE_URL (padrão abaixo) e ESCRITORIO_SEGREDO (padrão: derivado da chave secreta)
const crypto = require('crypto');
const { gerar: gerarComentarios } = require('./_comentarios.js');
const raiox = require('./_raiox.js');

const COOKIE = 'gst_escritorio';
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://rybbojxebmmtfhbmnopm.supabase.co';
const CHAVE = () => process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';
const SEGREDO = () => process.env.ESCRITORIO_SEGREDO || (CHAVE() ? crypto.createHash('sha256').update('gst-escritorio:' + CHAVE()).digest('hex') : '');
const DIAS_SESSAO = 30;
const STATUS = ['triagem', 'a_fazer', 'em_andamento', 'aguardando_cliente', 'em_conferencia', 'concluida', 'cancelada'];
const AREAS = ['design', 'social_media', 'trafego', 'automacao', 'video', 'gestao', 'publicacao', 'comercial'];
const PRIORIDADES = ['baixa', 'normal', 'alta', 'urgente'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------- sessão ----------
function assinar(valor) {
  return crypto.createHmac('sha256', SEGREDO()).update(valor).digest('base64url');
}
// sessão: exp.papel.uid.assinatura — papel "admin" (financeiro liberado) ou "equipe"; uid = pessoa da equipe (vazio no login por senha)
function criarToken(papel, uid = '') {
  const exp = String(Date.now() + DIAS_SESSAO * 864e5);
  const p = papel === 'equipe' ? 'equipe' : 'admin';
  const u = UUID.test(uid || '') ? uid : '';
  return exp + '.' + p + '.' + u + '.' + assinar(exp + '.' + p + '.' + u);
}
function lerToken(token) {
  if (!token || !SEGREDO()) return null;
  const partes = token.split('.');
  let exp, papel = 'admin', uid = '', sig, base;
  if (partes.length === 2) { [exp, sig] = partes; base = exp; } // sessões antigas = admin
  else if (partes.length === 3) { [exp, papel, sig] = partes; base = exp + '.' + papel; }
  else if (partes.length === 4) { [exp, papel, uid, sig] = partes; base = exp + '.' + papel + '.' + uid; }
  else return null;
  if (!exp || !sig || Number(exp) < Date.now() || !['admin', 'equipe'].includes(papel)) return null;
  const esperado = assinar(base);
  if (!(sig.length === esperado.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(esperado)))) return null;
  return { papel, uid: uid || null };
}
function lerCookie(req) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}
function igual(digitada, certa) {
  if (!certa || typeof digitada !== 'string') return false;
  const a = crypto.createHash('sha256').update(digitada).digest();
  const b = crypto.createHash('sha256').update(certa).digest();
  return crypto.timingSafeEqual(a, b);
}
function papelDaSenha(digitada) {
  if (igual(digitada, process.env.ESCRITORIO_SENHA || '')) return 'admin';
  if (igual(digitada, process.env.ESCRITORIO_SENHA_EQUIPE || '')) return 'equipe';
  return null;
}
const SO_ADMIN = new Set(['raiox_decidir', 'portal_comentarios_config', 'portal_criar', 'portal_excluir', 'financeiro', 'mensalidade', 'custo_pessoa', 'custo_fixo', 'whatsapp', 'whatsapp_ativar', 'crm', 'crm_salvar', 'dre']);

// ---------- Supabase (REST) ----------
async function sb(caminho, { method = 'GET', body, prefer } = {}) {
  const url = SUPABASE_URL + '/rest/v1/' + caminho;
  const key = CHAVE();
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  // chave antiga (service_role, começa com "eyJ") também vai no Authorization; a nova (sb_secret_...) só no apikey
  if (!key.startsWith('sb_')) headers.Authorization = 'Bearer ' + key;
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const texto = await r.text();
  let dados = null;
  try { dados = texto ? JSON.parse(texto) : null; } catch { dados = texto; }
  if (!r.ok) {
    const msg = (dados && (dados.message || dados.hint)) || 'Erro no banco';
    const e = new Error(msg); e.status = 400; throw e;
  }
  return dados;
}

function texto(v, max = 2000) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}
function idOuNulo(v) {
  return typeof v === 'string' && UUID.test(v) ? v : null;
}

// ---------- ações ----------
async function carregarDados(papel) {
  const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10); // dia em Brasília
  const inicioHoje = new Date(hoje + 'T00:00:00-03:00').toISOString();
  const [clientes, equipe, responsaveis, abertas, concluidasHoje] = await Promise.all([
    sb('clientes?select=id,nome,socio,tipo_servico,contato,status,servicos,frequencia_oferta,tier,saude,emite_nota,pagamento_anuncios,pasta_drive,link_comunidade&order=nome'),
    sb('equipe?select=id,nome,funcao,ativo&ativo=eq.true&order=nome'),
    sb('cliente_responsaveis?select=cliente_id,equipe_id,area'),
    sb('tarefas?select=id,cliente_id,responsavel_id,titulo,descricao,area,status,prazo,prioridade,bloqueio,dependencia_id,oferta_id,pedido_original,created_at,updated_at&status=not.in.(concluida,cancelada)&order=prazo.asc.nullsfirst&limit=1000'),
    sb('tarefas?select=id,cliente_id,responsavel_id,titulo,area,status,concluida_em&status=eq.concluida&concluida_em=gte.' + encodeURIComponent(inicioHoje) + '&order=concluida_em.desc&limit=300'),
  ]);
  // equipe não vê quem é sócio do cliente nem dados de cobrança
  const cls = papel === 'admin' ? clientes : clientes.map(({ socio, emite_nota, pagamento_anuncios, ...c }) => c);
  const fotos = await sb('equipe_fotos?select=equipe_id,atualizado_em&dados=not.is.null').catch(() => []);
  const fv = Object.fromEntries(fotos.map((f) => [f.equipe_id, Date.parse(f.atualizado_em)]));
  equipe.forEach((e) => { if (fv[e.id]) e.foto_v = fv[e.id]; });
  return { clientes: cls, equipe, responsaveis, abertas, concluidasHoje, agora: new Date().toISOString() };
}

async function carregarAnuncios(mes) {
  // meses fechados: tabela meta_mensal (fechamento a partir das fotografias); mês atual: última fotografia
  const meses = (await sb('meta_mensal?select=mes&order=mes.desc&limit=500')).map((r) => r.mes.slice(0, 7)).filter((m, i, l) => l.indexOf(m) === i);
  const atual = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).format(new Date());
  if (mes && /^\d{4}-\d{2}$/.test(mes) && mes !== atual) {
    const [rows, cfg] = await Promise.all([
      sb('meta_mensal?select=*&mes=eq.' + mes + '-01&order=rotulo'),
      sb('configuracoes?select=valor&chave=eq.cambio_eur'),
    ]);
    let cambio = null; try { cambio = cfg[0] ? JSON.parse(cfg[0].valor) : null; } catch {}
    const contas = rows.map((r) => ({ cliente_id: r.cliente_id, rotulo: r.rotulo, conta_id: r.conta_id, conta_nome: r.conta_nome, moeda: r.moeda, status_conta: null, gasto_hoje: null, gasto_ontem: null, gasto_7d: null, gasto_mes: r.gasto, campanhas_ativas: null, campanhas_sem_entrega: null, observacao: r.obs, coletado_em: r.base_em, alcance_mes: r.alcance, impressoes_mes: r.impressoes, cpm_mes: r.cpm, cliques_link_mes: r.cliques_link, ctr_mes: r.ctr, conversas_mes: r.conversas, leads_mes: r.leads, compras_mes: r.compras, valor_compras_mes: r.valor_compras, objetivos: r.objetivos }));
    return { contas, cambio_eur: cambio, mes, fechado: true, meses, atual };
  }
  // fotografia do Meta Ads gravada 4x por dia pela tarefa agendada; gasto de anúncio é verba do cliente, a equipe pode ver
  const desde = new Date(Date.now() - 3 * 864e5).toISOString();
  const [contas, cfg] = await Promise.all([
    sb('meta_ultimo?select=cliente_id,rotulo,conta_id,conta_nome,moeda,status_conta,gasto_hoje,gasto_ontem,gasto_7d,gasto_mes,campanhas_ativas,campanhas_sem_entrega,observacao,coletado_em,alcance_mes,impressoes_mes,cpm_mes,cliques_link_mes,ctr_mes,conversas_mes,leads_mes,compras_mes,valor_compras_mes,objetivos&coletado_em=gte.' + encodeURIComponent(desde) + '&order=rotulo'),
    sb('configuracoes?select=valor&chave=eq.cambio_eur'),
  ]);
  let cambio = null; try { cambio = cfg[0] ? JSON.parse(cfg[0].valor) : null; } catch {}
  return { contas, cambio_eur: cambio, mes: atual, fechado: false, meses, atual };
}

async function carregarPastaCliente(id, papel) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ''))) throw Object.assign(new Error('cliente inválido'), { status: 400 });
  const [processos, diario, grupos, portal, marcos] = await Promise.all([
    sb('processos?select=slug,titulo,resumo,conteudo,area,tipo,updated_at&ativo=eq.true&cliente_id=eq.' + id + '&order=titulo'),
    sb('diario?select=dia,tipo,resumo,quem&cliente_id=eq.' + id + '&order=dia.desc,created_at.desc&limit=15'),
    sb('rpc/gst_grupo_oferta_resumo', { method: 'POST', body: { p_cliente: id } }).catch(() => []),
    sb('portal_acessos?select=codigo,acessos,ultimo_acesso&ativo=eq.true&cliente_id=eq.' + id).catch(() => []),
    sb('portal_marcos?select=id,dia,titulo,descricao&visivel=eq.true&cliente_id=eq.' + id + '&order=dia.desc,created_at.desc&limit=8').catch(() => []),
  ]);
  const fin = (d) => d.tipo === 'financeiro' || /R\$\s?\d|mensalidade|faturamento|receita|lucro|comiss/i.test(d.resumo || '');
  return { processos, diario: papel === 'admin' ? diario : diario.filter((d) => !fin(d)), grupos: grupos || [], portal: (portal || [])[0] || null, marcos: marcos || [] };
}

// ---------- portal do cliente ----------
async function criarPortal(b) {
  const cliente = idOuNulo(b.cliente_id);
  if (!cliente) throw Object.assign(new Error('Cliente inválido'), { status: 400 });
  const ja = await sb('portal_acessos?select=codigo&ativo=eq.true&cliente_id=eq.' + cliente);
  if (ja && ja[0]) return { codigo: ja[0].codigo };
  const codigo = crypto.randomBytes(9).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 12).padEnd(12, 'x');
  await sb('portal_acessos', { method: 'POST', body: { codigo, cliente_id: cliente }, prefer: 'return=minimal' });
  return { codigo };
}
async function carregarPortais() {
  const [lista, clientes] = await Promise.all([
    sb('rpc/gst_portais_resumo', { method: 'POST', body: {} }),
    sb('clientes?select=id,nome&status=eq.ativo&order=nome'),
  ]);
  const com = new Set((lista || []).map((x) => x.cliente_id));
  return { portais: lista || [], sem_portal: (clientes || []).filter((c) => !com.has(c.id)) };
}
async function excluirPortal(b) {
  const cliente = idOuNulo(b.cliente_id);
  if (!cliente) throw Object.assign(new Error('Cliente inválido'), { status: 400 });
  // desativa o link (o cliente deixa de abrir); os números ficam guardados e o portal pode ser recriado
  await sb('portal_acessos?ativo=eq.true&cliente_id=eq.' + cliente, { method: 'PATCH', body: { ativo: false }, prefer: 'return=minimal' });
  return {};
}
async function registrarMarco(b) {
  const cliente = idOuNulo(b.cliente_id);
  const titulo = texto(b.titulo, 140);
  if (!cliente || !titulo) throw Object.assign(new Error('Escreva o que foi entregue'), { status: 400 });
  await sb('portal_marcos', { method: 'POST', body: { cliente_id: cliente, titulo, descricao: texto(b.descricao, 400) || null }, prefer: 'return=minimal' });
  return {};
}
async function ocultarMarco(b) {
  const id = idOuNulo(b.id);
  if (!id) throw Object.assign(new Error('Entrega inválida'), { status: 400 });
  await sb('portal_marcos?id=eq.' + id, { method: 'PATCH', body: { visivel: false }, prefer: 'return=minimal' });
  return {};
}

// Comentário estratégico + plano de ação de cada indicador do portal (portal_comentarios)
const COLS_COMENT = 'id,indicador,rotulo,periodo,ref_inicio,ref_fim,valor,comentario,plano_acao,origem,atualizado_em,atualizado_por';
const erro400 = (m) => Object.assign(new Error(m), { status: 400 });
async function carregarComentarios(id) {
  const cliente = idOuNulo(id);
  if (!cliente) throw erro400('Cliente inválido');
  const [comentarios, [ac], [cli]] = await Promise.all([
    sb(`portal_comentarios?select=${COLS_COMENT}&excluido_em=is.null&cliente_id=eq.${cliente}&order=ref_fim.desc,rotulo&limit=1000`),
    sb(`portal_acessos?select=comentarios_ia&ativo=is.true&cliente_id=eq.${cliente}&limit=1`), sb(`clientes?select=verba_mensal,verba_tipo&id=eq.${cliente}`)]);
  return { comentarios, ia: !!(ac && ac.comentarios_ia), verba_mensal: cli ? cli.verba_mensal : null, verba_tipo: cli ? cli.verba_tipo : null };
}
// a IA escreve o período que está na tela (não mexe no que a equipe escreveu)
async function comentariosIA(b) {
  const cliente = idOuNulo(b.cliente_id), periodo = texto(b.periodo, 12);
  if (!cliente || !/^(\d{4}-\d{2}|ultimos_\d{1,3})$/.test(periodo)) throw erro400('Período inválido');
  const r = (await gerarComentarios({ cliente, periodos: [periodo], forcar: true })).periodos[0];
  if (!r) throw erro400('Este período ainda não tem os números dos anúncios.');
  if (r.erro) { console.error('comentários IA:', r.erro); throw Object.assign(new Error('A IA não conseguiu escrever agora: ' + r.erro), { status: 502 }); }
  return { ...r, ...(await carregarComentarios(cliente)) };
}
async function configurarComentarios(b) {
  const cliente = idOuNulo(b.cliente_id), v = b.verba_mensal === '' || b.verba_mensal == null ? null : Number(b.verba_mensal);
  if (!cliente || (v !== null && !(v >= 0 && v < 1e6))) throw erro400('Verba inválida');
  await sb(`clientes?id=eq.${cliente}`, { method: 'PATCH', body: { verba_mensal: v, ...(b.verba_mudou ? { verba_tipo: 'combinada' } : {}) } });
  await sb(`portal_acessos?cliente_id=eq.${cliente}`, { method: 'PATCH', body: { comentarios_ia: !!b.ia } });
  return {};
}
async function salvarComentario(b, quem) {
  const cliente = idOuNulo(b.cliente_id);
  if (!cliente) throw erro400('Cliente inválido');
  const corpo = { comentario: texto(b.comentario, 1500) || null, plano_acao: texto(b.plano_acao, 1500) || null, origem: 'equipe', atualizado_em: new Date().toISOString(), atualizado_por: quem };
  if (!corpo.comentario && !corpo.plano_acao) throw erro400('Escreva o comentário ou o plano de ação');
  if (b.id) {
    const id = idOuNulo(b.id);
    const r = id ? await sb(`portal_comentarios?id=eq.${id}&cliente_id=eq.${cliente}&excluido_em=is.null&select=${COLS_COMENT}`, { method: 'PATCH', body: corpo, prefer: 'return=representation' }) : [];
    if (!r[0]) throw Object.assign(new Error('Comentário não encontrado'), { status: 404 });
    return { comentario: r[0] };
  }
  const indicador = texto(b.indicador, 60), rotulo = texto(b.rotulo, 120), periodo = texto(b.periodo, 12);
  if (!/^[a-z0-9_]{2,60}$/.test(indicador) || !rotulo) throw erro400('Indicador inválido');
  let ini, fim;
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(periodo)) { // mês: a referência é sempre o mês inteiro
    ini = periodo + '-01';
    fim = new Date(Date.UTC(+periodo.slice(0, 4), +periodo.slice(5), 0)).toISOString().slice(0, 10);
  } else if (/^ultimos_\d{1,3}$/.test(periodo)) { // período móvel: guarda a janela que estava na tela
    const dia = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && !isNaN(Date.parse(v)) ? v : null;
    ini = dia(b.inicio); fim = dia(b.fim);
    if (!ini || !fim || ini > fim) throw erro400('Período inválido');
  } else throw erro400('Período inválido');
  const ja = await sb(`portal_comentarios?select=id&excluido_em=is.null&cliente_id=eq.${cliente}&indicador=eq.${indicador}&periodo=eq.${periodo}&ref_fim=eq.${fim}`);
  if (ja[0]) throw Object.assign(new Error('Este indicador já tem comentário neste período. Atualize a tela e edite o que existe.'), { status: 409 });
  const r = await sb('portal_comentarios?select=' + COLS_COMENT, { method: 'POST', prefer: 'return=representation', body: { ...corpo, cliente_id: cliente, indicador, rotulo, periodo, ref_inicio: ini, ref_fim: fim, valor: texto(b.valor, 60) || null, criado_por: quem } });
  return { comentario: r[0] };
}
async function excluirComentario(b, quem) {
  const cliente = idOuNulo(b.cliente_id), id = idOuNulo(b.id);
  if (!cliente || !id) throw erro400('Comentário inválido');
  // some do portal na hora; o texto fica guardado no banco
  const r = await sb(`portal_comentarios?id=eq.${id}&cliente_id=eq.${cliente}&excluido_em=is.null&select=id`, { method: 'PATCH', prefer: 'return=representation', body: { excluido_em: new Date().toISOString(), atualizado_por: quem } });
  if (!r[0]) throw Object.assign(new Error('Comentário não encontrado'), { status: 404 });
  return {};
}

async function carregarDiario(papel) {
  const desde = new Date(Date.now() - 180 * 864e5).toISOString().slice(0, 10);
  const diario = await sb('diario?select=id,dia,cliente_id,tipo,resumo,quem,fonte,referencia,created_at&dia=gte.' + desde + '&order=dia.desc,created_at.desc&limit=1500');
  // equipe não vê registros financeiros nem valores em reais
  return { diario: papel === 'admin' ? diario : diario.filter((d) => d.tipo !== 'financeiro' && !/R\$\s?\d|\bmensalidade|\bfaturamento|\breceita|\blucro|\bcomiss/i.test(d.resumo || '')) };
}

async function registrarOferta(b) {
  const cliente = idOuNulo(b.cliente_id);
  if (!cliente) throw Object.assign(new Error('Escolha o cliente'), { status: 400 });
  const id = await sb('rpc/gst_registrar_oferta', {
    method: 'POST',
    body: { p_cliente_id: cliente, p_descricao: texto(b.descricao) || null, p_origem: 'manual', p_origem_referencia: 'painel escritório' },
  });
  return { oferta_id: id };
}

async function atualizarTarefa(b) {
  const id = idOuNulo(b.id);
  if (!id) throw Object.assign(new Error('Tarefa inválida'), { status: 400 });
  const mudar = {};
  if (b.status !== undefined) {
    if (!STATUS.includes(b.status)) throw Object.assign(new Error('Status inválido'), { status: 400 });
    mudar.status = b.status;
  }
  if (b.responsavel_id !== undefined) mudar.responsavel_id = idOuNulo(b.responsavel_id);
  if (b.prazo !== undefined) mudar.prazo = b.prazo ? new Date(b.prazo).toISOString() : null;
  if (b.prioridade !== undefined && PRIORIDADES.includes(b.prioridade)) mudar.prioridade = b.prioridade;
  if (b.bloqueio !== undefined) mudar.bloqueio = texto(b.bloqueio, 500) || null;
  if (b.titulo !== undefined && texto(b.titulo, 300)) mudar.titulo = texto(b.titulo, 300);
  if (b.descricao !== undefined) mudar.descricao = texto(b.descricao) || null;
  // sem responsável ou prazo a tarefa volta para triagem
  if ((mudar.responsavel_id === null || mudar.prazo === null) && !['triagem', 'cancelada'].includes(mudar.status)) {
    mudar.status = 'triagem';
  }
  mudar.alterado_por = idOuNulo(b.ator_id);
  const r = await sb('tarefas?id=eq.' + id, { method: 'PATCH', body: mudar, prefer: 'return=representation' });
  return { tarefa: r && r[0] };
}

async function criarTarefa(b) {
  const cliente = idOuNulo(b.cliente_id);
  const titulo = texto(b.titulo, 300);
  if (!cliente || !titulo) throw Object.assign(new Error('Informe cliente e título'), { status: 400 });
  const responsavel = idOuNulo(b.responsavel_id);
  const prazo = b.prazo ? new Date(b.prazo).toISOString() : null;
  const nova = {
    cliente_id: cliente,
    titulo,
    descricao: texto(b.descricao) || null,
    area: AREAS.includes(b.area) ? b.area : null,
    responsavel_id: responsavel,
    prazo,
    prioridade: PRIORIDADES.includes(b.prioridade) ? b.prioridade : 'normal',
    status: responsavel && prazo ? 'a_fazer' : 'triagem',
    origem: 'manual',
    origem_referencia: 'painel escritório',
    pedido_original: texto(b.descricao) || titulo,
    alterado_por: idOuNulo(b.ator_id),
  };
  const r = await sb('tarefas', { method: 'POST', body: nova, prefer: 'return=representation' });
  return { tarefa: r && r[0] };
}

// ---------- financeiro ----------
// Regra da sociedade: nos clientes do Dimas, o design sai antes da divisão 50/50;
// tráfego e social saem só da metade da GST (Oscar).
const n2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
// ---------- CRM (só admin): contatos das reuniões + leads da campanha ----------
const CRM_ESTAGIOS = ['cliente', 'mentorado_vtd', 'enviar_proposta', 'proposta_enviada', 'aguardando_retorno', 'diagnostico', 'parceiro', 'perdido'];
const CRM_CAMPOS = ['nome', 'empresa', 'telefone', 'cidade', 'origem', 'estagio', 'cliente_id', 'responsavel', 'proxima_acao', 'prazo', 'observacoes', 'investigar', 'link_reuniao'];
async function carregarCrm() {
  const [contatos, leads] = await Promise.all([
    sb('crm_contatos?select=*&order=ultima_reuniao.desc.nullslast&limit=1000'),
    sb('prospects?select=id,nome,mercado,cidade,lojas,faturamento,status,reuniao_em,resumo,telefone,created_at,followups&order=created_at.desc&limit=300').catch(() => []),
  ]);
  return { contatos, leads };
}
async function salvarCrm(b) {
  const dados = {};
  for (const k of CRM_CAMPOS) if (k in b) dados[k] = b[k] === '' ? null : b[k];
  if (dados.estagio && !CRM_ESTAGIOS.includes(dados.estagio)) throw Object.assign(new Error('Estágio inválido'), { status: 400 });
  if (b.id) {
    const r = await sb(`crm_contatos?id=eq.${encodeURIComponent(b.id)}`, { method: 'PATCH', body: dados, prefer: 'return=representation' });
    return { contato: r[0] };
  }
  if (!dados.nome) throw Object.assign(new Error('Informe o nome'), { status: 400 });
  const r = await sb('crm_contatos', { method: 'POST', body: { origem: 'manual', estagio: 'diagnostico', ...dados }, prefer: 'return=representation' });
  return { contato: r[0] };
}

async function carregarDre() {
  const [soc, fech, desp, fixos] = await Promise.all([
    sb('dre_sociedade?select=mes,programa,mentorado,empresa,receita,nf,design,lucro,importado_em&order=mes,programa,empresa&limit=3000'),
    sb('fechamentos_mensais?select=mes,cliente_nome,socio,servico,receita,custo_design,custo_trafego,custo_social,lucro_oscar,projecao&order=mes,cliente_nome&limit=2000'),
    sb('despesas_mensais?select=mes,descricao,tipo,valor&order=mes&limit=500'),
    sb('custos_fixos?select=id,descricao,categoria,tipo,valor&ativo=eq.true&order=descricao'),
  ]);
  const [equipe, resps, ativos] = await Promise.all([
    sb('equipe?select=id,nome,funcao,custo_por_cliente,custo_fixo_mensal,custo_obs&ativo=eq.true&order=nome'),
    sb('cliente_responsaveis?select=cliente_id,equipe_id,area'),
    sb('clientes?select=id,socio&status=not.in.(pausado,encerrado,interno)'),
  ]);
  const ids = new Set(ativos.map((c) => c.id));
  const time = equipe.map((p) => {
    const cl = new Set(resps.filter((r) => r.equipe_id === p.id && ids.has(r.cliente_id)).map((r) => r.cliente_id));
    const areas = [...new Set(resps.filter((r) => r.equipe_id === p.id).map((r) => r.area))];
    const fixo = Number(p.custo_fixo_mensal) || 0, porCli = Number(p.custo_por_cliente) || 0;
    return { nome: p.nome, funcao: p.funcao, regra: p.custo_obs, clientes: cl.size, areas, fixo, por_cliente: porCli, total: fixo || porCli * cl.size };
  }).filter((p) => p.total > 0 || p.clientes);
  return { sociedade: soc, fechamentos: fech, despesas: desp, fixos, time };
}

async function carregarFinanceiro() {
  const [clientes, equipe, responsaveis, fixos] = await Promise.all([
    sb('clientes?select=id,nome,socio,tier,mensalidade,custo_design,custo_trafego,custo_social&status=not.in.(pausado,encerrado,interno)&order=nome'),
    sb('equipe?select=id,nome,funcao,ativo,custo_por_cliente,custo_fixo_mensal,custo_obs&ativo=eq.true&order=nome'),
    sb('cliente_responsaveis?select=cliente_id,equipe_id,area'),
    sb('custos_fixos?select=id,descricao,categoria,tipo,valor&ativo=eq.true&order=descricao'),
  ]);
  const [fech, desp] = await Promise.all([
    sb('fechamentos_mensais?select=mes,cliente_nome,cliente_id,socio,servico,receita,custo_design,custo_trafego,custo_social,lucro_oscar,projecao&order=mes,cliente_nome&limit=2000'),
    sb('despesas_mensais?select=mes,descricao,tipo,valor&order=mes&limit=500'),
  ]);
  const pessoa = Object.fromEntries(equipe.map((p) => [p.id, p]));
  const clientesDe = {};
  const ativosIds = new Set(clientes.map((c) => c.id));
  for (const r of responsaveis) if (ativosIds.has(r.cliente_id)) (clientesDe[r.equipe_id] = clientesDe[r.equipe_id] || new Set()).add(r.cliente_id);

  const porArea = {}, porPessoa = {};
  for (const p of equipe) porPessoa[p.id] = { id: p.id, nome: p.nome, custo: 0, clientes: (clientesDe[p.id] || new Set()).size, areas: {}, regra: p.custo_obs || null, custo_por_cliente: p.custo_por_cliente, custo_fixo_mensal: p.custo_fixo_mensal, sem_valor: p.custo_por_cliente == null && p.custo_fixo_mensal == null };
  // custo fixo da pessoa sem nenhum cliente cadastrado entra inteiro
  for (const p of equipe) if (Number(p.custo_fixo_mensal) > 0 && !porPessoa[p.id].clientes) { porPessoa[p.id].custo += Number(p.custo_fixo_mensal); porArea.outros = (porArea.outros || 0) + Number(p.custo_fixo_mensal); }

  const linhas = clientes.map((c) => {
    const M = Number(c.mensalidade) || 0;
    const custos = { design: 0, outros: 0 }, contados = new Set(), det = [];
    // custo real do cliente (planilha de fechamento) substitui a regra por pessoa em design/social/tráfego
    const real = c.custo_design != null || c.custo_trafego != null || c.custo_social != null;
    const AREAS_REAIS = { design: c.custo_design, social_media: c.custo_social, trafego: c.custo_trafego };
    const resps = responsaveis.filter((x) => x.cliente_id === c.id);
    if (real) {
      for (const [area, val] of Object.entries(AREAS_REAIS)) {
        const v = Number(val) || 0;
        if (!v) continue;
        const r = resps.find((x) => x.area === area);
        const p = r && pessoa[r.equipe_id];
        if (area === 'design') custos.design += v; else custos.outros += v;
        porArea[area] = (porArea[area] || 0) + v;
        if (p) { porPessoa[p.id].custo += v; porPessoa[p.id].areas[area] = (porPessoa[p.id].areas[area] || 0) + 1; contados.add(p.id + area); }
        det.push({ pessoa: p ? p.nome : 'sem responsável', area, valor: n2(v) });
      }
    }
    for (const r of resps) {
      const p = pessoa[r.equipe_id];
      if (real && AREAS_REAIS.hasOwnProperty(r.area) && AREAS_REAIS[r.area] != null) continue;
      if (!p || contados.has(p.id)) continue;
      contados.add(p.id);
      let v = 0;
      if (Number(p.custo_fixo_mensal) > 0) v = Number(p.custo_fixo_mensal) / (clientesDe[p.id].size || 1);
      else v = Number(p.custo_por_cliente) || 0;
      if (r.area === 'design') custos.design += v; else custos.outros += v;
      porArea[r.area] = (porArea[r.area] || 0) + v;
      porPessoa[p.id].custo += v;
      porPessoa[p.id].areas[r.area] = (porPessoa[p.id].areas[r.area] || 0) + 1;
      det.push({ pessoa: p.nome, area: r.area, valor: n2(v) });
    }
    const custoEquipe = custos.design + custos.outros;
    const repasse = c.socio === 'dimas' ? Math.max(0, (M - custos.design) / 2) : 0;
    const receitaGst = M - repasse;
    return { id: c.id, nome: c.nome, socio: c.socio, tier: c.tier, mensalidade: c.mensalidade == null ? null : n2(M), repasse_dimas: n2(repasse), receita_gst: n2(receitaGst), custo_equipe: n2(custoEquipe), lucro: c.mensalidade == null ? null : n2(receitaGst - custoEquipe), detalhe: det };
  });

  const soma = (k) => n2(linhas.reduce((a, l) => a + (Number(l[k]) || 0), 0));
  const receitaBruta = soma('mensalidade');
  const fixosCalc = fixos.map((f) => ({ ...f, total: n2(f.tipo === 'percentual_receita' ? receitaBruta * Number(f.valor) / 100 : Number(f.valor)) }));
  const totalFixos = n2(fixosCalc.reduce((a, f) => a + f.total, 0));
  const custoEquipeTotal = n2(Object.values(porPessoa).reduce((a, p) => a + p.custo, 0));
  const receitaGst = soma('receita_gst');
  const lucro = n2(receitaGst - custoEquipeTotal - totalFixos);
  const cat = {};
  for (const f of fixosCalc) cat[f.categoria] = n2((cat[f.categoria] || 0) + f.total);
  const meses = {};
  for (const f of fech) {
    const m = (meses[f.mes] = meses[f.mes] || { mes: f.mes, projecao: false, receita: 0, receita_oscar: 0, receita_dimas: 0, design: 0, trafego: 0, social: 0, resultado: 0, clientes: 0, despesas: 0, linhas: [] });
    const R = Number(f.receita) || 0;
    m.projecao = m.projecao || f.projecao;
    m.receita += R; if (f.socio === 'dimas') m.receita_dimas += R; else m.receita_oscar += R;
    m.design += Number(f.custo_design) || 0; m.trafego += Number(f.custo_trafego) || 0; m.social += Number(f.custo_social) || 0;
    m.resultado += Number(f.lucro_oscar) || 0;
    if (R > 0) m.clientes += 1;
    m.linhas.push({ nome: f.cliente_nome, socio: f.socio, servico: f.servico, receita: f.receita, design: f.custo_design, trafego: f.custo_trafego, social: f.custo_social, lucro: f.lucro_oscar });
  }
  const despMes = {};
  for (const d of desp) { (despMes[d.mes] = despMes[d.mes] || []).push(d); if (meses[d.mes]) meses[d.mes].despesas += Number(d.valor) || 0; }
  const historico = Object.values(meses).sort((a, b) => a.mes.localeCompare(b.mes)).map((m) => ({
    ...m, receita: n2(m.receita), receita_oscar: n2(m.receita_oscar), receita_dimas: n2(m.receita_dimas), design: n2(m.design), trafego: n2(m.trafego), social: n2(m.social),
    resultado: n2(m.resultado), despesas: n2(m.despesas), despesas_lista: despMes[m.mes] || [],
    resultado_final: despMes[m.mes] ? n2(m.resultado - m.despesas) : null,
    margem: m.receita ? Math.round((m.resultado / m.receita) * 1000) / 10 : 0,
    linhas: m.linhas.sort((a, b) => (Number(b.lucro) || 0) - (Number(a.lucro) || 0)),
  }));
  return {
    historico,
    resumo: {
      receita_bruta: receitaBruta, repasse_dimas: soma('repasse_dimas'), receita_gst: receitaGst,
      custo_equipe: custoEquipeTotal, custos_fixos: totalFixos, custo_total: n2(custoEquipeTotal + totalFixos),
      lucro, margem: receitaGst ? Math.round((lucro / receitaGst) * 1000) / 10 : 0,
      clientes_com_valor: linhas.filter((l) => l.mensalidade != null).length, clientes_total: linhas.length,
      custo_sem_mensalidade: n2(linhas.filter((l) => l.mensalidade == null).reduce((a, l) => a + l.custo_equipe, 0)),
    },
    por_area: Object.entries(porArea).map(([area, v]) => ({ area, valor: n2(v) })).sort((a, b) => b.valor - a.valor),
    por_pessoa: Object.values(porPessoa).map((p) => ({ ...p, custo: n2(p.custo) })).sort((a, b) => b.custo - a.custo),
    fixos: fixosCalc, fixos_por_categoria: cat,
    clientes: linhas.sort((a, b) => (a.lucro == null) - (b.lucro == null) || (b.lucro ?? 0) - (a.lucro ?? 0) || a.nome.localeCompare(b.nome)),
  };
}
async function salvarMensalidade(b) {
  const id = idOuNulo(b.cliente_id);
  if (!id) throw Object.assign(new Error('Cliente inválido'), { status: 400 });
  const v = b.mensalidade === '' || b.mensalidade == null ? null : Number(b.mensalidade);
  if (v != null && (!isFinite(v) || v < 0 || v > 1e6)) throw Object.assign(new Error('Valor inválido'), { status: 400 });
  await sb('clientes?id=eq.' + id, { method: 'PATCH', body: { mensalidade: v } });
  return {};
}
async function salvarCustoPessoa(b) {
  const id = idOuNulo(b.equipe_id);
  if (!id) throw Object.assign(new Error('Pessoa inválida'), { status: 400 });
  const num = (x) => (x === '' || x == null ? null : Number(x));
  const pc = num(b.custo_por_cliente), cf = num(b.custo_fixo_mensal);
  for (const v of [pc, cf]) if (v != null && (!isFinite(v) || v < 0 || v > 1e6)) throw Object.assign(new Error('Valor inválido'), { status: 400 });
  await sb('equipe?id=eq.' + id, { method: 'PATCH', body: { custo_por_cliente: pc, custo_fixo_mensal: cf, custo_obs: texto(b.custo_obs, 200) || null } });
  return {};
}
async function salvarCustoFixo(b) {
  const id = idOuNulo(b.id);
  if (b.remover && id) { await sb('custos_fixos?id=eq.' + id, { method: 'PATCH', body: { ativo: false } }); return {}; }
  const desc = texto(b.descricao, 120), v = Number(b.valor);
  if (!desc || !isFinite(v) || v < 0) throw Object.assign(new Error('Informe descrição e valor'), { status: 400 });
  const linha = { descricao: desc, categoria: texto(b.categoria, 40) || 'geral', tipo: b.tipo === 'percentual_receita' ? 'percentual_receita' : 'valor', valor: v };
  if (id) await sb('custos_fixos?id=eq.' + id, { method: 'PATCH', body: linha });
  else await sb('custos_fixos', { method: 'POST', body: linha });
  return {};
}

// ---------- WhatsApp (Uazapi) ----------
const segredoWhats = () => (process.env.UAZAPI_TOKEN ? crypto.createHash('sha256').update('gst-whatsapp:' + process.env.UAZAPI_TOKEN).digest('hex').slice(0, 40) : '');
async function uazapi(caminho, { method = 'GET', body } = {}) {
  const base = (process.env.UAZAPI_URL || '').replace(/\/+$/, '');
  if (!base || !process.env.UAZAPI_TOKEN) throw Object.assign(new Error('WhatsApp ainda não configurado na Vercel (UAZAPI_URL e UAZAPI_TOKEN).'), { status: 400 });
  const r = await fetch(base + caminho, { method, headers: { token: process.env.UAZAPI_TOKEN, 'Content-Type': 'application/json', Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { j = { texto: t.slice(0, 300) }; }
  if (!r.ok) throw Object.assign(new Error((j && (j.error || j.message)) || 'Uazapi respondeu ' + r.status), { status: 400 });
  return j;
}
async function whatsStatus() {
  if (!process.env.UAZAPI_URL || !process.env.UAZAPI_TOKEN) return { configurado: false, faltam: ['UAZAPI_URL', 'UAZAPI_TOKEN'].filter((k) => !process.env[k]) };
  const j = await uazapi('/instance/status');
  const inst = j.instance || j;
  const st = j.status || {};
  const conectado = Boolean(st.connected ?? st.loggedIn ?? (inst.status === 'connected'));
  let webhook = null;
  try { const w = await uazapi('/webhook'); const lista = Array.isArray(w) ? w : [w]; webhook = lista.some((x) => x && x.enabled !== false && String(x.url || '').includes('/api/whatsapp')); } catch {}
  const ultima = await sb('whatsapp_mensagens?select=recebida_em&order=recebida_em.desc&limit=1');
  return { configurado: true, conectado, estado: inst.status || null, numero: inst.owner || inst.phone || null, nome: inst.profileName || inst.name || null, webhook, ultima_mensagem: ultima[0] ? ultima[0].recebida_em : null };
}
async function whatsAtivar(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const url = 'https://' + host + '/api/whatsapp?s=' + segredoWhats();
  await uazapi('/webhook', { method: 'POST', body: { enabled: true, url, events: ['messages', 'connection'], excludeMessages: ['wasSentByApi'] } });
  return { ativado: true };
}

// ---------- login pelo WhatsApp ----------
function chaveFone(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
  if (d.length < 10) return null;
  return d.slice(0, 2) + d.slice(-8); // DDD + 8 últimos (ignora o 9 extra)
}
const hashCodigo = (c) => crypto.createHmac('sha256', SEGREDO()).update('codigo:' + c).digest('hex');
async function pessoaPeloFone(fone) {
  const k = chaveFone(fone); if (!k) return null;
  const ps = await sb('equipe?select=id,nome,whatsapp,acesso&ativo=eq.true&acesso=neq.nenhum&whatsapp=not.is.null');
  return ps.find((p) => chaveFone(p.whatsapp) === k) || null;
}
async function enviarCodigo(b) {
  const p = await pessoaPeloFone(b.telefone);
  if (p) {
    const desde = new Date(Date.now() - 15 * 60e3).toISOString();
    const recentes = await sb(`login_codigos?select=id&equipe_id=eq.${p.id}&created_at=gte.${desde}`);
    if (recentes.length >= 3) throw Object.assign(new Error('Muitos códigos pedidos. Espere alguns minutos e tente de novo.'), { status: 429 });
    const codigo = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    await sb('login_codigos', { method: 'POST', body: { equipe_id: p.id, codigo_hash: hashCodigo(codigo), expira_em: new Date(Date.now() + 10 * 60e3).toISOString() } });
    await uazapi('/send/text', { method: 'POST', body: { number: String(p.whatsapp).replace(/\D/g, ''), text: `🔐 Seu código de acesso ao Escritório GST: *${codigo}*\n\nVale por 10 minutos. Não passe esse código para ninguém.\n\n_Fiscal · GST_` } });
  } else {
    await new Promise((r) => setTimeout(r, 600));
  }
  return { mensagem: 'Se o número estiver cadastrado, o código chega no WhatsApp em instantes.' };
}
async function conferirCodigo(b) {
  const p = await pessoaPeloFone(b.telefone);
  const cod = String(b.codigo || '').replace(/\D/g, '');
  if (!p || cod.length !== 6) return null;
  const agora = new Date().toISOString();
  const cs = await sb(`login_codigos?select=id,codigo_hash,tentativas&equipe_id=eq.${p.id}&usado=eq.false&expira_em=gt.${agora}&order=created_at.desc&limit=1`);
  const c = cs[0];
  if (!c || c.tentativas >= 5) return null;
  const ok = crypto.timingSafeEqual(Buffer.from(c.codigo_hash), Buffer.from(hashCodigo(cod)));
  await sb('login_codigos?id=eq.' + c.id, { method: 'PATCH', body: ok ? { usado: true } : { tentativas: c.tentativas + 1 } });
  return ok ? p : null;
}

// ---------- fotos da equipe: pega a foto do perfil do WhatsApp (ou a pessoa sobe a sua) ----------
async function fotoDoWhatsapp(p, forcar = false) {
  if (!p || !p.whatsapp) return false;
  const ja = (await sb(`equipe_fotos?select=fonte,atualizado_em,tentado_em&equipe_id=eq.${p.id}`))[0];
  if (ja && ja.fonte === 'upload' && !forcar) return false; // foto escolhida pela pessoa vale mais
  const recente = (d) => d && Date.now() - Date.parse(d) < 7 * 864e5;
  if (!forcar && ja && (recente(ja.atualizado_em) || recente(ja.tentado_em))) return false;
  const numero = String(p.whatsapp).replace(/\D/g, '');
  let url = null;
  for (const tentativa of [() => uazapi('/chat/details', { method: 'POST', body: { number: numero, preview: false } }), () => uazapi('/chat/GetNameAndImageURL', { method: 'POST', body: { number: numero, preview: false } })]) {
    try {
      const j = await tentativa();
      url = j && (j.image || j.imageUrl || j.imgUrl || j.profilePicUrl || j.imagePreview || (j.chat && (j.chat.image || j.chat.imagePreview)));
      if (url) break;
    } catch {}
  }
  const marcar = (corpo) => sb('equipe_fotos?on_conflict=equipe_id', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: { equipe_id: p.id, ...corpo } });
  if (!url || !/^https:\/\//.test(url)) { await marcar({ tentado_em: new Date().toISOString(), fonte: (ja && ja.fonte) || 'whatsapp' }); return false; }
  const r = await fetch(url);
  const mime = (r.headers.get('content-type') || 'image/jpeg').split(';')[0];
  if (!r.ok || !/^image\//.test(mime)) { await marcar({ tentado_em: new Date().toISOString(), fonte: (ja && ja.fonte) || 'whatsapp' }); return false; }
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 1.5e6) return false;
  await marcar({ mime, dados: buf.toString('base64'), fonte: 'whatsapp', atualizado_em: new Date().toISOString(), tentado_em: new Date().toISOString() });
  return true;
}
const comPrazo = (prom, ms) => Promise.race([prom, new Promise((r) => setTimeout(() => r(null), ms))]);
async function fotosNoLogin(p) {
  // a própria foto sempre; se for admin, aproveita e busca de quem ainda não tem
  const tarefas = [fotoDoWhatsapp(p).catch(() => false)];
  if (p.acesso === 'admin') {
    const todos = await sb('equipe?select=id,nome,whatsapp,acesso&ativo=eq.true&whatsapp=not.is.null');
    const tem = new Set((await sb('equipe_fotos?select=equipe_id&dados=not.is.null')).map((f) => f.equipe_id));
    todos.filter((x) => x.id !== p.id && !tem.has(x.id)).slice(0, 12).forEach((x) => tarefas.push(fotoDoWhatsapp(x).catch(() => false)));
  }
  await comPrazo(Promise.allSettled(tarefas), 7000);
}
async function servirFoto(id, res) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ''))) return res.status(404).end();
  const f = (await sb(`equipe_fotos?select=mime,dados&equipe_id=eq.${id}&dados=not.is.null`))[0];
  if (!f) return res.status(404).end();
  res.setHeader('Content-Type', f.mime || 'image/jpeg');
  res.setHeader('Cache-Control', 'private, max-age=604800');
  return res.status(200).send(Buffer.from(f.dados, 'base64'));
}
// foto do Fiscal = foto de perfil do WhatsApp do escritório (guardada 7 dias em configuracoes)
async function servirFotoFiscal(res) {
  const c = (await sb('configuracoes?select=valor,updated_at&chave=eq.fiscal_foto'))[0];
  let f = null; try { f = c && JSON.parse(c.valor); } catch {}
  const velha = !c || Date.now() - Date.parse(c.updated_at) > 7 * 864e5;
  if (velha) {
    try {
      const j = await uazapi('/instance/status');
      const inst = j.instance || j;
      let url = inst.profilePicUrl || inst.profilePicture || inst.image || null;
      const dono = String(inst.owner || inst.phone || '').replace(/\D/g, '');
      if (!url && dono) {
        for (const cam of ['/chat/details', '/chat/GetNameAndImageURL']) {
          try { const d = await uazapi(cam, { method: 'POST', body: { number: dono, preview: false } }); url = d && (d.image || d.imageUrl || d.profilePicUrl || (d.chat && d.chat.image)); if (url) break; } catch {}
        }
      }
      if (url && /^https:\/\//.test(url)) {
        const r = await fetch(url); const mime = (r.headers.get('content-type') || 'image/jpeg').split(';')[0];
        if (r.ok && /^image\//.test(mime)) {
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length < 1.5e6) {
            f = { mime, dados: buf.toString('base64') };
            await sb('configuracoes?on_conflict=chave', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: { chave: 'fiscal_foto', valor: JSON.stringify(f), updated_at: new Date().toISOString() } });
          }
        }
      }
    } catch {}
  }
  if (!f || !f.dados) return res.status(404).end();
  res.setHeader('Content-Type', f.mime || 'image/jpeg');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  return res.status(200).send(Buffer.from(f.dados, 'base64'));
}
async function subirFoto(b, eu, papel) {
  const alvo = papel === 'admin' && b.equipe_id ? String(b.equipe_id) : eu && eu.id;
  if (!alvo) throw Object.assign(new Error('Entre com o seu WhatsApp para trocar a sua foto.'), { status: 400 });
  if (b.whatsapp) { // voltar para a foto do WhatsApp
    const p = (await sb(`equipe?select=id,nome,whatsapp&id=eq.${alvo}`))[0];
    const ok = await fotoDoWhatsapp(p, true);
    if (!ok) throw Object.assign(new Error('Não consegui pegar a foto do WhatsApp (pode estar visível só para contatos).'), { status: 400 });
    return { ok: true };
  }
  const m = String(b.dados || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw Object.assign(new Error('Imagem inválida'), { status: 400 });
  if (m[2].length > 700000) throw Object.assign(new Error('Imagem grande demais'), { status: 400 });
  await sb('equipe_fotos?on_conflict=equipe_id', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: { equipe_id: alvo, mime: m[1], dados: m[2], fonte: 'upload', atualizado_em: new Date().toISOString() } });
  return { ok: true };
}

async function lerCorpo(req) {
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { b = {}; } }
  return b && typeof b === 'object' ? b : {};
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  const acao = (req.query && req.query.acao) || '';
  try {
    if (!CHAVE() || !process.env.ESCRITORIO_SENHA) {
      return res.status(503).json({ ok: false, erro: 'Painel ainda não configurado na Vercel (variáveis de ambiente).' });
    }

    if (acao === 'codigo' && req.method === 'POST') return res.json({ ok: true, ...(await enviarCodigo(await lerCorpo(req))) });
    if (acao === 'login' && req.method === 'POST') {
      const b = await lerCorpo(req);
      let papelNovo = null, uid = '';
      if (b.telefone) {
        const p = await conferirCodigo(b);
        if (p) { papelNovo = p.acesso === 'admin' ? 'admin' : 'equipe'; uid = p.id; await fotosNoLogin(p).catch(() => {}); }
      } else papelNovo = papelDaSenha(b.senha);
      if (!papelNovo) {
        await new Promise((r) => setTimeout(r, 800));
        return res.status(401).json({ ok: false, erro: b.telefone ? 'Código incorreto ou vencido' : 'Senha incorreta' });
      }
      res.setHeader('Set-Cookie', `${COOKIE}=${criarToken(papelNovo, uid)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${DIAS_SESSAO * 86400}`);
      return res.json({ ok: true, papel: papelNovo });
    }
    if (acao === 'logout') {
      res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
      return res.json({ ok: true });
    }

    const sess = lerToken(lerCookie(req));
    if (!sess) return res.status(401).json({ ok: false, erro: 'Faça login' });
    let papel = sess.papel, eu = null;
    if (sess.uid) { // confere a cada acesso: pessoa desativada perde o acesso na hora
      const r = await sb(`equipe?select=id,nome,acesso&id=eq.${sess.uid}&ativo=eq.true&acesso=neq.nenhum`);
      if (!r[0]) { res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`); return res.status(401).json({ ok: false, erro: 'Acesso encerrado' }); }
      eu = { id: r[0].id, nome: r[0].nome };
      papel = r[0].acesso === 'admin' ? 'admin' : 'equipe';
    }
    if (papel !== 'admin' && SO_ADMIN.has(acao)) return res.status(403).json({ ok: false, erro: 'Sem acesso a essa área' });

    if (acao === 'dados' && req.method === 'GET') return res.json({ ok: true, papel, eu, ...(await carregarDados(papel)) });
    if (acao === 'painel' && req.method === 'GET') return res.json({ ok: true, ...(await sb('rpc/gst_painel', { method: 'POST', body: {} })) });
    if (acao === 'foto' && req.method === 'GET') return servirFoto(req.query.id, res);
    if (acao === 'foto_fiscal' && req.method === 'GET') return servirFotoFiscal(res);
    if (acao === 'foto' && req.method === 'POST') return res.json(await subirFoto(await lerCorpo(req), eu, papel));
    if (acao === 'pasta_cliente' && req.method === 'GET') return res.json({ ok: true, ...(await carregarPastaCliente(req.query.id, papel)) });
    if (acao === 'anuncios' && req.method === 'GET') return res.json({ ok: true, ...(await carregarAnuncios(req.query.mes)) });
    if (acao === 'diario' && req.method === 'GET') return res.json({ ok: true, ...(await carregarDiario(papel)) });
    if (acao === 'whatsapp' && req.method === 'GET') return res.json({ ok: true, ...(await whatsStatus()) });
    if (acao === 'financeiro' && req.method === 'GET') return res.json({ ok: true, ...(await carregarFinanceiro()) });
    if (acao === 'dre' && req.method === 'GET') return res.json({ ok: true, ...(await carregarDre()) });
    if (acao === 'crm' && req.method === 'GET') return res.json({ ok: true, ...(await carregarCrm()) });
    if (acao === 'portais' && req.method === 'GET') return res.json({ ok: true, ...(await carregarPortais()) });
    if (acao === 'portal_comentarios' && req.method === 'GET') return res.json({ ok: true, ...(await carregarComentarios(req.query.id)) });
    if (acao === 'raiox' && req.method === 'GET') return res.json({ ok: true, ...(await raiox.painel()) });
    if (acao === 'agentes' && req.method === 'GET') {
      const desde = new Date(Date.now() - 7 * 864e5).toISOString();
      const [st, mural] = await Promise.all([
        sb('rpc/gst_agentes_status', { method: 'POST', body: {} }),
        sb(`agentes_mural?select=id,criado_em,de,para,cliente_id,situacao,texto,avaliacao,avaliado_por&criado_em=gte.${desde}&order=criado_em.desc,id.desc&limit=80`).catch(() => []),
      ]);
      return res.json({ ok: true, ...st, mural });
    }
    if (acao === 'mural' && req.method === 'POST') {
      const b = await lerCorpo(req); const id = parseInt(b.id, 10);
      if (!id) return res.status(400).json({ ok: false, erro: 'Item inválido' });
      const corpo = {};
      if (b.nota === 1 || b.nota === -1 || b.nota === 0) Object.assign(corpo, { avaliacao: b.nota || null, avaliado_por: eu ? eu.nome : 'admin', avaliado_em: new Date().toISOString() });
      if (b.resolvido === true) corpo.situacao = 'resolvido';
      if (!Object.keys(corpo).length) return res.status(400).json({ ok: false, erro: 'Nada para salvar' });
      await sb('agentes_mural?id=eq.' + id, { method: 'PATCH', prefer: 'return=minimal', body: corpo });
      return res.json({ ok: true });
    }
    if (req.method !== 'POST') return res.status(405).json({ ok: false });
    const b = await lerCorpo(req);
    if (eu) b.ator_id = eu.id; // quem está logado assina a mudança
    if (acao === 'whatsapp_ativar') return res.json({ ok: true, ...(await whatsAtivar(req)) });
    if (acao === 'oferta') return res.json({ ok: true, ...(await registrarOferta(b)) });
    if (acao === 'portal_criar') return res.json({ ok: true, ...(await criarPortal(b)) });
    if (acao === 'portal_excluir') return res.json({ ok: true, ...(await excluirPortal(b)) });
    if (acao === 'portal_marco') return res.json({ ok: true, ...(await registrarMarco(b)) });
    if (acao === 'portal_marco_ocultar') return res.json({ ok: true, ...(await ocultarMarco(b)) });
    if (acao === 'portal_comentarios_ia') return res.json({ ok: true, ...(await comentariosIA(b)) });
    if (acao === 'portal_comentarios_config') return res.json({ ok: true, ...(await configurarComentarios(b)) });
    if (acao.startsWith('raiox_')) {
      const quem = eu ? eu.nome : papel, f = { raiox_acao: raiox.salvarAcao, raiox_decidir: raiox.decidir, raiox_execucao: raiox.execucao, raiox_avaliar: raiox.avaliar, raiox_processar: raiox.reprocessar }[acao];
      if (f) return res.json({ ok: true, ...(await f(b, quem, papel === 'admin')) });
    }
    if (acao === 'portal_comentario') return res.json({ ok: true, ...(await salvarComentario(b, eu ? eu.nome : papel)) });
    if (acao === 'portal_comentario_excluir') return res.json({ ok: true, ...(await excluirComentario(b, eu ? eu.nome : papel)) });
    if (acao === 'tarefa') return res.json({ ok: true, ...(await atualizarTarefa(b)) });
    if (acao === 'nova') return res.json({ ok: true, ...(await criarTarefa(b)) });
    if (acao === 'mensalidade') return res.json({ ok: true, ...(await salvarMensalidade(b)) });
    if (acao === 'custo_pessoa') return res.json({ ok: true, ...(await salvarCustoPessoa(b)) });
    if (acao === 'custo_fixo') return res.json({ ok: true, ...(await salvarCustoFixo(b)) });
    if (acao === 'crm_salvar') return res.json({ ok: true, ...(await salvarCrm(b)) });
    return res.status(404).json({ ok: false, erro: 'Ação desconhecida' });
  } catch (e) {
    return res.status(e.status || 500).json({ ok: false, erro: e.message || 'Erro' });
  }
};
module.exports.config = { maxDuration: 300 };
