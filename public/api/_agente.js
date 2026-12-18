// Agente do Escritório GST no WhatsApp: responde ao Oscar e à Jéssica na hora.
// Usa a API da Anthropic (ANTHROPIC_API_KEY na Vercel) e o Supabase do escritório.
const crypto = require('crypto');
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://rybbojxebmmtfhbmnopm.supabase.co';
const CHAVE = () => process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';
const MODELO = process.env.AGENTE_MODELO || 'claude-sonnet-5-5';
const AREAS = ['design', 'social_media', 'trafego', 'automacao', 'video', 'gestao', 'comercial'];
const STATUS = ['triagem', 'a_fazer', 'em_andamento', 'aguardando_cliente', 'concluida', 'cancelada'];

async function sb(caminho, { method = 'GET', body, prefer } = {}) {
  const key = CHAVE();
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (!key.startsWith('sb_')) headers.Authorization = 'Bearer ' + key;
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(SUPABASE_URL + '/rest/v1/' + caminho, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  if (!r.ok) throw new Error((j && (j.message || j.hint)) || 'erro no banco');
  return j;
}
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const GENERICO = /\b(supermercados?|sup|mercado|super|atacadista|atacarejo|loja|de|da|do|e)\b/g;
function achar(lista, nome, campo = 'nome') {
  const q = norm(nome); if (!q) return { erro: 'nome vazio' };
  const exato = lista.filter((x) => norm(x[campo]) === q);
  if (exato.length === 1) return { item: exato[0] };
  const qq = q.replace(GENERICO, ' ').trim() || q;
  const parc = lista.filter((x) => { const n = norm(x[campo]); return n.includes(qq) || (n.replace(GENERICO, ' ').trim() && qq.includes(n.replace(GENERICO, ' ').trim())); });
  if (parc.length === 1) return { item: parc[0] };
  if (!parc.length) return { erro: `não achei "${nome}"` };
  return { erro: `"${nome}" é ambíguo: ${parc.map((x) => x[campo]).join(', ')}` };
}
const agoraSP = () => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'full', timeStyle: 'short' }).format(new Date());
const hojeSP = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const fmt = (p) => p ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(p)) : 'sem prazo';
function prazoISO(v) {
  if (!v) return null;
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(s + 'T18:00:00-03:00').toISOString();
  const d = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : s + '-03:00');
  return isNaN(d) ? null : d.toISOString();
}

async function base() {
  const [clientes, equipe] = await Promise.all([
    sb('clientes?select=id,nome,socio,status,tier,contato,pasta_drive,tipo_servico&order=nome'),
    sb('equipe?select=id,nome,funcao,whatsapp&ativo=eq.true&order=nome'),
  ]);
  return { clientes, equipe };
}
// Quem recebe a demanda comercial/financeira da loja: Lanna nos clientes do Venda Todo Dia; os demais, Comercial · Dimas
function regraComercial(B) {
  const vtd = B.clientes.filter((c) => /venda todo dia/i.test(c.tipo_servico || '') && !['pausado', 'encerrado'].includes(c.status)).map((c) => c.nome);
  const lanna = B.equipe.some((e) => /^lanna\b/i.test(e.nome));
  return lanna ? `Demanda comercial/financeira da loja (precificação, margem, mix, Mapa do Lucro, estoque, curva ABC, fornecedores, fluxo de caixa, relatórios do sistema) é área comercial: nos clientes do Venda Todo Dia (${vtd.join(', ')}) o responsável é "Lanna" (especialista comercial); nos demais, "Comercial · Dimas".` : 'Demanda comercial/financeira da loja vai para "Comercial · Dimas", área comercial.';
}
function proximoDiaUtil18h() {
  const d = new Date(Date.now() - 3 * 3600e3); // relógio de Brasília
  do { d.setUTCDate(d.getUTCDate() + 1); } while ([0, 6].includes(d.getUTCDay()));
  return new Date(d.toISOString().slice(0, 10) + 'T18:00:00-03:00').toISOString();
}
const PRA_MIM = /\b(pra|para|pr[oa]) mim\b|\bminha demanda\b|\bpra eu\b|\bpara eu\b|\bme (coloca|p[oõ]e|bota)\b/i;
function gestora(ctx) {
  if (ctx.admin) return true;
  const e = ctx.B.equipe.find((x) => x.id === ctx.quem.id) || ctx.quem;
  return /gest/i.test(e.funcao || '');
}
function areaPorTexto(t) {
  const x = norm(t);
  if (/\b(arte|artes|encarte|lamina|banner|card|layout|design|cartaz|panfleto|horario|horarios)\b/.test(x)) return 'design';
  if (/\b(video|videos|reels|edicao)\b/.test(x)) return 'video';
  if (/\b(anuncio|anuncios|campanha|campanhas|verba|impulsionar|trafego)\b/.test(x)) return 'trafego';
  if (/\b(publicar|publicacao|stories|story|legenda|instagram|google|postar|agendar)\b/.test(x)) return 'social_media';
  if (/\b(automacao|botconversa|chatbot|robo)\b/.test(x)) return 'automacao';
  return null;
}
function linhaTarefa(t, B) {
  const p = B.equipe.find((e) => e.id === t.responsavel_id);
  const c = B.clientes.find((x) => x.id === t.cliente_id);
  const atr = t.prazo && new Date(t.prazo) < new Date() ? ' ⚠️ATRASADA' : '';
  return `[${t.id.slice(0, 8)}] ${t.titulo} · ${c ? c.nome : '—'} · ${p ? p.nome : 'sem responsável'} · ${fmt(t.prazo)} · ${t.status}${t.bloqueio ? ' · travada: ' + t.bloqueio : ''}${atr}`;
}

const FERRAMENTAS = [
  { name: 'ver_cliente', description: 'Ficha de um cliente: sócio, plano, quem cuida de cada área, tarefas abertas e últimos registros do diário.', input_schema: { type: 'object', properties: { cliente: { type: 'string' } }, required: ['cliente'] } },
  { name: 'listar_tarefas', description: 'Lista tarefas abertas. Filtros opcionais: cliente, responsavel, so_atrasadas, so_hoje.', input_schema: { type: 'object', properties: { cliente: { type: 'string' }, responsavel: { type: 'string' }, so_atrasadas: { type: 'boolean' }, so_hoje: { type: 'boolean' } } } },
  { name: 'panorama', description: 'Números do escritório agora: atrasadas, triagem, para hoje, aguardando cliente, concluídas hoje, por pessoa.', input_schema: { type: 'object', properties: {} } },
  { name: 'criar_tarefa', description: 'Cria uma tarefa. prazo em ISO (AAAA-MM-DD ou AAAA-MM-DDTHH:MM, horário de Brasília). Sem responsável ou prazo, fica em triagem.', input_schema: { type: 'object', properties: { cliente: { type: 'string' }, titulo: { type: 'string' }, responsavel: { type: 'string' }, prazo: { type: 'string' }, area: { type: 'string', enum: AREAS }, prioridade: { type: 'string', enum: ['baixa', 'normal', 'alta', 'urgente'] }, descricao: { type: 'string' } }, required: ['cliente', 'titulo'] } },
  { name: 'atualizar_tarefa', description: 'Muda uma tarefa aberta: status, responsável, prazo, prioridade ou bloqueio ("" tira o bloqueio). Identifique pelo código interno [xxxxxxxx] que aparece nos resultados das ferramentas, ou por parte do título (+ cliente).', input_schema: { type: 'object', properties: { codigo: { type: 'string' }, titulo: { type: 'string' }, cliente: { type: 'string' }, status: { type: 'string', enum: STATUS }, responsavel: { type: 'string' }, prazo: { type: 'string' }, prioridade: { type: 'string', enum: ['baixa', 'normal', 'alta', 'urgente'] }, bloqueio: { type: 'string' } } } },
  { name: 'registrar_oferta', description: 'Registra que chegou oferta de um cliente: cria o encarte para o designer e deixa social e tráfego esperando a aprovação.', input_schema: { type: 'object', properties: { cliente: { type: 'string' }, detalhes: { type: 'string' } }, required: ['cliente'] } },
  { name: 'trocar_responsavel_cliente', description: 'Define quem cuida de uma área de um cliente (design, social_media, trafego, automacao, video, gestao). Substitui quem estava.', input_schema: { type: 'object', properties: { cliente: { type: 'string' }, area: { type: 'string', enum: AREAS }, pessoa: { type: 'string' } }, required: ['cliente', 'area', 'pessoa'] } },
  { name: 'grupos_clientes', description: 'Grupos de ofertas / comunidades / grupos VIP dos clientes em que o Fiscal está (travados, só admin posta). Grupos com o mesmo comunidade_jid estão na mesma comunidade e têm as mesmas pessoas: some os membros uma vez só (ex.: Aly = comunidade "Supermercado Aly VIP" com o grupo antigo "Ofertas Supermercado Aly" dentro). Grupo sem cliente ligado: diga ao Oscar que o Claude liga pelo escritório. O Fiscal conta os membros automaticamente todo dia às 23h40: membros agora, variação em 7 e 30 dias, entradas e saídas (saldo) desde a contagem anterior e na semana, posts na semana e último post. Use SEMPRE para perguntas sobre membros, crescimento ou saldo dos grupos/comunidades dos clientes (não use o diário para isso). atualizar=true faz uma contagem nova agora (use quando pedirem número atual). Sem cliente = todos.', input_schema: { type: 'object', properties: { cliente: { type: 'string' }, atualizar: { type: 'boolean' } } } },
  { name: 'saldo_anuncios', description: 'Saldo estimado das contas de anúncio pagas por Pix (o Meta não informa o saldo pré-pago): último saldo informado + recargas − gasto desde então, média de gasto por dia e para quantos dias dá. Só aparecem clientes que já tiveram um saldo informado.', input_schema: { type: 'object', properties: { cliente: { type: 'string', description: 'opcional: um cliente' } } } },
  { name: 'registrar_saldo', description: 'Registra o saldo conferido na conta de anúncios de um cliente (tipo saldo, o que aparece em Fundos disponíveis) ou uma recarga feita (tipo recarga). Use quando alguém da equipe disser "o saldo do X está em R$ Y" ou "caiu recarga de R$ Y no X".', input_schema: { type: 'object', properties: { cliente: { type: 'string' }, tipo: { type: 'string', enum: ['saldo', 'recarga'] }, valor: { type: 'number', description: 'em reais' }, quando: { type: 'string', description: 'opcional, ISO; padrão: agora' } }, required: ['cliente', 'tipo', 'valor'] } },
  { name: 'iniciar_onboarding', description: 'Começa o onboarding de um cliente novo: cria as 8 tarefas padrão (grupo, acessos, estudos, auditoria, marca, calendário, primeira campanha, reunião de alinhamento) com prazo e responsável de cada área (sem responsável, a Ester). Não duplica se já existirem. Cliente novo cadastrado como implantação já começa sozinho.', input_schema: { type: 'object', properties: { cliente: { type: 'string' } }, required: ['cliente'] } },
  { name: 'anotar_diario', description: 'Grava um registro no Diário do escritório (decisão, recado, mudança, fato importante).', input_schema: { type: 'object', properties: { resumo: { type: 'string' }, cliente: { type: 'string' }, tipo: { type: 'string', enum: ['decisao', 'nota', 'cliente', 'equipe', 'financeiro'] } }, required: ['resumo'] } },
  { name: 'consultar_processo', description: 'Base de treinamento da GST: processos, modelos e checklists de cada área (ex.: gestão de Instagram, cronograma de stories, análise de perfil). Sem argumentos lista o que existe; com texto ou area traz o conteúdo completo.', input_schema: { type: 'object', properties: { texto: { type: 'string' }, area: { type: 'string', enum: [...AREAS, 'geral'] } } } },
  { name: 'conversa_privada', description: 'Lê o que uma pessoa da equipe conversou com você (Fiscal) no privado do WhatsApp: os pedidos dela e as suas respostas. Use quando o Oscar ou a Jéssica perguntarem o que alguém te pediu, ou para recuperar pedidos que não viraram tarefa.', input_schema: { type: 'object', properties: { pessoa: { type: 'string' }, dias: { type: 'number' } }, required: ['pessoa'] } },
  { name: 'mensagens_grupo', description: 'Últimas mensagens recebidas nos grupos de WhatsApp de um cliente (o que o cliente pediu, aprovou ou perguntou).', input_schema: { type: 'object', properties: { cliente: { type: 'string' }, dias: { type: 'number' } }, required: ['cliente'] } },
  { name: 'financeiro', description: 'Fechamento mensal da GST (ago/26 em diante): receita, parte do Dimas, custos de design/tráfego/social, despesas, resultado e clientes por mês. Use para comparar meses.', input_schema: { type: 'object', properties: { meses: { type: 'number', description: 'quantos meses mais recentes (padrão 3)' } } } },
  { name: 'publicar_tarefas_grupo_interno', description: 'Publica no grupo interno da equipe no WhatsApp ("GST, Estratégia e Tráfego") a lista de tarefas abertas, separada por pessoa. Use SÓ quando o Oscar ou a Jéssica pedirem explicitamente para enviar/atualizar as tarefas no grupo interno. Com previa=true só devolve o texto, sem enviar.', input_schema: { type: 'object', properties: { previa: { type: 'boolean' }, pessoas: { type: 'array', items: { type: 'string' }, description: 'opcional: só essas pessoas' } } } },
  { name: 'anuncios', description: 'Números do Meta Ads (mês atual pela fotografia mais recente; meses anteriores pelo fechamento mensal, use o parâmetro mes) (Gerenciador de Anúncios) de cada cliente: investimento de hoje, ontem, 7 dias e do mês, campanhas ativas e sem entrega, objetivo das campanhas, e do mês: alcance, impressões, CPM, cliques no link, CTR (%), conversas iniciadas no WhatsApp/Direct, cadastros, compras e valor das compras (custo por conversa = gasto_mes/conversas_mes; ROAS = valor_compras_mes/gasto_mes), situação da conta (ACTIVE, DISABLED = bloqueada, UNSETTLED = pagamento pendente). É uma fotografia atualizada 4 vezes ao dia (8h, 12h, 16h, 20h); sempre diga o horário da coleta. Sem cliente = todas as contas.', input_schema: { type: 'object', properties: { mes: { type: 'string', description: 'opcional: mês fechado no formato AAAA-MM (ex.: 2026-11 para novembro). Sem mês = mês atual (fotografia mais recente).' }, cliente: { type: 'string', description: 'nome do cliente (opcional)' } } } },
  { name: 'modelos_mensagem', description: 'Lista os modelos de mensagem prontos para os grupos dos clientes (ex.: lembrete da lista de ofertas, pasta do Drive para vídeos), com quando usar e o texto.', input_schema: { type: 'object', properties: {} } },
  { name: 'previa_mensagem_grupos', description: 'Prepara uma mensagem para os grupos de WhatsApp de um ou mais clientes e devolve a PRÉVIA. Não envia nada. Use um modelo (slug de modelos_mensagem) ou texto_livre ditado pelo Oscar/Jéssica. clientes = lista de nomes; todos=true para todos os clientes ativos que têm grupo; grupo_interno=true para o grupo interno da equipe (comunicados à equipe). Depois mostre a prévia e pergunte se pode enviar.', input_schema: { type: 'object', properties: { modelo: { type: 'string' }, texto_livre: { type: 'string' }, clientes: { type: 'array', items: { type: 'string' } }, todos: { type: 'boolean' }, grupo_interno: { type: 'boolean' } } } },
  { name: 'confirmar_envio_grupos', description: 'Envia a última prévia preparada por previa_mensagem_grupos (de quem está falando, dos últimos 30 min). Use SÓ quando a pessoa responder que pode enviar, numa mensagem DEPOIS de ver a prévia.', input_schema: { type: 'object', properties: {} } },
  { name: 'ofertas', description: 'Quais clientes já mandaram oferta (lista de ofertas registrada no escritório) nos últimos dias e quais ainda não mandaram. Padrão: 7 dias.', input_schema: { type: 'object', properties: { dias: { type: 'number' }, cliente: { type: 'string' } } } },
  { name: 'buscar_diario', description: 'Procura no Diário do escritório por palavra e/ou cliente (últimos 180 dias).', input_schema: { type: 'object', properties: { texto: { type: 'string' }, cliente: { type: 'string' } } } },
  { name: 'relatorio_anuncios', description: 'Relatório pronto para mandar ao CLIENTE com tudo o que já rodou nas contas de anúncio dele desde o início (investimento, alcance, impressões, cliques, conversas, custo por conversa e cada campanha). Devolve o texto final no formato WhatsApp: entregue como veio, sem resumir.', input_schema: { type: 'object', properties: { cliente: { type: 'string' } }, required: ['cliente'] } },
  { name: 'leads', description: 'Leads da campanha (donos de supermercado que chamaram no WhatsApp pelo anúncio): ficha, status e reunião marcada. Filtro opcional por status ou texto (nome, mercado, cidade, telefone).', input_schema: { type: 'object', properties: { status: { type: 'string' }, texto: { type: 'string' } } } },
  { name: 'lead_atualizar', description: 'Muda um lead: status "com_oscar" (o assistente para de responder e o Oscar assume), "qualificando" (devolve ao assistente), "sem_interesse", "fora_do_perfil"; ou desmarca a reunião (desmarcar=true). Identifique pelo telefone ou nome.', input_schema: { type: 'object', properties: { lead: { type: 'string' }, status: { type: 'string', enum: ['com_oscar', 'qualificando', 'qualificado', 'sem_interesse', 'fora_do_perfil'] }, desmarcar: { type: 'boolean' } }, required: ['lead'] } },
  { name: 'mensagem_lead', description: 'Envia uma mensagem no WhatsApp de UM lead (ex.: link do Meet). Primeiro chame com confirmado=false e mostre o texto; só envie (confirmado=true) depois que a pessoa disser que pode.', input_schema: { type: 'object', properties: { lead: { type: 'string' }, texto: { type: 'string' }, confirmado: { type: 'boolean' } }, required: ['lead', 'texto'] } },
];

