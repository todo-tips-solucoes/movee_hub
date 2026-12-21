/**
 * chat-conversa-abrir — a conversa da CONTA no Chat Externo do CMV (um contato, um ticket), comum ao APP
 * (routes/motorista-chat.js), ao HUB "Chamar motorista" (routes/hub-chat-app.js) e ao refix do webhook (decidirTroca).
 * Planos: docs/plans/chat-motorista/PLANO-CHAMAR-MOTORISTA.md (R1–R3) e PLANO-CONTATO-UNICO.md (0144, trava 17/12).
 *
 * `porta` = as RPCs já amarradas à identidade de quem chama (app: claim motoristaCnpj; hub: p_conta + permissão):
 *   { abrir(), registrar({c,h}), fixado(ticketId, setorEfetivo), liberar(), marcar('encerrado'|'validado'), descartar(h) }
 *
 * Entrada nova (conta sem conversa): reserva → entrada SEM telefone (R1) → registrar → ler canal → fixar setor → gravar
 * → ENCERRAR (R2, só o app). Conversa existente em OUTRO setor: lerTicket → decidirTroca → updateAPI só em 'mover' → grava
 * o setor efetivo. Mesmo setor com canal validado: 0 chamadas ao CMV. Canal que o CMV não conhece mais: descarta e entra de novo.
 * `equipe` (hub "Chamar motorista", operador 20/12): lê sempre o ticket no CMV e o deixa em AGUARDANDO no setor, sem atendente
 * — entrada nova não é encerrada e ticket encerrado (no setor ou movido para ele) reabre na mesma chamada do updateAPI.
 * O `h` é credencial: nunca vai a log; quem chama decide se o devolve (só o app, ao dono).
 */
'use strict';

const { CmvErro, montarNomeContato } = require('./cmv-client');

const TENTATIVAS_OCUPADA = 8; // 8 x 1 s: cobre uma abertura concorrente (≈5 chamadas ao CMV)
const RETRY_EM_ABERTURA = 5;
// Calibração: revalidar o canal reaproveitado no CMV quando a última confirmação passou disto. Menor = motorista preso
// menos tempo num canal apagado no CMV; maior = menos chamadas ao CMV por abertura.
const REVALIDAR_APOS_MS = 60 * 60 * 1000;

/** Recusa decidida aqui (não é do CMV nem do banco): a rota responde com o código e o Retry-After. */
class ErroAbertura extends Error {
  constructor(codigo, retryAfter) {
    super(codigo);
    this.name = 'ErroAbertura';
    this.codigo = codigo;
    this.retryAfter = retryAfter;
  }
}

const TOKENS = new Set(['CHAT_INDISPONIVEL', 'SETOR_NAO_PERMITIDO', 'RESERVA_PERDIDA', 'PERMISSAO_NEGADA', 'VALIDACAO']);
/** Token de negócio levantado pela RPC (`message` do PostgREST) ou null (infra). */
function tokenDoErro(e) {
  try {
    const m = String(JSON.parse(String((e && e.body) || '')).message || '');
    return TOKENS.has(m) ? m : null;
  } catch {
    return null;
  }
}

/**
 * Teto de entradas em memória (janela deslizante). → { ok, retryAfter } e consome a vaga quando ok.
 * ponytail: memória do processo, vale para 1 réplica do backend (mesmo precedente do limitador do cmv-client);
 * com 2+ réplicas o teto real multiplica — mover para o banco (contador por minuto) se escalar.
 */
function criarTetoEntradas(max, janelaMs, agora = Date.now) {
  const marcas = [];
  return function podeEntrar() {
    const t = agora();
    while (marcas.length && marcas[0] <= t - janelaMs) marcas.shift();
    if (marcas.length >= max) return { ok: false, retryAfter: Math.max(1, Math.ceil((marcas[0] + janelaMs - t) / 1000)) };
    marcas.push(t);
    return { ok: true, retryAfter: 0 };
  };
}

/**
 * Regra de troca de setor (operador, 17/12 — sem exceção; "Retornar ao mesmo atendente" desligado em todos os setores).
 * ticket = cliente.lerTicket() → { acao: 'nada'|'mover'|'recusar', situacao: 'aqui'|'em_atendimento'|'aguardando' }.
 *   no setor pedido → nada · encerrado → mover (app: segue encerrado; equipe: reabre em Aguardando)
 *   · aberto, ou aguardando com dono → recusar em_atendimento
 *   · sem setor e sem dono → mover · aguardando sem dono em outro setor → recusar aguardando (D5).
 *   Ticket desconhecido (null) → erro: nada se move (fail-closed).
 */
