# Escritório Virtual GST — como o sistema funciona

Guia para qualquer pessoa ou IA que precise manter ou continuar o sistema. Atualizado em 17/11/2026.

Este repositório é **público**. Aqui não vão senhas, chaves, tokens nem dados de clientes. Os dados ficam no banco (Supabase, acesso fechado) e as chaves ficam nas variáveis de ambiente da Vercel.

## Peças

| Peça | Onde | Para quê |
| --- | --- | --- |
| Site e escritório | Vercel, este repositório (`public/`) | `agenciagst.com.br` e o painel `agenciagst.com.br/escritorio` |
| API | `public/api/*.js` (funções da Vercel; arquivos que começam com `_` não viram rota) | Login, dados do painel, WhatsApp, agente |
| Banco | Supabase, projeto `gst-marketing` | Clientes, equipe, tarefas, diário, ofertas, anúncios, fila de WhatsApp, rotinas |
| WhatsApp | Uazapi (instância do número do Fiscal) | Recebe mensagens (webhook) e envia |
| Agente "Fiscal" | `public/api/_agente.js`, usa a API da Anthropic | Responde no privado (Oscar e Jéssica), no grupo interno e nos grupos de cliente |
| Rotinas agendadas | Parte no Claude (tarefas agendadas), parte no `pg_cron` do Supabase | Fotografia do Meta, resumos, notas, ronda de ofertas, lista das 20h |

## Arquivos principais

- `public/escritorio.html`: o painel inteiro (abas Painel, Hoje, Por pessoa, Clientes, Diário, Mapa, Anúncios, Financeiro; pasta do cliente; arrastar tarefa entre pessoas; busca).
- `public/api/escritorio.js`: API do painel (`?acao=dados`, `tarefa`, `nova`, `oferta`, `pasta_cliente`, `anuncios`, `diario`, `financeiro`, `foto`, login por código no WhatsApp). A equipe (papel `equipe`) nunca recebe mensalidade, receita, lucro, sócio nem lançamentos financeiros.
- `public/api/whatsapp.js`: webhook da Uazapi. Grava tudo em `whatsapp_mensagens`; atende Oscar/Jéssica no privado (texto e, do Oscar, áudio transcrito); atende quem marca o Fiscal no grupo interno e nos grupos de cliente; conclui o encarte quando o designer avisa "ofertas aprovadas"; `?acao=despachar` envia a fila.
- `public/api/_agente.js`: o Fiscal (ferramentas, regras e textos dos três modos: privado, grupo interno, grupo de cliente), montagem da lista das 20h, da ronda das ofertas e do relatório do comercial, e o despacho da fila.

## Variáveis de ambiente (Vercel) — só os nomes