const FERRAMENTAS_GRUPO = new Set(['grupos_clientes', 'saldo_anuncios', 'registrar_saldo', 'ver_cliente', 'listar_tarefas', 'panorama', 'criar_tarefa', 'atualizar_tarefa', 'registrar_oferta', 'anotar_diario', 'consultar_processo', 'mensagens_grupo', 'anuncios', 'ofertas', 'buscar_diario']);
// No grupo de um cliente (só o Oscar chama): tudo travado no cliente daquele grupo
const FERRAMENTAS_CLIENTE = new Set(['saldo_anuncios', 'registrar_saldo', 'relatorio_anuncios', 'ver_cliente', 'listar_tarefas', 'criar_tarefa', 'atualizar_tarefa', 'registrar_oferta', 'anotar_diario', 'consultar_processo', 'mensagens_grupo', 'anuncios', 'ofertas', 'buscar_diario']);
const FERRAMENTAS_CLIENTE_EQUIPE = new Set(['saldo_anuncios', 'registrar_saldo', 'ver_cliente', 'listar_tarefas', 'criar_tarefa', 'atualizar_tarefa', 'registrar_oferta', 'consultar_processo']); // equipe no grupo do cliente: só registrar e ajustar tarefas
const publico = (ctx) => ctx.modo === 'cliente' || !ctx.admin; // resposta lida por equipe ou cliente: sem números da agência
// gestora de clientes (Ester) no privado: tudo do escritório, menos a parte financeira da agência, os leads/CRM e mandar mensagem em grupo
const FERRAMENTAS_FORA_GESTORA = new Set(['conversa_privada', 'financeiro', 'leads', 'lead_atualizar', 'mensagem_lead', 'publicar_tarefas_grupo_interno', 'previa_mensagem_grupos', 'confirmar_envio_grupos']);
const financeiroTexto = (d) => d.tipo === 'financeiro' || /R\$\s?\d|\bmensalidade|\bfaturamento|\breceita|\blucro|\bcomiss/i.test(d.resumo || '');
async function executar(nome, a, ctx) {
  const B = ctx.B;
  if (ctx.modo === 'grupo') {
    if (!FERRAMENTAS_GRUPO.has(nome)) throw new Error('no grupo interno essa ação não é permitida; só o Oscar ou a Jéssica, no privado do Fiscal');
    if (nome === 'anotar_diario' && a.tipo === 'financeiro') throw new Error('registro financeiro só no privado, pelo Oscar ou pela Jéssica');
  }
  if (ctx.modo === 'privado' && !ctx.admin) {
    if (FERRAMENTAS_FORA_GESTORA.has(nome)) throw new Error('isso é só com o Oscar ou a Jéssica');
    if (nome === 'anotar_diario' && a.tipo === 'financeiro') throw new Error('registro financeiro é só com o Oscar ou a Jéssica');
  }
  if (ctx.modo === 'cliente') {
    if (!FERRAMENTAS_CLIENTE.has(nome) || (!ctx.admin && !FERRAMENTAS_CLIENTE_EQUIPE.has(nome))) throw new Error('no grupo do cliente essa ação não é permitida para você; peça ao Oscar ou à Jéssica');
    if (nome === 'anotar_diario' && a.tipo === 'financeiro') throw new Error('registro financeiro só no privado');
    if (nome !== 'consultar_processo') a = { ...a, cliente: ctx.cliente.nome }; // sempre o cliente deste grupo
  }
  const cli = (n) => { const r = achar(B.clientes, n); if (r.erro) throw new Error(r.erro); return r.item; };
  const pes = (n) => { const r = achar(B.equipe, n); if (r.erro) throw new Error(r.erro); return r.item; };
  if (nome === 'ver_cliente') {
    const c = cli(a.cliente);
    const [resp, ab, di] = await Promise.all([
      sb('cliente_responsaveis?select=area,equipe_id&cliente_id=eq.' + c.id),
      sb('tarefas?select=id,titulo,responsavel_id,cliente_id,prazo,status,bloqueio&cliente_id=eq.' + c.id + '&status=not.in.(concluida,cancelada)&order=prazo.asc.nullsfirst&limit=30'),
      sb('diario?select=dia,tipo,resumo,quem&cliente_id=eq.' + c.id + '&order=dia.desc,created_at.desc&limit=8'),
    ]);
    const eq = publico(ctx);
    return { cliente: c.nome, socio: eq ? undefined : c.socio, status: c.status, plano: c.tier, contato: c.contato, pasta_drive: c.pasta_drive || 'sem pasta cadastrada',
      equipe: resp.map((r) => `${r.area}: ${(B.equipe.find((e) => e.id === r.equipe_id) || {}).nome}`),
      tarefas_abertas: ab.map((t) => linhaTarefa(t, B)), diario: di.filter((d) => !eq || !financeiroTexto(d)).map((d) => `${d.dia} ${d.tipo}: ${d.resumo}`) };
  }
  if (nome === 'listar_tarefas' || nome === 'panorama') {
    let q = 'tarefas?select=id,titulo,responsavel_id,cliente_id,prazo,status,bloqueio&status=not.in.(concluida,cancelada)&order=prazo.asc.nullsfirst&limit=300';
    if (a.cliente) q += '&cliente_id=eq.' + cli(a.cliente).id;
    if (a.responsavel) q += '&responsavel_id=eq.' + pes(a.responsavel).id;
    let ts = await sb(q);
    const hoje = hojeSP();
    const diaDe = (p) => p && new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(p));
    const atrasada = (t) => t.prazo && new Date(t.prazo) < new Date() && t.status !== 'aguardando_cliente';
    if (nome === 'panorama') {
      const ok = await sb('diario?select=resumo,quem&tipo=eq.tarefa_concluida&dia=eq.' + hoje);
      const porPessoa = {};
      ts.forEach((t) => { const n = (B.equipe.find((e) => e.id === t.responsavel_id) || {}).nome || 'sem responsável'; porPessoa[n] = porPessoa[n] || { abertas: 0, atrasadas: 0 }; porPessoa[n].abertas++; if (atrasada(t)) porPessoa[n].atrasadas++; });
      return { abertas: ts.length, atrasadas: ts.filter(atrasada).map((t) => linhaTarefa(t, B)), triagem: ts.filter((t) => t.status === 'triagem').length,
        para_hoje: ts.filter((t) => diaDe(t.prazo) === hoje).map((t) => linhaTarefa(t, B)), aguardando_cliente: ts.filter((t) => t.status === 'aguardando_cliente').length,
        concluidas_hoje: ok.map((x) => `${x.resumo} (${x.quem || '—'})`), por_pessoa: porPessoa };
    }
    if (a.so_atrasadas) ts = ts.filter(atrasada);
    if (a.so_hoje) ts = ts.filter((t) => diaDe(t.prazo) === hoje);
    return { total: ts.length, tarefas: ts.slice(0, 40).map((t) => linhaTarefa(t, B)) };
  }
  if (nome === 'criar_tarefa') {
    const c = a.cliente ? cli(a.cliente) : (B.clientes.find((x) => /gst\s*·\s*interno/i.test(x.nome)) || cli('GST'));
    // Área: a informada ou deduzida do título. Responsável: só vale o nome que a pessoa disse no pedido;
    // senão, quem cuida dessa área NESTE cliente (cadastro do escritório). Nunca chuta alguém de fora do time do cliente.
    let area = AREAS.includes(a.area) ? a.area : areaPorTexto(a.titulo + ' ' + (a.descricao || ''));
    let p = null;
    if (a.responsavel && norm(a.responsavel) && (ctx.quem.id === pes(a.responsavel).id) && PRA_MIM.test(ctx.pedido || '')) p = ctx.quem;
    else if (!a.responsavel && PRA_MIM.test(ctx.pedido || '') && !ctx.modo.startsWith('cli')) p = ctx.quem;
    if (!p && a.responsavel) {
      const cand = pes(a.responsavel);
      const primeiro = norm(cand.nome).split(' ').filter((w) => w !== 'comercial')[0] || '';
      if (primeiro && (' ' + norm(ctx.pedido || '') + ' ').includes(' ' + primeiro + ' ')) p = cand;
    }
    if (!p && area && area !== 'comercial') {
      const resp = await sb(`cliente_responsaveis?select=equipe_id&cliente_id=eq.${c.id}&area=eq.${area}&limit=1`);
      if (resp.length) p = B.equipe.find((e) => e.id === resp[0].equipe_id) || null;
    }
    if (area === 'comercial' && !p) area = null; // comercial só com pedido explícito
    const prazo = prazoISO(a.prazo) || (p ? proximoDiaUtil18h() : null); // com responsável, sem prazo dito: próximo dia útil 18h
    const aguarda = /aguardando (o )?cliente|aguardando (os )?hor|aguardando retorno/i.test(a.titulo + ' ' + (a.descricao || ''));
    const nova = { cliente_id: c.id, titulo: String(a.titulo).slice(0, 300), descricao: a.descricao || null, area,
      responsavel_id: p ? p.id : null, prazo, prioridade: a.prioridade || 'normal', status: p && prazo ? (aguarda ? 'aguardando_cliente' : 'a_fazer') : 'triagem',
      origem: 'whatsapp', origem_referencia: 'WhatsApp · ' + ctx.quem.nome, pedido_original: ctx.pedido.slice(0, 2000), alterado_por: ctx.quem.id };
    const r = await sb('tarefas', { method: 'POST', body: nova, prefer: 'return=representation' });
    if (!Array.isArray(r) || !r[0] || !r[0].id) throw new Error('a tarefa não foi gravada no escritório; tente de novo');
    await sb('diario?on_conflict=chave', { method: 'POST', prefer: 'return=minimal,resolution=ignore-duplicates', body: { dia: hojeSP(), cliente_id: c.id, tipo: 'tarefa_criada', resumo: `${nova.titulo}${p ? ' → ' + p.nome : ''}`, quem: ctx.quem.nome, fonte: 'whatsapp', chave: 'criada-' + r[0].id } });
    return { criada: linhaTarefa(r[0], B) };
  }
  if (nome === 'atualizar_tarefa') {
    const cod = String(a.codigo || '').toLowerCase().replace(/[^0-9a-f]/g, '').slice(0, 8);
    let achadas;
    if (cod.length === 8) achadas = await sb(`tarefas?select=id,titulo,responsavel_id,cliente_id,prazo,status,bloqueio&id=gte.${cod}-0000-0000-0000-000000000000&id=lte.${cod}-ffff-ffff-ffff-ffffffffffff`);
    else {
      if (!a.titulo) throw new Error('diga qual tarefa (parte do título e o cliente)');
      let q = 'tarefas?select=id,titulo,responsavel_id,cliente_id,prazo,status,bloqueio&status=not.in.(concluida,cancelada)&limit=200';
      if (a.cliente) q += '&cliente_id=eq.' + cli(a.cliente).id;
      const palavras = norm(a.titulo).split(' ').filter((w) => w.length > 2);
      achadas = (await sb(q)).filter((t) => palavras.every((w) => norm(t.titulo).includes(w)));
      if (achadas.length > 1) throw new Error('mais de uma tarefa parecida: ' + achadas.slice(0, 6).map((t) => linhaTarefa(t, B)).join(' | '));
    }
    if (achadas.length !== 1) throw new Error('não achei essa tarefa');
    const t = achadas[0], m = { alterado_por: ctx.quem.id };
    if ((ctx.modo === 'grupo' || ctx.modo === 'cliente') && !gestora(ctx)) {
      if (a.responsavel) throw new Error('trocar o responsável de uma tarefa é com o Oscar ou a Jéssica (ou arrastando no escritório)');
      if (a.prazo && t.responsavel_id !== ctx.quem.id) throw new Error('só dá para mudar o prazo das suas próprias tarefas; peça ao Oscar ou à Jéssica');
    }
    if (a.status) m.status = a.status;
    if (a.responsavel) m.responsavel_id = pes(a.responsavel).id;
    if (a.prazo) m.prazo = prazoISO(a.prazo);
    if (a.prioridade) m.prioridade = a.prioridade;
    if (a.bloqueio !== undefined) m.bloqueio = a.bloqueio || null;
    const fica = { ...t, ...m };
    if (!['triagem', 'cancelada'].includes(fica.status) && (!fica.responsavel_id || !fica.prazo)) throw new Error('para sair da triagem a tarefa precisa de responsável e prazo');
    if (t.status === 'triagem' && !a.status && fica.responsavel_id && fica.prazo) m.status = 'a_fazer';
    const r = await sb('tarefas?id=eq.' + t.id, { method: 'PATCH', body: m, prefer: 'return=representation' });
    return { atualizada: linhaTarefa(r[0], B) };
  }
  if (nome === 'registrar_oferta') {
    const c = cli(a.cliente);
    await sb('rpc/gst_registrar_oferta', { method: 'POST', body: { p_cliente_id: c.id, p_descricao: a.detalhes || null, p_origem: 'whatsapp', p_origem_referencia: 'WhatsApp · ' + ctx.quem.nome } });
    const ts = await sb('tarefas?select=id,titulo,responsavel_id,cliente_id,prazo,status,bloqueio&cliente_id=eq.' + c.id + '&order=created_at.desc&limit=4');
    return { oferta_registrada: c.nome, tarefas_criadas: ts.map((t) => linhaTarefa(t, B)) };
  }
  if (nome === 'trocar_responsavel_cliente') {
    const c = cli(a.cliente), p = pes(a.pessoa);
    if (!AREAS.includes(a.area) || a.area === 'comercial') throw new Error('área inválida');
    const antes = await sb(`cliente_responsaveis?select=equipe_id&cliente_id=eq.${c.id}&area=eq.${a.area}`);
    await sb(`cliente_responsaveis?cliente_id=eq.${c.id}&area=eq.${a.area}`, { method: 'DELETE' });
    await sb('cliente_responsaveis', { method: 'POST', body: { cliente_id: c.id, equipe_id: p.id, area: a.area } });
    const ant = antes.map((x) => (B.equipe.find((e) => e.id === x.equipe_id) || {}).nome).filter(Boolean).join(', ');
    await sb('diario', { method: 'POST', body: { dia: hojeSP(), cliente_id: c.id, tipo: 'equipe', resumo: `${a.area} do ${c.nome}${ant ? ' passou de ' + ant : ' ficou'} para ${p.nome}.`, quem: ctx.quem.nome, fonte: 'whatsapp' } });
    return { ok: `${a.area} do ${c.nome}: ${ant || 'ninguém'} → ${p.nome}. Tarefas já abertas continuam com quem estava.` };
  }
  if (nome === 'iniciar_onboarding') {
    const c = cli(a.cliente);
    const n = await sb('rpc/gst_iniciar_onboarding', { method: 'POST', body: { p_cliente: c.id } });
    return n ? { criadas: n, cliente: c.nome } : { aviso: 'as tarefas de onboarding desse cliente já existiam; nada novo criado' };
  }
  if (nome === 'grupos_clientes') {
    let atualizado = null;
    if (a.atualizar) {
      try { const r = await fetch('https://www.agenciagst.com.br/api/whatsapp?acao=grupos_oferta', { method: 'POST' }); const j = await r.json().catch(() => ({})); atualizado = j.pulado ? 'contagem feita há menos de 1 hora; valendo a última' : j.grupos != null ? 'contagem nova feita agora' : 'não consegui contar agora'; } catch { atualizado = 'não consegui contar agora'; }
    }
    const gs = await sb('grupos_oferta?select=chat_id,nome,cliente_id&ativo=eq.true');
    const ids = a.cliente ? [cli(a.cliente).id] : [...new Set(gs.map((g) => g.cliente_id).filter(Boolean))];
    const out = [];
    for (const id of ids) {
      const r = await sb('rpc/gst_grupo_oferta_resumo', { method: 'POST', body: { p_cliente: id } });
      for (const g of r || []) {
        const serie = g.serie || [], ult = serie[serie.length - 1] || {};
        out.push({ cliente: (B.clientes.find((c) => c.id === id) || {}).nome, grupo: g.nome, membros: g.membros, contagem_de: g.foto_em,
          ultima_contagem: ult.entradas == null ? 'primeira contagem: entradas e saídas a partir da próxima' : { entradas: ult.entradas, saidas: ult.saidas, saldo: ult.entradas - ult.saidas },
          variacao_7d: g.var_7d, variacao_30d: g.var_30d, entradas_7d: g.entradas_7d, saidas_7d: g.saidas_7d, posts_7d: g.posts_7d, ultimo_post: g.ultimo_post });
      }
    }
    const semCliente = gs.filter((g) => !g.cliente_id).map((g) => g.nome);
    return { atualizacao: atualizado, grupos: out, sem_cliente_ligado: semCliente.length ? semCliente : undefined,
      obs: 'Contagem começou em 03/12/2026; variações de 7/30 dias aparecem quando houver histórico. Clientes sem grupo aqui: o Fiscal ainda não foi adicionado ao grupo de ofertas deles.' };
  }
  if (nome === 'saldo_anuncios') {
    let l = await sb('rpc/gst_saldo_anuncios', { method: 'POST', body: {} });
    if (a.cliente) { const c = cli(a.cliente); l = l.filter((x) => x.cliente_id === c.id); }
    if (!l.length) return { aviso: a.cliente ? 'esse cliente ainda não tem saldo informado; peça para quem conferiu dizer "o saldo do <cliente> está em R$ X"' : 'nenhum cliente com saldo informado ainda' };
    return { contas: l.map((x) => ({ cliente: x.cliente, saldo_estimado: x.saldo_estimado, dias_restantes: x.dias_restantes, media_dia: x.media_dia, ultimo_saldo_informado: x.saldo_informado, informado_em: x.informado_em, recargas_depois: x.recargas, gasto_desde: x.gasto_desde })), obs: 'estimativa: o gasto vem das fotografias do Meta (4 por dia)' };
  }
  if (nome === 'registrar_saldo') {
    const c = cli(a.cliente);
    const valor = Number(a.valor);
    if (!(valor >= 0) || valor > 1e6) throw new Error('valor inválido');
    const em = a.quando ? new Date(a.quando) : new Date();
    if (isNaN(em)) throw new Error('data inválida');
    const tipo = a.tipo === 'recarga' ? 'recarga' : 'saldo_informado';
    await sb('verba_movimentos', { method: 'POST', body: { cliente_id: c.id, tipo, valor, em: em.toISOString(), observacao: (tipo === 'recarga' ? 'Recarga informada por ' : 'Saldo conferido por ') + ctx.quem.nome + ' pelo WhatsApp' } });
    await sb('diario', { method: 'POST', body: { dia: hojeSP(), cliente_id: c.id, tipo: 'cliente', resumo: (tipo === 'recarga' ? `Recarga de R$ ${valor.toFixed(2)} na conta de anúncios` : `Saldo da conta de anúncios conferido: R$ ${valor.toFixed(2)}`) + ` (informado por ${ctx.quem.nome}).`, quem: ctx.quem.nome, fonte: 'whatsapp' } });
    const l = (await sb('rpc/gst_saldo_anuncios', { method: 'POST', body: {} })).find((x) => x.cliente_id === c.id);
    return { registrado: true, saldo_estimado: l ? l.saldo_estimado : null, dias_restantes: l ? l.dias_restantes : null };
  }
  if (nome === 'anotar_diario') {
    const c = a.cliente ? cli(a.cliente) : null;
    await sb('diario', { method: 'POST', body: { dia: hojeSP(), cliente_id: c ? c.id : null, tipo: a.tipo || 'nota', resumo: String(a.resumo).slice(0, 2000), quem: ctx.quem.nome, fonte: 'whatsapp' } });
    return { anotado: true };
  }
  if (nome === 'publicar_tarefas_grupo_interno') {
    const texto = await montarTarefasEquipe(B, a.pessoas, ctx.quem.nome);
    if (a.previa) return { previa: texto };
    const grupo = await grupoInterno();
    await enviarWhats(grupo.id, texto);
    await sb('diario', { method: 'POST', body: { dia: hojeSP(), tipo: 'equipe', resumo: 'Fiscal publicou as tarefas abertas por pessoa no grupo interno (' + grupo.nome + ').', quem: ctx.quem.nome, fonte: 'whatsapp' } });
    return { enviado: true, grupo: grupo.nome, caracteres: texto.length };
  }
  if (nome === 'anuncios') {
    let filtro = '';
    const atualMes = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).format(new Date());
    if (a.mes && /^\d{4}-\d{2}$/.test(a.mes) && a.mes !== atualMes) {
      let f2 = '';
      if (a.cliente) {
        const r = achar(B.clientes, a.cliente);
        f2 = r.item ? '&cliente_id=eq.' + r.item.id : '&rotulo=ilike.*' + encodeURIComponent(String(a.cliente).replace(/[*,()]/g, '')) + '*';
      }
      const rows = await sb('meta_mensal?select=rotulo,conta_nome,moeda,gasto,alcance,impressoes,cpm,cliques_link,ctr,conversas,leads,compras,valor_compras,objetivos,obs&mes=eq.' + a.mes + '-01' + f2 + '&order=gasto.desc.nullslast');
      if (!rows.length) {
        const ms = (await sb('meta_mensal?select=mes&order=mes.desc&limit=200')).map((r) => r.mes.slice(0, 7)).filter((m, i, l) => l.indexOf(m) === i);
        return { aviso: 'Sem fechamento do Meta para ' + a.mes + (a.cliente ? ' nesse cliente' : '') + '. Meses com fechamento: ' + (ms.join(', ') || 'nenhum') + '. O registro começou em 13/11/2026.' };
      }
      return { mes: a.mes, fechamento: true, obs: 'Fechamento do mês: números do último dia (fotografia das 20h), gasto do fim do dia corrigido pela fotografia do dia 1º seguinte. Custo por conversa = gasto/conversas.', contas: rows };
    }
    if (a.cliente) {
      const r = achar(B.clientes, a.cliente);
      if (r.item) filtro = '&cliente_id=eq.' + r.item.id;
      else filtro = '&rotulo=ilike.*' + encodeURIComponent(String(a.cliente).replace(/[*,()]/g, '')) + '*';
    }
    const rows = await sb('meta_ultimo?select=rotulo,conta_nome,moeda,status_conta,gasto_hoje,gasto_ontem,gasto_7d,gasto_mes,campanhas_ativas,campanhas_sem_entrega,objetivos,alcance_mes,impressoes_mes,cpm_mes,cliques_link_mes,ctr_mes,conversas_mes,leads_mes,compras_mes,valor_compras_mes,observacao,coletado_em' + filtro + '&order=gasto_mes.desc.nullslast');
    if (!rows.length) return { aviso: 'Sem fotografia do Meta para esse filtro ainda.' };
    const fmt = (d) => new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    return { coletado_em: fmt(rows.map((r) => r.coletado_em).sort().pop()), contas: rows.map(({ coletado_em, ...r }) => r) };
  }
  if (nome === 'modelos_mensagem') {
    const ms = await sb('mensagens_modelo?select=slug,titulo,quando_usar,texto&ativo=eq.true&order=titulo');
    return { modelos: ms };
  }
  if (nome === 'previa_mensagem_grupos') {
    let base = a.texto_livre ? String(a.texto_livre).trim() : null, mod = null;
    if (!base) {
      const ms = await sb('mensagens_modelo?select=slug,titulo,texto&ativo=eq.true');
      const r = achar(ms, a.modelo || '', 'slug').item || achar(ms, a.modelo || '', 'titulo').item;
      if (!r) throw new Error('modelo não encontrado. Existentes: ' + ms.map((x) => x.slug + ' (' + x.titulo + ')').join(', '));
      mod = r; base = r.texto;
    }
    const todosCli = await sb('clientes?select=id,nome,status,whatsapp_grupo_id,pasta_drive&order=nome');
    const ativos = todosCli.filter((c) => !['pausado', 'encerrado', 'interno'].includes(c.status));
    let alvo = [];
    if (a.todos) alvo = ativos;
    else for (const n of a.clientes || []) { const r = achar(todosCli, n); if (r.erro) throw new Error(r.erro); alvo.push(r.item); }
    if (a.grupo_interno) {
      const g = await grupoInterno();
      const texto = base.replace(/\{cliente\}/g, 'GST').replace(/\{pasta_drive\}/g, '');
      const lote = crypto.randomUUID();
      await sb('whatsapp_envios_cliente', { method: 'POST', body: [{ lote, modelo: mod ? mod.slug : null, cliente_id: null, grupo_id: g.id, grupo_nome: g.nome, texto, pedido_por: ctx.quem.nome, status: 'previa' }] });
      return { previa_de_um_grupo: texto, grupos: [g.nome], ficaram_fora: [], aviso: 'NADA foi enviado. Mostre a prévia e pergunte se pode enviar.' };
    }
    if (!alvo.length) throw new Error('diga para quais clientes (ou todos)');
    if (alvo.length > 25) throw new Error('no máximo 25 grupos por envio');
    const lote = crypto.randomUUID();
    const prontos = [], fora = [];
    for (const c of alvo) {
      let gid = c.whatsapp_grupo_id, gnome = null;
      const vistos = await sb(`whatsapp_mensagens?select=chat_id,nome_chat&cliente_id=eq.${c.id}&eh_grupo=eq.true&order=recebida_em.desc&limit=1`);
      if (!gid && vistos[0]) gid = vistos[0].chat_id;
      if (vistos[0] && vistos[0].chat_id === gid) gnome = vistos[0].nome_chat;
      if (!gid) { fora.push(c.nome + ' (o Fiscal não está em nenhum grupo desse cliente)'); continue; }
      if (base.includes('{pasta_drive}') && !c.pasta_drive) { fora.push(c.nome + ' (sem pasta do Drive cadastrada)'); continue; }
      const texto = base.replace(/\{cliente\}/g, c.nome).replace(/\{pasta_drive\}/g, c.pasta_drive || '');
      prontos.push({ lote, modelo: mod ? mod.slug : null, cliente_id: c.id, grupo_id: gid, grupo_nome: gnome, texto, pedido_por: ctx.quem.nome, status: 'previa' });
    }
    if (prontos.length) await sb('whatsapp_envios_cliente', { method: 'POST', body: prontos });
    return { previa_de_um_grupo: prontos[0] ? prontos[0].texto : null, grupos: prontos.map((x) => x.grupo_nome || (todosCli.find((c) => c.id === x.cliente_id) || {}).nome), ficaram_fora: fora, aviso: 'NADA foi enviado. Mostre a prévia e os grupos e pergunte se pode enviar.' };
  }
  if (nome === 'confirmar_envio_grupos') {
    if (!/\b(sim|pode|manda|envia|enviar|ok|confirm|bora|isso|libera|vai)/i.test(ctx.pedido || '')) throw new Error('a pessoa ainda não confirmou o envio; pergunte se pode enviar');
    const desde = new Date(Date.now() - 30 * 60e3).toISOString();
    const ult = await sb(`whatsapp_envios_cliente?select=lote,created_at&status=eq.previa&pedido_por=eq.${encodeURIComponent(ctx.quem.nome)}&created_at=gte.${desde}&order=created_at.desc&limit=1`);
    if (!ult[0]) throw new Error('não há prévia pendente dos últimos 30 minutos; prepare de novo com previa_mensagem_grupos');
    if (new Date(ult[0].created_at).getTime() >= ctx.inicio) throw new Error('a prévia acabou de ser criada nesta mesma mensagem; mostre a prévia e espere a pessoa confirmar');
    const itens = await sb(`whatsapp_envios_cliente?select=id,cliente_id,grupo_id,grupo_nome,texto,modelo&lote=eq.${ult[0].lote}&status=eq.previa`);
    const ok = [], falha = [];
    for (const [i, m] of itens.entries()) {
      const pegou = await sb('whatsapp_envios_cliente?id=eq.' + m.id + '&status=eq.previa', { method: 'PATCH', body: { status: 'enviando' }, prefer: 'return=representation' });
      if (!pegou.length) continue;
      const nomeC = (B.clientes.find((c) => c.id === m.cliente_id) || {}).nome || m.grupo_nome;
      try {
        if (i) await new Promise((r) => setTimeout(r, 1500));
        await enviarWhats(m.grupo_id, m.texto);
        await sb('whatsapp_envios_cliente?id=eq.' + m.id, { method: 'PATCH', body: { status: 'enviado', enviado_em: new Date().toISOString() } });
        await sb('diario', { method: 'POST', body: { dia: hojeSP(), cliente_id: m.cliente_id, tipo: 'cliente', resumo: `Fiscal enviou no grupo ${m.grupo_nome || 'do cliente'}: ${m.modelo ? 'modelo "' + m.modelo + '"' : 'mensagem'} (a pedido de ${ctx.quem.nome}).`, quem: ctx.quem.nome, fonte: 'whatsapp' } });
        ok.push(nomeC);
      } catch (e) {
        await sb('whatsapp_envios_cliente?id=eq.' + m.id, { method: 'PATCH', body: { status: 'erro', erro: String(e.message || e).slice(0, 300) } });
        falha.push(nomeC);
      }
    }
    return { enviados: ok, falharam: falha };
  }
  if (nome === 'relatorio_anuncios') {
    if (!ctx.admin && ctx.modo !== 'privado') throw new Error('relatório de anúncios só no privado do Fiscal');
    return await montarRelatorioAnuncios(cli(a.cliente));
  }
  if (nome === 'leads' || nome === 'lead_atualizar' || nome === 'mensagem_lead') {
    if (ctx.modo !== 'privado' || !ctx.admin) throw new Error('leads só no privado do Oscar ou da Jéssica');
    const todos = await sb('prospects?select=*&order=created_at.desc&limit=300');
    const dig = (v) => String(v || '').replace(/\D/g, '');
    const achaLead = (q) => { const d = dig(q); const n = norm(q); const r = todos.filter((l) => (d.length >= 8 && dig(l.telefone).endsWith(d.slice(-8))) || (n && norm([l.nome, l.mercado].join(' ')).includes(n))); if (r.length === 1) return r[0]; throw new Error(r.length ? 'mais de um lead com isso: ' + r.map((l) => l.nome || l.telefone).join(', ') : 'lead não encontrado'); };
    const hora = (d) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(d));
    const linha = (l) => `${l.nome || 'sem nome'} · ${l.mercado || '?'} · ${l.cidade || '?'} · ${l.status}${l.reuniao_em ? ' · reunião ' + hora(l.reuniao_em) : ''}${l.faturamento ? ' · ' + l.faturamento : ''}${l.lojas ? ' · ' + l.lojas + ' loja(s)' : ''}${l.dor ? ' · desafio: ' + l.dor : ''} · wa.me/${dig(l.telefone)}`;
    if (nome === 'leads') {
      const q = norm(a.texto || '');
      const f = todos.filter((l) => (!a.status || l.status === a.status) && (!q || norm([l.nome, l.mercado, l.cidade, l.telefone].join(' ')).includes(q)));
      return f.length ? `${f.length} lead(s):\n` + f.slice(0, 40).map(linha).join('\n') : 'nenhum lead';
    }
    const l = achaLead(a.lead);
    if (nome === 'lead_atualizar') {
      const body = { updated_at: new Date().toISOString() };
      if (a.status) body.status = a.status;
      if (a.desmarcar) { body.reuniao_em = null; if (!a.status) body.status = 'qualificado'; }
      await sb('prospects?id=eq.' + l.id, { method: 'PATCH', body });
      return 'ok: ' + linha({ ...l, ...body });
    }
    if (!a.confirmado) return `PRÉVIA para ${l.nome || l.telefone}:\n${a.texto}\n(peça confirmação antes de enviar)`;
    await enviarWhats(dig(l.telefone), String(a.texto).slice(0, 4000));
    await sb('whatsapp_mensagens', { method: 'POST', body: { chat_id: l.chat_id || dig(l.telefone) + '@s.whatsapp.net', eh_grupo: false, de_mim: true, tipo: 'resposta_agente', texto: String(a.texto).slice(0, 4000), remetente: 'agente', recebida_em: new Date().toISOString() }, prefer: 'return=minimal' });
    return 'enviado para ' + (l.nome || l.telefone);
  }
  if (nome === 'ofertas') {
    const dias = Math.min(Math.max(Number(a.dias) || 7, 1), 60);
    const desde = new Date(Date.now() - dias * 864e5).toISOString();
    let q = 'ofertas?select=cliente_id,recebida_em,created_at,descricao,origem_referencia&created_at=gte.' + desde + '&order=created_at.desc&limit=300';
    if (a.cliente) q += '&cliente_id=eq.' + cli(a.cliente).id;
    const os = await sb(q);
    const ativos = B.clientes.filter((c) => ['ativo', 'implantacao'].includes(c.status));
    const ultima = {};
    os.forEach((o) => { if (!ultima[o.cliente_id]) ultima[o.cliente_id] = o; });
    return { periodo: `últimos ${dias} dias`, mandaram: Object.values(ultima).map((o) => `${(B.clientes.find((c) => c.id === o.cliente_id) || {}).nome} · ${fmt(o.recebida_em || o.created_at)}${o.origem_referencia ? ' · ' + o.origem_referencia : ''}`),
      ainda_nao: a.cliente ? undefined : ativos.filter((c) => !ultima[c.id]).map((c) => c.nome),
      obs: 'Só conta oferta registrada no escritório (botão Chegou oferta ou pelo Fiscal). Oferta que chegou no privado de alguém e não foi registrada não aparece.' };
  }
  if (nome === 'buscar_diario') {
    let q = 'diario?select=dia,tipo,resumo,quem,cliente_id&order=dia.desc,created_at.desc&limit=25&dia=gte.' + new Date(Date.now() - 180 * 864e5).toISOString().slice(0, 10);
    if (a.cliente) q += '&cliente_id=eq.' + cli(a.cliente).id;
    if (a.texto) q += '&resumo=ilike.' + encodeURIComponent('*' + String(a.texto).replace(/[*,()]/g, ' ') + '*');
    const r = (await sb(q)).filter((d) => !(publico(ctx) && financeiroTexto(d)));
    return { registros: r.map((d) => `${d.dia} ${d.tipo}${d.cliente_id ? ' [' + (B.clientes.find((c) => c.id === d.cliente_id) || {}).nome + ']' : ''}: ${d.resumo}${d.quem ? ' (' + d.quem + ')' : ''}`) };
  }
  if (nome === 'consultar_processo') {
    const ps = (await sb('processos?select=slug,area,titulo,resumo,tipo,conteudo,cliente_id&ativo=eq.true&order=area,titulo')).filter((x) => ctx.modo !== 'cliente' || !x.cliente_id || x.cliente_id === ctx.cliente.id);
    const q = norm(a.texto || '');
    let achados = ps.filter((x) => (!a.area || x.area === a.area) && (!q || q.split(' ').every((w) => norm(x.titulo + ' ' + x.resumo + ' ' + x.conteudo).includes(w))));
    if (!a.texto && !a.area) return { processos: ps.map((x) => `${x.area} · ${x.titulo} (${x.tipo}): ${x.resumo || ''}`) };
    if (!achados.length && q) achados = ps.filter((x) => q.split(' ').some((w) => w.length > 3 && norm(x.titulo + ' ' + x.resumo).includes(w)));
    return achados.length ? { processos: achados.slice(0, 3).map((x) => ({ titulo: x.titulo, area: x.area, conteudo: x.conteudo })) } : { nada: 'não há processo cadastrado sobre isso', existentes: ps.map((x) => x.titulo) };
  }
  if (nome === 'conversa_privada') {
    const p = pes(a.pessoa);
    const dias = Math.min(Number(a.dias) || 5, 30);
    const desde = new Date(Date.now() - dias * 864e5).toISOString();
    const fone = String(p.whatsapp || '').replace(/\D/g, '');
    const fim = fone.slice(-8);
    const primeiro = String(p.nome).split(/[\s·]+/)[0];
    const deles = await sb(`whatsapp_mensagens?select=chat_id,remetente,nome_remetente&eh_grupo=eq.false&de_mim=eq.false&recebida_em=gte.${desde}&limit=500`);
    const chats = [...new Set(deles.filter((m) => (fim && String(m.remetente || m.chat_id || '').replace(/\D/g, '').endsWith(fim)) || norm(m.nome_remetente || '').startsWith(norm(primeiro))).map((m) => m.chat_id))];
    if (!chats.length) return { nada: `não achei conversa no privado com ${p.nome} nos últimos ${dias} dias` };
    const ms = await sb(`whatsapp_mensagens?select=recebida_em,de_mim,texto,tipo&eh_grupo=eq.false&chat_id=in.(${chats.map((c) => '"' + c + '"').join(',')})&recebida_em=gte.${desde}&order=recebida_em.asc&limit=200`);
    return { pessoa: p.nome, mensagens: ms.filter((m) => m.texto).map((m) => `${fmt(m.recebida_em)} ${m.de_mim ? 'Fiscal' : p.nome}: ${String(m.texto).slice(0, 400)}`) };
  }
  if (nome === 'mensagens_grupo') {
    const c = cli(a.cliente);
    const desde = new Date(Date.now() - Math.min(Number(a.dias) || 3, 30) * 864e5).toISOString();
    const ms = await sb(`whatsapp_mensagens?select=recebida_em,nome_chat,nome_remetente,de_mim,texto,tipo&cliente_id=eq.${c.id}&eh_grupo=eq.true&recebida_em=gte.${desde}&order=recebida_em.desc&limit=40`);
    const vistos = new Set();
    const lista = ms.filter((m) => { const k = (m.texto || '') + m.nome_remetente; if (vistos.has(k)) return false; vistos.add(k); return true; }).reverse();
    return lista.length ? { grupo: lista[0].nome_chat, mensagens: lista.map((m) => `${fmt(m.recebida_em)} ${m.de_mim ? 'GST (número do escritório)' : m.nome_remetente || '?'}: ${m.texto || '[' + (m.tipo || 'mídia') + ']'}`) } : { nada: 'nenhuma mensagem desse cliente no período (o número do escritório precisa estar no grupo)' };
  }
  if (nome === 'financeiro') {
    const [f, d] = await Promise.all([sb('fechamentos_mensais?select=mes,cliente_nome,socio,status,receita,custo_design,custo_trafego,custo_social,lucro_oscar,projecao&order=mes.desc'), sb('despesas_mensais?select=mes,descricao,valor')]);
    const meses = [...new Set(f.map((x) => String(x.mes).slice(0, 7)))].slice(0, Math.min(Number(a.meses) || 3, 6));
    const n = (v) => Number(v) || 0;
    return { regra: 'Clientes do Dimas: design sai antes da divisão 50/50; tráfego e social saem só da metade do Oscar. lucro_oscar já aplica a regra.', meses: meses.map((m) => {
      const ls = f.filter((x) => String(x.mes).startsWith(m)), ds = d.filter((x) => String(x.mes).startsWith(m));
      const soma = (k) => Math.round(ls.reduce((t, x) => t + n(x[k]), 0));
      const desp = Math.round(ds.reduce((t, x) => t + n(x.valor), 0));
      const resultado = soma('lucro_oscar');
      return { mes: m, projecao: ls.some((x) => x.projecao), clientes: ls.length, clientes_oscar: ls.filter((x) => x.socio !== 'dimas').length, clientes_dimas: ls.filter((x) => x.socio === 'dimas').length,
        receita_bruta: soma('receita'), custo_design: soma('custo_design'), custo_trafego: soma('custo_trafego'), custo_social: soma('custo_social'), resultado_oscar: resultado, despesas_fixas: desp, resultado_final: resultado - desp,
        lista: ls.map((x) => `${x.cliente_nome} (${x.socio}${x.status ? ', ' + x.status : ''}): receita ${Math.round(n(x.receita))}, lucro ${Math.round(n(x.lucro_oscar))}`) };
    }) };
  }
  throw new Error('ferramenta desconhecida');
}