function decidirTroca(ticket, setorPedido) {
  if (!ticket) throw new CmvErro('negocio', 'TICKET_NAO_ENCONTRADO', 0);
  if (ticket.queueId === setorPedido) return { acao: 'nada', situacao: 'aqui' };
  if (ticket.status === 'closed') return { acao: 'mover', situacao: 'aqui' };
  // Sem setor e sem dono só o admin vê: entrada cujo fixar falhou ou reabertura antes do refix. Mover não tira de ninguém.
  if (ticket.queueId === null && ticket.userId === null) return { acao: 'mover', situacao: 'aqui' }; // guarda:TROCA-SEM-SETOR
  if (ticket.status === 'pending' && ticket.userId === null) return { acao: 'recusar', situacao: 'aguardando' }; // guarda:TROCA-AGUARDANDO
  return { acao: 'recusar', situacao: 'em_atendimento' }; // open, aguardando com dono ou status desconhecido
}

/**
 * → { c, h, ticketId, reutilizada, situacao, setorAtualId, emAtendimento } (emAtendimento: no setor pedido, já com alguém).
 * `nota` = texto fixo (sem dado pessoal) da transferência.
 * Erros: ErroAbertura (CONVERSA_EM_ABERTURA, HUB_SEM_VAGA), CmvErro (CMV), erro da RPC.
 */
