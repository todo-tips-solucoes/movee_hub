/**
 * chat-conversa-abrir — abertura da conversa conta×setor no Chat Externo do CMV, comum ao APP
 * (routes/motorista-chat.js) e ao HUB "Chamar motorista" (routes/hub-chat-app.js).
 * Plano: docs/plans/chat-motorista/PLANO-CHAMAR-MOTORISTA.md (F2, Revisão 16/12 R1–R3, Achado de 16/12).
 *
 * `porta` = as RPCs já amarradas à identidade de quem chama (app: claim motoristaCnpj; hub: p_conta + permissão):
 *   { abrir(), registrar({c,h}), fixado(ticketId), liberar(), marcar('encerrado'|'validado'), descartar(h) }
 *
 * Fluxo da entrada nova: reserva → entrada SEM telefone (R1) → registrar → ler ticket → fixar setor → gravar → ENCERRAR (R2).
 * Canal reaproveitado: revalidado no CMV quando a última validação é velha; o CMV não conhece mais → descarta e entra de novo.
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
 * → { c, h, ticketId, reutilizada }. Erros: ErroAbertura (CONVERSA_EM_ABERTURA, HUB_SEM_VAGA), CmvErro (CMV), erro da RPC.
 */
async function abrirConversa({
  porta, cliente, setorId, dormir, podeEntrar = () => ({ ok: true, retryAfter: 0 }), agora = Date.now, log = console,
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

  // Só o 404 conta como "o CMV não conhece mais este canal" (lerConfigCanal → null). Qualquer outra recusa, 429/5xx
  // ou corpo ilegível SOBE: descartar é destrutivo (contato e ticket novos, ticket antigo sem vínculo), então na dúvida
  // o canal fica. HIPÓTESE a medir no deploy: o canal apagado no CMV responde 404.
  const lerCanal = (conv) => cliente.lerConfigCanal(conv.c, conv.h);

  // Fixa o setor e encerra (R2) — idempotente e retentável. null = o CMV não conhece mais este canal (reaproveitado).
  async function concluir(conv, reutilizada) {
    let ticketId = conv.ticketId ?? null;
    const validadoEm = Date.parse(conv.validadoEm ?? '');
    const revalidar = reutilizada && !(validadoEm > agora() - REVALIDAR_APOS_MS);
    if (conv.fixar !== false || revalidar) {
      const cfg = await lerCanal(conv);
      if (!cfg) {
        if (reutilizada) return null;
        throw new CmvErro('negocio', 'CANAL_SEM_TICKET', 0); // canal recém-aberto: fica registrado; o próximo abrir re-tenta
      }
      if (conv.fixar !== false) {
        if (!cfg.ticketId) throw new CmvErro('negocio', 'CANAL_SEM_TICKET', 0);
        ticketId = cfg.ticketId;
        await cliente.fixarSetorTicket(ticketId, setorId);
        await porta.fixado(ticketId); // grava ticket + setor_fixado + validado_em
      } else {
        await porta.marcar('validado');
      }
    }
    if (!reutilizada && conv.encerrar && ticketId) {
      // Só na MESMA requisição da entrada: re-tentar depois pode encerrar um atendimento em que o motorista ou o
      // atendente já escreveu (some da fila). Falhou → fica um ticket vazio em Aguardando (mal menor, medido sem dano).
      try {
        await cliente.encerrarTicket(ticketId);
        await porta.marcar('encerrado');
      } catch (e) {
        log.warn(`[chat-conversa] encerrar=falhou codigo=${(e && e.codigo) || (e && e.name) || 'erro'}`);
      }
    }
    return { c: conv.c, h: conv.h, ticketId, reutilizada };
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
      const feito = venceu.estado === 'pronta' ? await concluir(venceu, true) : null;
      if (!feito) throw e;
      return feito;
    }
    return concluir({ ...canal, fixar: true, encerrar: true }, false);
  }

  for (let volta = 0; ; volta += 1) {
    const r = await esperarLivre();
    if (r.estado !== 'pronta') return entrar(r);
    const feito = await concluir(r, true);
    if (feito) return feito;
    if (volta > 0) throw new CmvErro('negocio', 'CANAL_SEM_CONVERSA', 0);
    // Achado de 16/12: contato/conversa apagados no CMV → o canal gravado leva a "Conversa não encontrada" para sempre.
    await porta.descartar(r.h);
    log.info('[chat-conversa] canal=descartado motivo=cmv_nao_conhece');
  }
}

module.exports = { abrirConversa, criarTetoEntradas, tokenDoErro, ErroAbertura, REVALIDAR_APOS_MS };