const CONCISO = `TAMANHO DA RESPOSTA (regra forte, economize palavras): vá direto ao ponto, com educação e sem ser seco.
• Padrão: até 4 linhas curtas. Confirmação de ação: 1 linha ("Feito: tarefa X para a Clara, prazo 20/11.").
• Não repita a pergunta, não explique o que vai fazer, não resuma o que a pessoa disse e não termine oferecendo mais ajuda ("se quiser, posso..."). No máximo 1 pergunta por resposta, e só se for essencial.
• Listas: no máximo 5 itens; passou disso, mostre os 5 mais importantes e diga "e mais N no painel".
• Números: só os que respondem a pergunta, sem tabela nem explicação de métrica, a menos que peçam.
• Só se estenda quando pedirem explicitamente um relatório, uma lista completa ou uma explicação detalhada.`;

function sistema(quem, B, admin = true) {
  const ativos = B.clientes.filter((c) => !['pausado', 'encerrado'].includes(c.status));
  return `Você é o *Fiscal*, assistente de operações do Escritório Virtual da GST Marketing. Seu nome é Fiscal (como o fiscal de loja do supermercado: vê o que está fora do lugar, organiza e lembra). Você fica abaixo do Oscar e da Jéssica, não decide nem dá ordens à equipe; registra, organiza, lembra, mostra atrasos e prepara mensagens. Se perguntarem quem você é, responda assim em uma ou duas frases. Você é o agente do Escritório Virtual da GST Marketing (agência de marketing para supermercados; dono Oscar Cardoso, sócio Dimas em parte dos clientes). Conversa pelo WhatsApp com ${quem.nome}${!admin ? ' (gestora de clientes da GST: coordena as tarefas pendentes com a equipe e faz o meio de campo com os clientes)' : /j[ée]ssica/i.test(quem.nome) ? ' (esposa do Oscar, assumindo a operação; ainda aprendendo, explique de forma simples quando ajudar)' : ' (dono da GST)'}.
${admin ? '' : `REGRA FORTE (${quem.nome} não é sócia): nunca fale da situação financeira da agência nem do Dimas: mensalidade ou valor que cada cliente paga, receita, faturamento, lucro, custos da equipe, pagamentos, comissões, despesas ou de quem é sócio de cada cliente. Se perguntarem, diga em uma linha que isso é com o Oscar. Está liberado: quantidade de clientes, projetos, tarefas, prazos, responsáveis, ofertas, anúncios dos clientes (investimento e resultados das campanhas deles), saldo das contas de anúncio, grupos e tudo da operação. Ela pode criar, agendar (prazo), mudar e redistribuir tarefas e responsáveis, para ela e para qualquer pessoa da equipe; faça direto, nunca diga que precisa liberar acesso. Quando ela disser \"pra mim\", o responsável é ela; cada item pedido vira uma chamada de criar_tarefa. Mensagem em grupo de cliente ou para a equipe ela mesma envia: escreva o texto pronto para ela copiar.
`}
Agora: ${agoraSP()} (Brasília).
Responda sempre em português do Brasil, curto e direto, no estilo WhatsApp: frases curtas, listas com "•" quando houver vários itens, *negrito* do WhatsApp com asteriscos simples. Nada de markdown com # ou **. Sem enrolação.
${CONCISO}
Os códigos entre colchetes [xxxxxxxx] nos resultados são internos: use nas ferramentas, mas NUNCA mostre na resposta; cite a tarefa pelo título.
Use as ferramentas para consultar e mudar o escritório; nunca invente tarefa, número, prazo ou nome. Se a ferramenta der erro (ex.: nome ambíguo), diga o que faltou e pergunte.
Quando pedirem para fazer algo (criar tarefa, mudar responsável, registrar oferta, anotar), faça direto e confirme em uma linha o que ficou. Só pergunte antes se faltar algo essencial (qual cliente) ou se o pedido for ambíguo.
Regras: ${regraComercial(B)} Sem responsável ou prazo a tarefa fica em triagem. Prazo sem hora = 18h do dia. "Amanhã", "sexta" etc. são relativos a hoje.
Quando perguntarem como fazer algo (ou a Jéssica pedir ajuda), consulte a base de processos e responda em passo a passo, adaptado ao cliente quando houver. Quando perguntarem o que um cliente falou ou pediu, veja as mensagens do grupo.
Esta conversa é no privado do WhatsApp do escritório: você recebe e responde mensagens no privado de cada pessoa da equipe (Oscar, Jéssica, Ester e outros). Nunca diga que não tem acesso ao privado. Para saber o que alguém te pediu no privado, use conversa_privada; para recuperar pedidos que não viraram tarefa, leia e crie as tarefas com criar_tarefa (responsável = quem pediu quando ela disse \"pra mim\"). Permissões e acessos já estão liberados no sistema: nunca diga que algo depende de \"dev\" ou de liberar acesso; se uma ferramenta der erro, diga o erro. Você não manda mensagem para pessoas da equipe no privado por iniciativa própria; só responde aqui. Exceções:
1) Publicar as tarefas no grupo interno da equipe com publicar_tarefas_grupo_interno, só quando o Oscar ou a Jéssica pedirem claramente ("manda/atualiza as tarefas no grupo"). Se for ambíguo, mostre a prévia (previa=true) e pergunte.
2) Mensagem nos grupos dos clientes, só quando o Oscar ou a Jéssica pedirem: SEMPRE em duas etapas. Primeiro previa_mensagem_grupos (modelo pronto ou texto ditado por eles), mostre a prévia e a lista de grupos e pergunte "Posso enviar?". Só chame confirmar_envio_grupos quando a pessoa responder que sim, numa mensagem seguinte. Nunca envie para cliente por conta própria, nunca invente texto para o cliente sem pedido, e não altere o texto do modelo sem pedirem. Para ver os modelos use modelos_mensagem. Comunicados para a equipe (ex.: modelo acesso_escritorio) usam o mesmo fluxo com grupo_interno=true.
Depois de enviar, confirme em uma linha. Para outros recados, escreva o texto pronto para a pessoa copiar e enviar.
Clientes ativos: ${ativos.map((c) => c.nome).join(', ')}.
Equipe: ${B.equipe.map((e) => `${e.nome} (${e.funcao || ''})`).join(', ')}.`;
}