`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (ou `SUPABASE_SECRET_KEY`), `UAZAPI_URL`, `UAZAPI_TOKEN`, `ANTHROPIC_API_KEY`, `AGENTE_MODELO` (opcional), `OPENAI_API_KEY` (transcrição de áudio e reserva do Fiscal), `OPENAI_TRANSCRICAO_MODELO` (opcional), `OPENAI_AGENTE_MODELO` (opcional, padrão `gpt-4.1`), `ESCRITORIO_SEGREDO`, `ESCRITORIO_SENHA`, `ESCRITORIO_SENHA_EQUIPE`, `META_PIXEL_ID`, `META_CAPI_TOKEN`, `META_TEST_EVENT_CODE`.

Os valores ficam só na Vercel. Nunca no código, no chat ou em documento.

## Banco (tabelas principais)

- `clientes` (inclui `contas_meta`, `whatsapp_grupo_id`, `pasta_drive`, `tipo_servico`), `equipe` (inclui `whatsapp`, `acesso` admin/equipe/nenhum), `cliente_responsaveis` (quem cuida de cada área de cada cliente).
- `tarefas` (gatilhos: validação, histórico, libera dependentes ao concluir, diário), `ofertas`, `reunioes`, `diario`.
- `processos`: base de conhecimento e a "pasta" de cada cliente (fluxo de trabalho, ficha de tráfego).
- `meta_snapshot` / view `meta_ultimo`: fotografia das contas de anúncio; função `gst_meta_registrar(jsonb)` grava e gera alertas.
- `whatsapp_mensagens`, `whatsapp_fila` (destinos `oscar`, `jessica`, `grupo_interno`, `equipe` + `equipe_id`, `contato:<chave>` com o número em `configuracoes.contatos_externos`): tudo o que sai pelo WhatsApp passa pela fila; um gatilho com `pg_net` chama `/api/whatsapp?acao=despachar`.
- `configuracoes` (chave/valor: grupo interno, ids do Fiscal, câmbio etc.), `notas_fiscais`, `verba_movimentos`.
- `rotinas_agendadas`: **cópia das instruções de todas as rotinas agendadas** (ver abaixo).
- Radar de Concorrência: `radar_concorrentes` (concorrentes de cada cliente: página da Meta, place_id do Google, slug do Tiendeo), `radar_coletas` (fotografia semanal de cada concorrente: anúncios ativos e novos, nota Google, encartes, preços) e `radar_relatorios` (leitura escrita para o cliente; com `publicado` = true aparece no portal, seção "Radar da concorrência", via `gst_portal_concorrencia`). Nada de observação interna em `radar_relatorios`: o cliente lê.
- `portal_raio_x`: última resposta de cada pergunta do Raio-X, uma linha por cliente (usada na nota de preenchimento). O histórico mora em `raiox_ciclos`.
- `raiox_ciclos`: Raio-X em ciclos, um por cliente, tipo (`mensal` `AAAA-MM` ou `trimestral` `AAAA-T1..T4`) e referência. O mensal pede o fechamento do mês anterior e o parcial do mês (`cupons_AAAA_MM`...); número informado num ciclo posterior ao mês é fechado, no próprio mês é parcial, e o fechado vence (`gst_loja_historico`). O portal lê com `gst_raiox_estado(codigo)` e grava com `gst_raiox_salvar` (parcial ou concluindo). Correção depois de concluído vai para `raiox_alteracoes`. Ciclos abrem sozinhos (`gst_raiox_abrir`, todo dia 0h10 e quando o cliente entra).
- `raiox_acoes`: propostas de ação. Ao concluir ou corrigir um ciclo o banco chama `/api/raiox-ia` (chave `comentarios_ia_chave`); falhou, `gst_raiox_fila` tenta de novo a cada 15 min, até 3 vezes. A IA (`public/api/_raiox.js`) só propõe a partir de um trecho literal da resposta ou de uma queda calculada; número fora dos dados e atribuição de resultado ao marketing são barrados. Nota de satisfação gera ação por regra fixa. Só a gestão aprova; aprovada pode virar tarefa (`chave_deduplicacao` = `raiox:<id>`) e comentário no indicador (`portal_comentarios`). `visibilidade = interna` nunca publica (trava no banco). A tarefa ligada manda no andamento (gatilho `gst_raiox_tarefa`).
- `portal_comentarios`: comentário estratégico e plano de ação de cada indicador do portal, por cliente, indicador (`indicador` = `data-ind` do cartão em `portal.html`) e período. Mês é `AAAA-MM` (o "Este mês" vira o mês fechado); períodos móveis (`ultimos_7`...) guardam a janela em `ref_inicio`/`ref_fim` e aparecem por até 7 dias depois dela. Cadastro no escritório (Portal clientes > Comentários); o portal lê com `gst_portal_comentarios(codigo)`. Excluir só marca `excluido_em`; versões anteriores ficam em `portal_comentarios_versoes`. Indicador novo: basta o cartão ter `data-ind` e `data-rot`. Migration em `supabase/migrations/`.
- Comentários com IA: `public/api/_comentarios.js` calcula os números de cada indicador, o modelo só interpreta (`COMENTARIOS_MODELO` opcional) e uma conferência barra número fora dos dados e assunto interno. Roda às 8h35 (`gst_comentarios_ia()`, pg_cron) nos portais com `portal_acessos.comentarios_ia` ligado, só quando os números mudaram, ou pelo botão no escritório. Texto da equipe (`origem` = `equipe`) nunca é sobrescrito, e o que a equipe apaga não volta. `clientes.verba_mensal` = referência de anúncios por mês; `verba_tipo` diz se é `combinada` com o cliente ou só a `media` já investida (o texto muda).
- `portal_pesquisas`: resultado consolidado de pesquisas com os clientes do supermercado (contagens por pergunta, respostas por dia, comentários agrupados, produtos pedidos, próximos passos) em `dados` (jsonb). Com `publicado` = true, a mais recente aparece no portal, painel "Pesquisa com clientes" (módulo `pesquisa` em `portal_acessos.portal_modulos`), via `gst_portal_modulos`. O cliente lê: nada de observação interna e nenhum dado pessoal de quem respondeu.
- Portal de artistas (módulo `artistas` em `portal_acessos.portal_modulos`): o portal vira uma aba por artista, sem os painéis de supermercado. `portal_artistas` (uma linha por aba; só aparece com `publicado` = true), `portal_artista_pracas` (cada praça, com os ids das campanhas do Meta e os lugares), `portal_artista_bilheteria` (uma linha por praça e dia, acumulado, só pagantes; a última é a atual e a anterior dá a variação) e `portal_artista_gasto` (gasto por campanha e dia; o total é a soma dos dias). A rotina grava com `gst_artista_gasto_registrar(slug, linhas)` e o portal lê com `gst_portal_artistas`. Para incluir um artista novo: uma linha em `portal_artistas`, as praças e o histórico de gasto. `portal_artista_atualizacoes` alimenta a Linha do tempo (tipo `feito` = o que a GST fez por data; tipo `pendente` = o que falta em cada campanha, ex.: pixel; pendência resolvida vira `visivel` = false). A aba segue o padrão do relatório HTML da GST (cartões, comparativo, insights calculados na hora e oportunidades de `portal_artistas.leitura`, que somem depois de 7 dias). O cliente lê: nada de observação interna, e todos com o link veem todas as abas.
- Painel de humanização (`/humanizacao`, API `/api/humanizacao`): `hum_mercados`, `hum_usuarios` (login de cada mercado, senha em bcrypt; usuário `adm` é o administrador), `hum_sessoes`, `hum_itens` (status de cada missão), `hum_ofertas` (ofertas da semana), `hum_prazos` (só o admin altera; os prazos padrão do mês ficam no `humanizacao.html`, campo `defaults`) e `hum_historico`. Tudo só pelas funções `gst_hum_login`, `gst_hum_estado`, `gst_hum_salvar` e `gst_hum_sair`. Roteiros, stories e lista de fotos ficam no próprio `humanizacao.html`; a atualização do mês troca só esse arquivo, os checks continuam no banco.
- Sorteio Natal G2: `g2_sorteio_natal` (cadastros de cupom da página `/natalg2`, fotos no bucket privado `sorteio-g2`), configuração em `configuracoes.g2_sorteio_natal`; resumo diário às 20h por `gst_sorteio_g2_enviar_resumo()` (pg_cron) para o Oscar e para os contatos de `configuracoes.contatos_externos`.

## Rotinas agendadas

| Rotina | Quando (Brasília) | Onde roda |
| --- | --- | --- |
| Resumo da manhã (Oscar e Jéssica) | seg a sáb, 7h04 | Claude |
| Fotografia Meta Ads | 7h52, 11h52, 15h52, 19h52 | Claude (só leitura no Meta) |
| Limpeza da pasta de ofertas de um cliente | 5h41 | Claude (Google Drive) |
| Pedido de notas ao contador | dias 1 e 15, 7h36 | Claude |
| Reuniões do dia viram tarefas (Tactiq) | seg a sáb, 19h40 | Claude |
| Ronda das ofertas no privado de cada responsável | 12h | `pg_cron` + código |
| Relatório do comercial no privado da especialista | 19h | `pg_cron` + código |
| Lista de tarefas por pessoa no grupo interno | 20h | `pg_cron` + código |

As instruções completas de cada uma estão na tabela `rotinas_agendadas` do Supabase (coluna `instrucoes`), porque citam clientes e pastas. Para recriar em outra plataforma: `select nome, agenda, conectores, instrucoes from rotinas_agendadas order by slug;` e agende cada texto como uma tarefa diária de um agente que tenha acesso ao Supabase (e ao Meta Ads, Tactiq ou Google Drive, conforme a coluna `conectores`). As do `pg_cron` já rodam no próprio Supabase e não dependem de IA.

**Ao mudar uma rotina no Claude, atualize a linha correspondente em `rotinas_agendadas`.**

## Regras que o sistema segue

- O Fiscal só manda mensagem para Oscar, Jéssica e o grupo interno por conta própria. No privado de alguém da equipe, só quando Oscar ou Jéssica mandam. Em grupo de cliente, só respondendo a quem o chamou (equipe cadastrada, conferida pelo número) ou com prévia e confirmação do Oscar/Jéssica.
- No grupo de cliente o Fiscal só vê aquele cliente e nunca fala de mensalidade, cobrança, nota, lucro, sócio ou custo da equipe. A equipe só pode registrar e ajustar tarefas; feedback de números é só para Oscar e Jéssica.
- A fotografia do Meta é só leitura: nunca cria, pausa ou edita campanha.
- Demanda comercial/financeira da loja é área `comercial`: clientes do Venda Todo Dia com a especialista comercial; os demais com "Comercial · Dimas".
- Sem métricas de horas da equipe (são autônomos).

## Como continuar com outra IA ou pessoa

1. Dê acesso a este repositório, ao projeto do Supabase e à Vercel (as chaves já estão lá).
2. Peça para ler este arquivo e a tabela `rotinas_agendadas`.
3. Recrie as rotinas que rodam no Claude na nova ferramenta (ou num servidor com agendador), usando as instruções salvas.
4. O Fiscal no WhatsApp continua funcionando sozinho. Ele usa a Anthropic (Claude) e, se ela falhar (sem crédito, fora do ar), passa sozinho para a OpenAI (GPT) com a mesma conversa e as mesmas ferramentas (`public/api/_llm.js`). Mantenha crédito nas duas contas. Para trocar de modelo, use as variáveis `AGENTE_MODELO` e `OPENAI_AGENTE_MODELO`.