async function abrirConversa({
  porta, cliente, setorId, nota, dormir, equipe = false, podeEntrar = () => ({ ok: true, retryAfter: 0 }), agora = Date.now, log = console,
}) {
  async function esperarLivre() {
    let r = await porta.abrir();
    for (let i = 0; r.estado === 'ocupada' && i < TENTATIVAS_OCUPADA; i += 1) {
      await dormir(1000);
      r = await porta.abrir();
    }
    if (r.estado === 'ocupada') throw new ErroAbertura('CONVERSA_EM_ABERTURA', RETRY_EM_ABERTURA);
    return r;
  }

  // Só o 404 conta como "o CMV não conhece mais este canal": do canal (lerConfigCanal → null) ou do ticket (lerTicket → null,
  // medido em 18/12: contato apagado no CMV = canal 200 e ticket 404). Qualquer outra recusa, 429/5xx
  // ou corpo ilegível SOBE: descartar é destrutivo (contato e ticket novos, ticket antigo sem vínculo), então na dúvida
  // o canal fica.
  const lerCanal = (conv) => cliente.lerConfigCanal(conv.c, conv.h);
  // Mesma condição em que a RPC abrir deixou a reserva da conta com esta requisição (0144).
  const trocaPendente = (conv) => conv.fixar !== false || conv.setorAtualId !== setorId;

  // null = o CMV não conhece mais este canal (reaproveitado).
  async function concluir(conv, reutilizada) {
    let ticketId = conv.ticketId ?? null;
    // equipe (hub): o setor gravado no hub é espelho; a equipe só recebe 'aqui' com o CMV confirmando.
    const trocar = reutilizada && (trocaPendente(conv) || equipe);
    const validadoEm = Date.parse(conv.validadoEm ?? '');
    const revalidar = reutilizada && !(validadoEm > agora() - REVALIDAR_APOS_MS);
    if (!reutilizada || revalidar || conv.fixar !== false || (trocar && !ticketId)) {
      const cfg = await lerCanal(conv);
      if (!cfg) {
        if (reutilizada) return null;
        throw new CmvErro('negocio', 'CANAL_SEM_TICKET', 0); // canal recém-aberto: fica registrado; o próximo abrir re-tenta
      }
      ticketId = cfg.ticketId ?? ticketId;
      if (!ticketId && (!reutilizada || trocar)) throw new CmvErro('negocio', 'CANAL_SEM_TICKET', 0);
      if (reutilizada && !trocar) {
        // Achado 18/12: apagar o CONTATO no CMV apaga o ticket, mas o canal segue 200. Só o ticket diz que morreu.
        if (ticketId && !(await cliente.lerTicket(ticketId))) return null; // guarda:TICKET-APAGADO-REVALIDA
        await porta.marcar('validado');
      }
    }
    const feito = (situacao, setorAtualId, emAtendimento = false) => ({
      c: conv.c, h: conv.h, ticketId, reutilizada, situacao, setorAtualId, emAtendimento,
    });

    if (!reutilizada) { // entrada nova: o ticket acabou de nascer pela página de entrada
      await cliente.fixarSetorTicket(ticketId, setorId, equipe ? nota : undefined, { aguardando: equipe });
      await porta.fixado(ticketId, setorId);
      if (conv.encerrar) {
        // Só na MESMA requisição da entrada: re-tentar depois pode encerrar um atendimento em que o motorista ou o
        // atendente já escreveu (some da fila). Falhou → fica um ticket vazio em Aguardando (mal menor, medido sem dano).
        try {
          await cliente.encerrarTicket(ticketId);
          await porta.marcar('encerrado');
        } catch (e) {
          log.warn(`[chat-conversa] encerrar=falhou codigo=${(e && e.codigo) || (e && e.name) || 'erro'}`);
        }
      }
      return feito('aqui', setorId);
    }
    if (!trocar) return feito('aqui', setorId);

    const ticket = await cliente.lerTicket(ticketId);
    if (!ticket) return null; // 404 do ticket (contato apagado no CMV): descarta o canal e entra de novo // guarda:TICKET-APAGADO-TROCA
    const d = decidirTroca(ticket, setorId);
    // equipe: encerrado já no setor pedido também volta para Aguardando (a equipe chamou para atender) // guarda:EQUIPE-REABRE
    const reabrir = equipe && d.acao === 'nada' && ticket.status === 'closed';
    // ponytail: entre o GET e o updateAPI (ms) alguém pode aceitar o ticket e o userId:null o devolveria à fila; o webhook
    // mede (corrida=movido_com_dono). Fechar a janela exigiria condição no próprio CMV, que a API não oferece.
    if (d.acao === 'mover' || reabrir) await cliente.fixarSetorTicket(ticketId, setorId, nota, { aguardando: equipe });
    // recusado: vale o setor que o CMV diz (ticket sem setor → fica a intenção gravada)
    const efetivo = d.acao === 'recusar' ? (ticket.queueId ?? conv.setorAtualId) : setorId;
    await porta.fixado(ticketId, efetivo);
    if (d.acao === 'recusar') log.info(`[chat-conversa] troca=recusada situacao=${d.situacao}`);
    const comAlguem = d.acao === 'nada' && !reabrir && !(ticket.status === 'pending' && ticket.userId === null);
    return feito(efetivo === setorId ? 'aqui' : d.situacao, efetivo, comAlguem);
  }

  // Conversa existente: se esta requisição segura a reserva da conta, falha a solta (o próximo toque não espera 45 s).
  async function reaproveitar(conv) {
    try {
      return await concluir(conv, true);
    } catch (e) {
      if (trocaPendente(conv)) await porta.liberar().catch(() => {});
      throw e;
    }
  }

  async function entrar(r) {
    const vaga = podeEntrar();
    if (!vaga.ok) {
      await porta.liberar().catch(() => {}); // a próxima tentativa não espera a reserva de 45 s
      throw new ErroAbertura('HUB_SEM_VAGA', vaga.retryAfter);
    }
    let canal;
    try {
      canal = await cliente.abrirConversaCanal({ nome: montarNomeContato(r.nome, r.cpf).nome }); // R1: nunca o telefone
    } catch (e) {
      await porta.liberar().catch(() => {});
      throw e;
    }
    try { // canal válido gravado JÁ (sem ticket): falha adiante não cria outro ticket na próxima tentativa
      await porta.registrar(canal);
    } catch (e) {
      if (tokenDoErro(e) !== 'RESERVA_PERDIDA') throw e;
      const venceu = await porta.abrir(); // reserva expirou e outra requisição registrou: entrega a conversa dela
      const feito = venceu.estado === 'pronta' ? await reaproveitar(venceu) : null;
      if (!feito) throw e;
      return feito;
    }
    return concluir({ ...canal, fixar: true, encerrar: !equipe }, false); // guarda:EQUIPE-NAO-ENCERRA
  }

  for (let volta = 0; ; volta += 1) {
    const r = await esperarLivre();
    if (r.estado !== 'pronta') return entrar(r);
    const feito = await reaproveitar(r);
    if (feito) return feito;
    if (volta > 0) {
      if (trocaPendente(r)) await porta.liberar().catch(() => {});
      throw new CmvErro('negocio', 'CANAL_SEM_CONVERSA', 0);
    }
    // Achado de 16/12: contato/conversa apagados no CMV → o canal gravado leva a "Conversa não encontrada" para sempre.
    await porta.descartar(r.h);
    log.info('[chat-conversa] canal=descartado motivo=cmv_nao_conhece');
  }
}

module.exports = { abrirConversa, decidirTroca, criarTetoEntradas, tokenDoErro, ErroAbertura, REVALIDAR_APOS_MS };