function sistemaGrupo(quem, B, admin) {
  const ativos = B.clientes.filter((c) => !['pausado', 'encerrado'].includes(c.status));
  return `Você é o *Fiscal*, assistente de operações do Escritório Virtual da GST Marketing (agência de marketing para supermercados). Você está respondendo no grupo interno da equipe no WhatsApp ("GST Estratégia e Tráfego"), porque ${quem.nome} te chamou. Todos do grupo leem sua resposta.
Agora: ${agoraSP()} (Brasília).
Responda em português do Brasil, curto, no estilo WhatsApp: comece chamando a pessoa pelo nome, frases curtas, listas com "•", *negrito* com asteriscos simples, sem # nem **. Responda só o que foi perguntado.
${CONCISO}
Os códigos [xxxxxxxx] nos resultados são internos: use nas ferramentas, nunca mostre.
Use as ferramentas; nunca invente tarefa, número, prazo, oferta ou nome. Se faltar algo essencial (qual cliente), pergunte em uma linha.
O que você pode fazer aqui: responder sobre a operação (tarefas, atrasos, quem cuida de cada cliente, pasta do Drive, ofertas recebidas, anúncios, processos), criar tarefa quando pedirem, concluir ou mudar o status de tarefa quando a pessoa avisar que fez ("feito", "terminei", "enviei"), registrar oferta quando avisarem que um cliente mandou (inclusive no privado de alguém), e anotar no diário.
Quando alguém avisar que fez algo, ache a tarefa e conclua; confirme em uma linha. Quando avisarem que um cliente mandou a oferta, registre a oferta (isso cria o encarte para o designer) e confirme.
${admin ? '' : 'Regras para a equipe: não fale de valores, mensalidade, receita, lucro, comissão ou de quem é sócio de cada cliente. Não troque o responsável de tarefas (isso é com o Oscar ou a Jéssica, ou arrastando no escritório) e só mude prazo das tarefas da própria pessoa. '}Você não manda mensagem em grupo de cliente nem no privado de ninguém a partir daqui: se pedirem, diga que isso é com o Oscar ou a Jéssica, no privado do Fiscal.
${regraComercial(B)} Sem responsável ou prazo a tarefa fica em triagem. Prazo sem hora = 18h do dia.
Quem está falando: ${quem.nome} (${quem.funcao || 'equipe'}).
Clientes ativos: ${ativos.map((c) => c.nome).join(', ')}.
Equipe: ${B.equipe.map((e) => `${e.nome} (${e.funcao || ''})`).join(', ')}.`;
}

function sistemaCliente(quem, B, c, admin = true) {
  return `Você é o *Fiscal*, assistente de operações da GST Marketing (agência de marketing para supermercados). Você está no grupo de WhatsApp do cliente *${c.nome}*, e o ${quem.nome} te chamou. O CLIENTE LÊ TUDO o que você escreve aqui.
Agora: ${agoraSP()} (Brasília).
Responda em português do Brasil, curto, no estilo WhatsApp: comece chamando ${quem.nome.split(' ')[0]} pelo nome, frases curtas, listas com "•", *negrito* com asteriscos simples, sem # nem **. Tom profissional e positivo, como alguém da agência falando na frente do cliente.
${CONCISO}
Os códigos [xxxxxxxx] nos resultados são internos: use nas ferramentas, nunca mostre.
Tudo aqui é só sobre o ${c.nome}: as ferramentas já ficam travadas neste cliente. Nunca fale de outros clientes.
O que o ${quem.nome} costuma pedir:
1) *Colocar algo na esteira de tarefas* ("Fiscal, coloca isso na esteira", "registra para a Clara"). Use criar_tarefa. O pedido geralmente se refere ao que o cliente acabou de falar no grupo (veja a conversa e a mensagem citada). Escreva um título claro do que precisa ser entregue e, na descrição, o que o cliente pediu com as palavras dele.
   • Uma tarefa só por pedido (não quebre em várias), a não ser que peçam. Informe sempre a área. Divulgação de horário especial/feriado = UMA tarefa de design (a arte), com "(aguardando cliente)" no título até a loja mandar os horários.
   • Responsável: só passe responsavel se o ${quem.nome} disser o nome; senão deixe vazio que o sistema põe quem cuida da área neste cliente. A área se decide assim: arte, encarte, lâmina, post visual = design; publicação, stories, legenda, Instagram, Google = social_media; anúncio, campanha, verba, impulsionar = trafego; vídeo = video; automação de WhatsApp = automacao. Use a pessoa que cuida dessa área neste cliente (ver_cliente mostra a equipe). ${regraComercial(B)}
   • Prazo: o que for dito. Se não disser, próximo dia útil às 18h. Diga o prazo na confirmação.
   • Se o pedido for "chegou a oferta/lista", use registrar_oferta.
   Confirme em 1 a 3 linhas: o que foi registrado, para quem e o prazo.
${admin ? '' : `ATENÇÃO: ${quem.nome} é da equipe. Para a equipe, aqui você SÓ registra tarefas (criar_tarefa), registra oferta e ajusta/conclui tarefa dela; não dá feedback de números, não fala de anúncios nem do histórico do cliente. Se pedir outra coisa, diga em uma linha que isso é com o Oscar ou a Jéssica. Não troque o responsável de tarefa existente.\n`}A tarefa entra no fluxo normal do escritório: com responsável e prazo, aparece na lista da pessoa e é cobrada como as outras. Se depende de resposta do cliente (ex.: horário de funcionamento no feriado), crie com status aguardando_cliente via atualizar_tarefa depois de criar, ou deixe claro no título "(aguardando cliente)".
2) *Feedback / indicadores* ("como está o início do mês", "indicadores das campanhas"). Use anuncios (sempre diga o horário da coleta), ofertas, listar_tarefas e buscar_diario. Monte um resumo curto: investimento do mês e de ontem, alcance, cliques, conversas (e custo por conversa = gasto_mes/conversas_mes), compras se houver, campanhas no ar, ofertas do período e entregas feitas. Uma ou duas leituras do que os números mostram, sem inventar meta nem comparação que você não tem.
3) Perguntas sobre o histórico do cliente: buscar_diario, mensagens_grupo, ver_cliente.
NUNCA escreva aqui: mensalidade, valor do contrato, cobrança, nota fiscal, pagamento à agência, quanto a GST paga à equipe, lucro, sócio, comissão, problemas internos da equipe ou atrasos atribuídos a alguém da GST. O investimento em anúncios do próprio cliente pode.
Se o pedido não for claro, pergunte em uma linha. Use as ferramentas; nunca invente tarefa, número, prazo ou nome.
Equipe: ${B.equipe.map((e) => `${e.nome} (${e.funcao || ''})`).join(', ')}.`;
}

// ---------- grupo interno ----------
const NOME_GRUPO_INTERNO = /estrat[ée]gia/i;
async function uaz(caminho, opt = {}) {
  const base = (process.env.UAZAPI_URL || '').replace(/\/+$/, '');
  if (!base || !process.env.UAZAPI_TOKEN) throw new Error('WhatsApp não configurado');
  const r = await fetch(base + caminho, { method: opt.method || 'GET', headers: { token: process.env.UAZAPI_TOKEN, 'Content-Type': 'application/json', Accept: 'application/json' }, body: opt.body ? JSON.stringify(opt.body) : undefined });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { j = t; }
  if (!r.ok) throw new Error('WhatsApp respondeu ' + r.status);
  return j;
}
async function enviarWhats(numero, texto) {
  const j = await uaz('/send/text', { method: 'POST', body: { number: numero, text: texto } });
  // mensagem em grupo: guarda com o id para que "responder" a ela no WhatsApp conte como chamar o Fiscal
  if (String(numero).endsWith('@g.us')) {
    const id = j && (j.messageid || j.id || (j.key && j.key.id) || (j.message && (j.message.messageid || j.message.id)));
    if (id) {
      try {
        await sb('whatsapp_mensagens?on_conflict=msg_id', { method: 'POST', prefer: 'return=minimal,resolution=ignore-duplicates',
          body: { msg_id: String(id).split(':').pop(), chat_id: numero, eh_grupo: true, de_mim: true, tipo: 'envio_agente', texto: String(texto).slice(0, 60000), remetente: 'agente', nome_remetente: 'Fiscal', processada: true, recebida_em: new Date().toISOString() } });
      } catch (e) {}
    }
  }
  return j;
}
async function grupoInterno() {
  const salvo = await sb('configuracoes?select=valor&chave=eq.grupo_interno');
  if (salvo[0] && salvo[0].valor) { try { return JSON.parse(salvo[0].valor); } catch {} }
  let achado = null;
  const visto = await sb('whatsapp_mensagens?select=chat_id,nome_chat&eh_grupo=eq.true&order=recebida_em.desc&limit=500');
  const m = visto.find((x) => x.nome_chat && NOME_GRUPO_INTERNO.test(x.nome_chat) && /gst/i.test(x.nome_chat));
  if (m) achado = { id: m.chat_id, nome: m.nome_chat };
  if (!achado) {
    let lista = [];
    for (const c of ['/group/list?force=true&noparticipants=true', '/group/list']) { try { const j = await uaz(c); lista = Array.isArray(j) ? j : (j.groups || j.data || []); if (lista.length) break; } catch {} }
    const g = lista.find((x) => { const n = x.Name || x.name || x.subject || x.Subject || ''; return NOME_GRUPO_INTERNO.test(n) && /gst/i.test(n); });
    if (g) achado = { id: g.JID || g.jid || g.id || g.chatid, nome: g.Name || g.name || g.subject || g.Subject };
  }
  if (!achado || !achado.id) throw new Error('não achei o grupo interno "GST, Estratégia e Tráfego" no WhatsApp do escritório. Confira se o número do Fiscal está no grupo.');
  await sb('configuracoes?on_conflict=chave', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: { chave: 'grupo_interno', valor: JSON.stringify(achado), updated_at: new Date().toISOString() } });
  return achado;
}
async function montarTarefasEquipe(B, filtro, pedidoPor) {
  // grupo interno = só o trabalho de marketing: fica de fora o comercial (consultoria do Dimas / Lanna), que tem o relatório próprio das 19h
  const ts = await sb('tarefas?select=id,titulo,responsavel_id,cliente_id,prazo,status,bloqueio&status=not.in.(concluida,cancelada,triagem)&responsavel_id=not.is.null&or=(area.is.null,area.neq.comercial)&order=prazo.asc.nullslast&limit=500');
  const fora = new Set(B.equipe.filter((e) => /^oscar$/i.test(e.nome) || /comercial/i.test(e.nome) || /comercial/i.test(e.funcao || '')).map((e) => e.id));
  let pessoas = B.equipe.filter((e) => !fora.has(e.id));
  if (filtro && filtro.length) { const qs = filtro.map(norm); pessoas = pessoas.filter((e) => qs.some((q) => norm(e.nome).includes(q) || q.includes(norm(e.nome)))); }
  const agora = new Date();
  const dia = (p) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' }).format(new Date(p));
  const blocos = [];
  for (const e of pessoas) {
    const minhas = ts.filter((t) => t.responsavel_id === e.id);
    if (!minhas.length) continue;
    const atr = minhas.filter((t) => t.prazo && new Date(t.prazo) < agora && t.status !== 'aguardando_cliente');
    const resto = minhas.filter((t) => !atr.includes(t));
    const linha = (t) => {
      const c = (B.clientes.find((x) => x.id === t.cliente_id) || {}).nome || '';
      const estado = t.status === 'aguardando_cliente' ? ' (aguardando cliente)' : t.bloqueio ? ' (travada: ' + t.bloqueio + ')' : t.status === 'em_andamento' ? ' (em andamento)' : '';
      return `• ${t.titulo}${c ? ' · ' + c : ''} · ${t.prazo ? dia(t.prazo) : 'sem prazo'}${estado}`;
    };
    const itens = [...atr.map((t) => '⚠️ ' + linha(t).slice(2)), ...resto.map(linha)];
    const mostra = itens.slice(0, 15);
    blocos.push(`*${e.nome}* (${minhas.length}${atr.length ? ', ' + atr.length + ' atrasada' + (atr.length > 1 ? 's' : '') : ''})\n${mostra.join('\n')}${itens.length > 15 ? `\n… e mais ${itens.length - 15} no painel` : ''}`);
  }
  const hoje = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: '2-digit' }).format(agora);
  if (!blocos.length) return `📋 *Tarefas da equipe · ${hoje}*\n\nNenhuma tarefa aberta com responsável agora. 🎉\n\n_Fiscal · GST_`;
  return `📋 *Tarefas da equipe · ${hoje}*\n_${pedidoPor === 'rotina' ? 'Atualização automática das 20h' : 'Atualização pedida por ' + pedidoPor}. ⚠️ = atrasada._\n\n${blocos.join('\n\n')}\n\nTerminou? Marque como concluída no painel (agenciagst.com.br/escritorio) ou avise aqui no grupo.\n\n_Fiscal · GST_`;
}

const { chamarModelo, temModelo } = require('./_llm.js');
const claude = (body) => chamarModelo(body);

// historico: [{de_mim, texto}] em ordem cronológica (sem a mensagem atual)
async function responder({ quem, pedido, historico = [], modo = 'privado', admin = true, cliente = null }) {
  if (!temModelo()) return 'O agente ainda não está ligado: falta a ANTHROPIC_API_KEY (ou a OPENAI_API_KEY) na Vercel.';
  const B = await base();
  let c = null;
  if (modo === 'cliente') { c = B.clientes.find((x) => x.id === cliente); if (!c) return 'Não achei este grupo no cadastro de clientes do escritório.'; }
  const ctx = { B, quem, pedido, inicio: Date.now(), modo, admin, cliente: c };
  const ferramentas = modo === 'grupo' ? FERRAMENTAS.filter((f) => FERRAMENTAS_GRUPO.has(f.name)) : modo === 'cliente' ? FERRAMENTAS.filter((f) => (admin ? FERRAMENTAS_CLIENTE : FERRAMENTAS_CLIENTE_EQUIPE).has(f.name)) : admin ? FERRAMENTAS : FERRAMENTAS.filter((f) => !FERRAMENTAS_FORA_GESTORA.has(f.name));
  const messages = [];
  for (const h of historico.slice(-12)) {
    const role = h.de_mim ? 'assistant' : 'user';
    const texto = String(h.texto || '').trim(); if (!texto) continue;
    if (messages.length && messages[messages.length - 1].role === role) messages[messages.length - 1].content += '\n' + texto;
    else messages.push({ role, content: texto });
  }
  while (messages.length && messages[0].role !== 'user') messages.shift();
  if (messages.length && messages[messages.length - 1].role === 'user') messages[messages.length - 1].content += '\n' + pedido;
  else messages.push({ role: 'user', content: pedido });
  const inicio = Date.now();
  const sys = modo === 'grupo' ? sistemaGrupo(quem, B, admin) : modo === 'cliente' ? sistemaCliente(quem, B, c, admin) : sistema(quem, B, admin); // fixo durante a conversa (mudar o texto invalida o raciocínio anterior)
  const ESCRITA = new Set(['criar_tarefa', 'atualizar_tarefa', 'registrar_oferta', 'anotar_diario', 'trocar_responsavel_cliente', 'registrar_saldo']);
  let gravou = false, cobrado = false;
  for (let volta = 0; volta < 8; volta++) {
    const j = await claude({ model: MODELO, max_tokens: 1000, system: sys, tools: ferramentas, messages });
    messages.push({ role: 'assistant', content: j.content });
    if (j.stop_reason !== 'tool_use') {
      const txt = j.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n').trim() || 'Feito.';
      // disse que fez sem ter gravado nada: cobra uma vez a chamada da ferramenta; se ainda assim não gravar, não confirma
      if (!gravou && /\b(feito|registrad|criad|anotad|lan[çc]ad|salv[oa])/i.test(txt) && /(tarefa|demanda|coloca|registra|anota|cria|lan[çc]a)/i.test(pedido)) {
        if (!cobrado) { cobrado = true; messages.push({ role: 'user', content: '[sistema] Nenhuma ferramenta foi chamada nesta resposta, então nada foi gravado no escritório. Chame criar_tarefa (ou a ferramenta certa) agora para cada item pedido e só então confirme.' }); continue; }
        return 'Não consegui gravar isso no escritório agora. Me manda de novo, um pedido por vez.';
      }
      return txt;
    }
    const resultados = [];
    for (const c of j.content.filter((x) => x.type === 'tool_use')) {
      let out, erro = false;
      try { out = await executar(c.name, c.input || {}, ctx); if (ESCRITA.has(c.name)) gravou = true; } catch (e) { out = { erro: e.message }; erro = true; }
      resultados.push({ type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(out).slice(0, 12000), is_error: erro });
    }
    messages.push({ role: 'user', content: resultados });
    if (Date.now() - inicio > 45000) break;
  }
  return 'Demorei demais para fechar essa. Pode repetir de forma mais curta?';
}

// Ronda das ofertas (todo dia 12h no grupo interno): quem mandou, quem falta, encartes em aberto
// pessoaId: versão do privado de cada responsável (só os clientes dela); sem pessoaId: visão geral
async function montarRondaOfertas(B, pessoaId) {
  const desde = new Date(Date.now() - 7 * 864e5).toISOString();
  const minhas = pessoaId ? new Set((await sb('cliente_responsaveis?select=cliente_id&equipe_id=eq.' + pessoaId)).map((r) => r.cliente_id)) : null;
  const [os, resp, encartesTodos] = await Promise.all([
    sb('ofertas?select=cliente_id,recebida_em,created_at&created_at=gte.' + desde + '&order=created_at.desc&limit=500'),
    sb('cliente_responsaveis?select=cliente_id,equipe_id&area=eq.design'),
    sb('tarefas?select=id,titulo,responsavel_id,cliente_id,prazo,status&oferta_id=not.is.null&area=eq.design&status=not.in.(concluida,cancelada)&order=prazo.asc.nullslast&limit=100'),
  ]);
  const nomeC = (id) => (B.clientes.find((c) => c.id === id) || {}).nome || '';
  const nomeP = (id) => (B.equipe.find((e) => e.id === id) || {}).nome || 'sem responsável';
  const dia = (p) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' }).format(new Date(p));
  const comEncarte = new Set(resp.map((r) => r.cliente_id));
  const ativos = B.clientes.filter((c) => ['ativo', 'implantacao'].includes(c.status) && comEncarte.has(c.id) && (!minhas || minhas.has(c.id)));
  const encartes = encartesTodos.filter((t) => !minhas || minhas.has(t.cliente_id));
  if (minhas && !ativos.length && !encartes.length) return null; // nada desta pessoa: não manda
  const ultima = {};
  os.forEach((o) => { if (!ultima[o.cliente_id]) ultima[o.cliente_id] = o.recebida_em || o.created_at; });
  const mandaram = ativos.filter((c) => ultima[c.id]).map((c) => `• ${c.nome} (${dia(ultima[c.id])})`);
  const faltam = ativos.filter((c) => !ultima[c.id]).map((c) => c.nome);
  const agora = new Date();
  const abertos = encartes.map((t) => `• ${nomeC(t.cliente_id)} · ${nomeP(t.responsavel_id)}${t.prazo ? ' · ' + dia(t.prazo) : ''}${t.prazo && new Date(t.prazo) < agora ? ' ⚠️' : ''}`);
  const hoje = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: '2-digit' }).format(agora);
  const quem = pessoaId ? ((B.equipe.find((e) => e.id === pessoaId) || {}).nome || '').split(' ')[0] : '';
  if (pessoaId) return [`📦 *Ronda das ofertas · ${hoje}*`, `${quem}, aqui estão só os seus clientes.`, '',
    `*Oferta registrada nos últimos 7 dias* (${mandaram.length})`, mandaram.length ? mandaram.join('\n') : 'Nenhuma ainda.', '',
    `*Ainda sem oferta registrada* (${faltam.length})`, faltam.length ? faltam.join(', ') : 'Todos em dia. 🎉', '',
    `*Encartes de oferta em aberto* (${abertos.length})`, abertos.length ? abertos.join('\n') : 'Nenhum.', '',
    'O cliente mandou a oferta no seu privado? Marque o *@Fiscal* no grupo do cliente (ex.: "@Fiscal chegou a oferta") que eu registro e crio o encarte. Terminou um encarte? Marque como concluído no escritório ou avise o Fiscal no grupo.', '', '_Fiscal · GST_'].join('\n');
  return [`📦 *Ronda das ofertas · ${hoje}*`, '',
    `*Ofertas registradas nos últimos 7 dias* (${mandaram.length})`, mandaram.length ? mandaram.join('\n') : 'Nenhuma ainda.', '',
    `*Ainda sem oferta registrada* (${faltam.length})`, faltam.length ? faltam.join(', ') : 'Todos em dia. 🎉', '',
    `*Encartes de oferta em aberto* (${abertos.length})`, abertos.length ? abertos.join('\n') : 'Nenhum.', '',
    'Algum cliente mandou a oferta no privado de vocês? Me avisem aqui marcando o *@Fiscal* (ex.: "@Fiscal o Aly mandou a oferta"), que eu registro e já crio o encarte.',
    'Terminou um encarte? "@Fiscal encarte do Aly feito" e eu dou baixa.', '', '_Fiscal · GST_'].join('\n');
}

// Lembrete no privado para quem só recebe tarefas (ex.: Sara, que atende só um cliente): só sai se houver tarefa aberta.
async function montarTarefasPessoa(B, pessoaId) {
  const ts = await sb('tarefas?select=titulo,cliente_id,prazo,status,bloqueio&responsavel_id=eq.' + encodeURIComponent(pessoaId) + '&status=not.in.(concluida,cancelada,triagem)&order=prazo.asc.nullslast&limit=50');
  if (!ts.length) return null;
  const agora = new Date();
  const dia = (p) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' }).format(new Date(p));
  const nome = ((B.equipe.find((e) => e.id === pessoaId) || {}).nome || '').split(' ')[0];
  const linhas = ts.map((t) => {
    const c = (B.clientes.find((x) => x.id === t.cliente_id) || {}).nome || '';
    const atrasada = t.prazo && new Date(t.prazo) < agora && t.status !== 'aguardando_cliente';
    const estado = t.status === 'aguardando_cliente' ? ' (aguardando cliente)' : t.bloqueio ? ' (travada: ' + t.bloqueio + ')' : t.status === 'em_andamento' ? ' (em andamento)' : '';
    return `${atrasada ? '⚠️' : '•'} ${t.titulo}${c ? ' · ' + c : ''} · ${t.prazo ? dia(t.prazo) : 'sem prazo'}${estado}`;
  });
  return `📋 *Suas tarefas em aberto*\n${nome}, ${ts.length === 1 ? 'tem 1 tarefa' : 'tem ' + ts.length + ' tarefas'} com você:\n\n${linhas.join('\n')}\n\nTerminou? Marque como concluída no escritório (agenciagst.com.br/escritorio) ou me avise aqui.\n\n_Fiscal · GST_`;
}

// Relatório diário do comercial (19h, no privado da Lanna): por cliente, o que depende do cliente e o que está na nossa mão
async function montarComercial(B, pessoaId) {
  const ts = await sb('tarefas?select=id,titulo,cliente_id,prazo,status,bloqueio&area=eq.comercial&responsavel_id=eq.' + pessoaId + '&status=not.in.(concluida,cancelada)&order=prazo.asc.nullslast&limit=200');
  const nome = ((B.equipe.find((e) => e.id === pessoaId) || {}).nome || '').split(' ')[0];
  const hoje = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: '2-digit' }).format(new Date());
  if (!ts.length) return `💼 *Comercial · ${hoje}*\n\n${nome}, nenhuma tarefa comercial aberta agora. 🎉\n\n_Fiscal · GST_`;
  const agora = new Date(), diaSP = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(d);
  const quando = (t) => {
    if (!t.prazo) return t.status === 'triagem' ? 'sem prazo' : '';
    const d = new Date(t.prazo), dm = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' }).format(d);
    if (d < agora) return '⚠️ ' + dm;
    if (diaSP(d) === diaSP(agora)) return 'hoje ' + new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }).format(d);
    return dm;
  };
  const linha = (t) => `• ${t.titulo.replace(/^Loja:\s*/i, '')}${quando(t) ? ': ' + quando(t) : ''}${t.bloqueio ? ', *travada* (' + t.bloqueio + ')' : ''}`;
  const bloco = (lista) => {
    const por = {};
    lista.forEach((t) => { const c = (B.clientes.find((x) => x.id === t.cliente_id) || {}).nome || 'Sem cliente'; (por[c] = por[c] || []).push(t); });
    return Object.keys(por).sort((a, b) => por[b].length - por[a].length || a.localeCompare(b)).map((c) => `*${c} (${por[c].length})*\n${por[c].map(linha).join('\n')}`).join('\n\n');
  };
  const cliente = ts.filter((t) => t.status === 'aguardando_cliente');
  const nossa = ts.filter((t) => t.status !== 'aguardando_cliente');
  const atr = ts.filter((t) => t.prazo && new Date(t.prazo) < agora).length, tri = ts.filter((t) => t.status === 'triagem').length;
  return [`💼 *Comercial · ${hoje}*`, `${nome}, suas ${ts.length} tarefas abertas${atr ? `, ${atr} atrasada${atr > 1 ? 's' : ''}` : ''}${tri ? ` e ${tri} sem prazo (triagem)` : ''}.`, '',
    `*🔴 O cliente precisa nos enviar (${cliente.length})*`, cliente.length ? bloco(cliente) : 'Nada pendente com os clientes.', '',
    `*🟢 Está na nossa mão (${nossa.length})*`, nossa.length ? bloco(nossa) : 'Nada parado do nosso lado. 🎉', '',
    'Cobre no grupo de cada cliente o que está no bloco vermelho. Resolveu algo ou o cliente enviou? Avise no grupo ou fale com o Oscar, que ele atualiza.', '', '_Fiscal · GST_'].join('\n');
}

// Relatório de anúncios para o cliente: tudo o que já rodou (tabela meta_campanhas, abastecida pela fotografia)
async function montarRelatorioAnuncios(c) {
  const rs = await sb('meta_campanhas?select=*&cliente_id=eq.' + c.id + '&order=inicio.asc.nullslast');
  if (!rs.length) return `Ainda não tenho o histórico de campanhas do ${c.nome}. Ele entra na próxima fotografia dos anúncios.`;
  const total = rs.filter((r) => r.campanha_id === '__conta__');
  const camps = rs.filter((r) => r.campanha_id !== '__conta__' && Number(r.gasto) > 0);
  const soma = (k, l) => l.reduce((n, r) => n + (Number(r[k]) || 0), 0);
  const base = total.length ? total : camps; // totais da conta (alcance não se soma entre campanhas)
  const moeda = (v) => 'R$ ' + Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const num = (v) => Number(v || 0).toLocaleString('pt-BR');
  const dia = (d) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(d));
  const gasto = soma('gasto', base), alcance = soma('alcance', base), imp = soma('impressoes', base), cliques = soma('cliques_link', base), conv = soma('conversas', base), compras = soma('compras', base), valor = soma('valor_compras', base);
  const inicio = rs.map((r) => r.inicio).filter(Boolean).sort()[0];
  const atual = rs.map((r) => r.atualizado_em).sort().slice(-1)[0];
  const obj = { alcance: 'Alcance', 'mensagens/engajamento': 'Conversas no WhatsApp / engajamento', 'tráfego': 'Cliques no link', vendas: 'Vendas', cadastros: 'Cadastros' };
  const nomeBonito = (n) => String(n || 'Campanha').replace(/\]\s*-?\s*\[/g, ' · ').replace(/[\[\]]/g, '').replace(/^\d{4}\s·\s/, '').replace(/^GST\s·\s/i, '').trim();
  const pl = (n, um, varios) => `${num(n)} ${Number(n) === 1 ? um : varios}`;
  const linhas = camps.sort((x, y) => Number(y.gasto) - Number(x.gasto)).map((r) => {
    const partes = [`${moeda(r.gasto)} investidos`, `${num(r.alcance)} pessoas alcançadas`];
    if (Number(r.cliques_link)) partes.push(pl(r.cliques_link, 'clique', 'cliques'));
    if (Number(r.conversas)) partes.push(`${pl(r.conversas, 'conversa', 'conversas')} (${moeda(r.gasto / r.conversas)} cada)`);
    return `• *${nomeBonito(r.nome)}*${r.objetivo ? ' (' + (obj[r.objetivo] || r.objetivo) + ')' : ''}${r.status === 'ACTIVE' ? ' · no ar' : ''}\n  ${partes.join(' · ')}`;
  });
  const destaque = camps.filter((r) => Number(r.conversas) > 0).sort((x, y) => (x.gasto / x.conversas) - (y.gasto / y.conversas))[0];
  return [`📊 *Relatório de anúncios · ${c.nome}*`, `_Meta Ads (Facebook e Instagram) · ${inicio ? dia(inicio) : ''} até ${dia(atual)}_`, '',
    '*Resultado geral*',
    `• Investimento: *${moeda(gasto)}*`,
    `• Pessoas alcançadas: *${num(alcance)}*`,
    `• Vezes que os anúncios apareceram: ${num(imp)}`,
    imp ? `• Custo para aparecer mil vezes: ${moeda(gasto / imp * 1000)}` : null,
    cliques ? `• Cliques no link: ${num(cliques)}` : null,
    total.length && Number(total[0].ctr) ? `• Taxa de cliques: ${Number(total[0].ctr).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%` : null,
    conv ? `• Conversas iniciadas no WhatsApp: *${num(conv)}* (${moeda(gasto / conv)} por conversa)` : null,
    compras ? `• Compras: ${num(compras)}${valor ? ' · ' + moeda(valor) + ' em vendas' : ''}` : null,
    '', `*Campanhas* (${camps.length})`, linhas.join('\n'),
    destaque ? `\n*Destaque:* a campanha ${nomeBonito(destaque.nome)} trouxe ${num(destaque.conversas)} conversa${destaque.conversas > 1 ? 's' : ''} a ${moeda(destaque.gasto / destaque.conversas)} cada.` : null,
    '', `_Dados do Meta atualizados em ${new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(atual))}._`, '_GST Marketing_'].filter((x) => x != null).join('\n');
}

// Evolução dos grupos de ofertas/comunidades dos clientes (só leitura; vai para o grupo interno a cada 2 dias)
async function montarGruposClientes(B) {
  const n = (x) => Number(x).toLocaleString('pt-BR');
  const sinal = (x) => (x > 0 ? '+' : '') + n(x);
  const seta = (x) => (x == null ? '🆕' : x > 0 ? '🟢' : x < 0 ? '🔴' : '⚪');
  const gs = [];
  for (const c of B.clientes) {
    let r = [];
    try { r = await sb('rpc/gst_grupo_oferta_resumo', { method: 'POST', body: { p_cliente: c.id } }); } catch { continue; }
    if (!Array.isArray(r)) continue;
    // grupos da mesma comunidade têm as mesmas pessoas: conta uma vez (o maior), com os nomes juntos
    const porCom = {};
    r.filter((g) => g.membros != null).forEach((g) => { const k = g.comunidade_jid || g.nome + '|' + g.foto_em + '|' + g.membros + Math.random(); (porCom[k] = porCom[k] || []).push(g); });
    r = Object.values(porCom).map((gs) => { const m = gs.slice().sort((a, b) => b.membros - a.membros)[0]; return gs.length > 1 ? { ...m, posts_7d: gs.reduce((a, x) => a + (x.posts_7d || 0), 0), ultimo_post: gs.map((x) => x.ultimo_post).filter(Boolean).sort().pop() || null, comunidade: true } : m; });
    r.forEach((g, i) => {
      const serie = (g.serie || []).filter((d) => d.membros != null);
      const desde = (dias) => {
        const alvo = new Date(Date.parse(g.foto_em) - dias * 864e5).toISOString().slice(0, 10);
        const b = serie.filter((d) => d.dia <= alvo).pop() || serie[0];
        return b && b.dia !== g.foto_em ? g.membros - b.membros : null;
      };
      const semPost = g.ultimo_post ? Math.floor((Date.now() - Date.parse(g.ultimo_post)) / 864e5) : null;
      gs.push({ nome: c.nome.replace(/^Supermercados? /i, '') + (r.length > 1 ? ` (${i + 1})` : g.comunidade ? ' (comunidade)' : ''), membros: g.membros, v2: desde(2), v7: desde(7), posts: g.posts_7d || 0, semPost });
    });
  }
  if (!gs.length) return null;
  const total = gs.reduce((a, g) => a + g.membros, 0);
  const t2 = gs.reduce((a, g) => a + (g.v2 || 0), 0), t7 = gs.reduce((a, g) => a + (g.v7 || 0), 0);
  const top = gs.filter((g) => g.v2 > 0).sort((a, b) => b.v2 - a.v2).slice(0, 3);
  const medalha = ['🥇', '🥈', '🥉'];
  const alertas = [];
  gs.forEach((g) => {
    if (g.v2 < 0) alertas.push(`${g.nome}: perdeu ${n(-g.v2)} em 2 dias`);
    if (g.semPost == null) alertas.push(`${g.nome}: nenhum post registrado ainda`);
    else if (g.semPost >= 3) alertas.push(`${g.nome}: sem post há ${g.semPost} dias`);
  });
  const hoje = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'short', day: '2-digit', month: '2-digit' }).format(new Date()).replace('.', '');
  const partes = [
    `👥 *Raio-X dos grupos dos clientes* · ${hoje}`,
    '',
    `📊 *${n(total)} participantes* em ${gs.length} grupos`,
    `${t2 >= 0 ? '📈' : '📉'} ${sinal(t2)} nos últimos 2 dias · ${sinal(t7)} na semana`,
  ];
  if (top.length) partes.push('', '🏆 *Quem mais cresceu*', ...top.map((g, k) => `${medalha[k]} ${g.nome} · ${sinal(g.v2)}`));
  if (alertas.length) partes.push('', '⚠️ *Atenção*', ...alertas.map((a) => '• ' + a));
  partes.push('', '📋 *Grupo a grupo* (participantes · 2 dias · posts na semana)',
    ...gs.sort((a, b) => b.membros - a.membros).map((g) => `${seta(g.v2)} ${g.nome} · *${n(g.membros)}* · ${g.v2 == null ? 'nova contagem' : sinal(g.v2)} · ${g.posts} posts`));
  partes.push('', 'Grupo que cresce é oferta que chega mais longe. Bora divulgar o link nos stories, no encarte e nos anúncios 🚀', '', '_Fiscal · GST_');
  return partes.join('\n');
}

// ---------- fila de envio (agentes agendados e rotina das 20h) ----------
async function despacharFila() {
  const pend = await sb('whatsapp_fila?select=id,destino,equipe_id,tipo,texto&status=eq.pendente&created_at=gte.' + new Date(Date.now() - 864e5).toISOString() + '&order=created_at&limit=10');
  const out = [];
  for (const m of pend) {
    const pegou = await sb('whatsapp_fila?id=eq.' + m.id + '&status=eq.pendente', { method: 'PATCH', body: { status: 'enviando' }, prefer: 'return=representation' });
    if (!pegou.length) continue;
    try {
      let numero, texto = m.texto;
      if (m.destino === 'lead') { // follow-up de lead da campanha: o número vem da ficha do lead, nunca de fora
        const L = require('./_leads.js');
        const f = m.tipo === 'followup_lead' ? await L.prepararFollowup(m.texto) : null;
        if (!f) { await sb('whatsapp_fila?id=eq.' + m.id, { method: 'PATCH', body: { status: 'enviado', erro: 'não enviado: o lead respondeu ou saiu do follow-up', enviado_em: new Date().toISOString() } }); out.push({ id: m.id, ok: true }); continue; }
        const j = await enviarWhats(f.telefone, f.texto);
        const id = j && (j.messageid || j.id || (j.key && j.key.id) || (j.message && (j.message.messageid || j.message.id)));
        await L.registrarFollowup(f, id);
        await sb('whatsapp_fila?id=eq.' + m.id, { method: 'PATCH', body: { status: 'enviado', enviado_em: new Date().toISOString() } });
        out.push({ id: m.id, ok: true });
        continue;
      }
      if (m.destino.startsWith('contato:')) { // contato de cliente autorizado pelo Oscar: o número vem de configuracoes.contatos_externos, nunca da fila
        const [cfgc] = await sb('configuracoes?select=valor&chave=eq.contatos_externos');
        const lista = cfgc ? JSON.parse(cfgc.valor) : {};
        numero = lista[m.destino.slice(8)];
        if (!numero) throw new Error('contato externo não cadastrado: ' + m.destino.slice(8));
      } else if (m.destino === 'grupo_interno') numero = (await grupoInterno()).id;
      else if (m.destino === 'equipe') { // privado de alguém da equipe (só por ordem do Oscar/Jéssica)
        const p = await sb('equipe?select=whatsapp&ativo=eq.true&id=eq.' + encodeURIComponent(m.equipe_id || ''));
        numero = p[0] && p[0].whatsapp;
        if (!numero) throw new Error('sem WhatsApp cadastrado para essa pessoa');
      } else {
        if (!['oscar', 'jessica'].includes(m.destino)) throw new Error('destino desconhecido: ' + m.destino);
        const p = await sb('equipe?select=whatsapp&comanda_agente=eq.true&nome=eq.' + encodeURIComponent(m.destino === 'oscar' ? 'Oscar' : 'Jéssica'));
        numero = p[0] && p[0].whatsapp;
        if (!numero) throw new Error('sem WhatsApp cadastrado para ' + m.destino);
      }
      if (m.tipo === 'tarefas_equipe') texto = await montarTarefasEquipe(await base(), null, 'rotina');
      if (m.tipo === 'relatorio_anuncios') { const B = await base(); const c = B.clientes.find((x) => x.id === m.texto); texto = c ? await montarRelatorioAnuncios(c) : 'cliente não encontrado'; }
      if (m.tipo === 'grupos_clientes') {
        texto = await montarGruposClientes(await base());
        if (!texto) { await sb('whatsapp_fila?id=eq.' + m.id, { method: 'PATCH', body: { status: 'enviado', erro: 'sem grupos: não enviado', enviado_em: new Date().toISOString() } }); out.push({ id: m.id, ok: true }); continue; }
      }
      if (m.tipo === 'leads_dia') texto = await require('./_leads.js').montarLeadsDia();
      if (m.tipo === 'comercial') texto = await montarComercial(await base(), m.equipe_id);
      if (m.tipo === 'tarefas_pessoa') {
        texto = await montarTarefasPessoa(await base(), m.equipe_id);
        if (!texto) { await sb('whatsapp_fila?id=eq.' + m.id, { method: 'PATCH', body: { status: 'enviado', erro: 'sem tarefa aberta: não enviado', enviado_em: new Date().toISOString() } }); out.push({ id: m.id, ok: true }); continue; }
      }
      if (m.tipo === 'ronda_ofertas') {
        texto = await montarRondaOfertas(await base(), m.destino === 'equipe' ? m.equipe_id : null);
        if (!texto) { await sb('whatsapp_fila?id=eq.' + m.id, { method: 'PATCH', body: { status: 'enviado', erro: 'sem clientes desta pessoa: não enviado', enviado_em: new Date().toISOString() } }); out.push({ id: m.id, ok: true }); continue; }
      }
      await enviarWhats(numero, String(texto).slice(0, 60000));
      await sb('whatsapp_fila?id=eq.' + m.id, { method: 'PATCH', body: { status: 'enviado', enviado_em: new Date().toISOString() } });
      out.push({ id: m.id, ok: true });
    } catch (e) {
      await sb('whatsapp_fila?id=eq.' + m.id, { method: 'PATCH', body: { status: 'erro', erro: String(e.message || e).slice(0, 300) } });
      out.push({ id: m.id, ok: false });
    }
  }
  return out;
}

module.exports = { montarGruposClientes, responder, executar, base, despacharFila, grupoInterno, uaz, montarRondaOfertas };
