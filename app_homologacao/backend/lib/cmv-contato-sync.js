/**
 * cmv-contato-sync.js — worker único dos contatos do CMV (chat-motorista, FASE 4).
 *
 * A cada tick (30 s, dentro do processo do backend): reivindica contas pendentes da outbox
 * (`hub_cmv_contato_reivindicar` — única RPC que entrega CPF, só com a claim `cmvSyncWorker`), cria/atualiza
 * o contato no CMV com "<nome> — CPF <cpf>" e registra o resultado. Ao fim: expurgo do dedupe do webhook e
 * alertas por e-mail (erros acumulados; webhook mudo).
 *
 * Único emissor da claim `cmvSyncWorker`. Nome/CPF/telefone ficam só em variáveis locais: nunca em log.
 * Log só: `[cmv-sync] ciclo processadas=N falhas=M` e avisos fixos.
 */

'use strict';

const crypto = require('node:crypto');
const { hubPostgrestRequest } = require('./hub-postgrest');
const { enviarEmail } = require('./resend-email');
const { clienteCmv, CmvErro, montarNomeContato } = require('./cmv-client');

const TICK_INTERVALO_MS = 30 * 1000;
const LOTE = 50; // teto da RPC (least(p_limite, 50))
const MAX_LOTES_POR_CICLO = 100; // rede de segurança contra loop
const PAUSA_ENTRE_CONTAS_MS = 1000;
const REALERTA_MS = 6 * 60 * 60 * 1000;

const claimsWorker = { cmvSyncWorker: true };

const rpcPadrao = (nome, args) => hubPostgrestRequest(`rpc/${nome}`, 'POST', args, claimsWorker);
const dormirPadrao = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Sincroniza UMA conta. Nunca lança. `linha` = { nome, telefone, cpf, contato_ref }.
 * @returns {Promise<{situacao:'sincronizado',contatoRef:string,cpfPendente:boolean}|{situacao:'falha',erroCodigo:string}>}
 */
async function sincronizarConta(linha, { cliente }) {
  try {
    const { nome, cpfPendente } = montarNomeContato(linha.nome, linha.cpf);
    const cpf = cpfPendente ? null : linha.cpf;
    let id = linha.contato_ref ?? null;
    if (id === null) id = await cliente.buscarContato(linha.telefone);
    if (id !== null) {
      await cliente.atualizarContato({ id, nome, numero: linha.telefone, cpf });
    } else {
      const criado = await cliente.criarContato({ nome, numero: linha.telefone, cpf });
      id = criado.id;
      // R5: criou mas a resposta não trouxe id — NÃO repete o POST (duplicaria o contato)
      if (id === null) return { situacao: 'falha', erroCodigo: 'CONTATO_SEM_ID' };
      // o CMV já tinha o contato (não criou): aplica o nome "Nome — CPF" no existente
      if (criado.jaExistia) await cliente.atualizarContato({ id, nome, numero: linha.telefone, cpf });
    }
    return { situacao: 'sincronizado', contatoRef: String(id), cpfPendente };
  } catch (e) {
    return { situacao: 'falha', erroCodigo: e instanceof CmvErro ? e.codigo : 'CMV_INDISPONIVEL' };
  }
}

const idade = (iso, agora) => agora - new Date(iso).getTime();

/**
 * Pura. `saude` = retorno de `hub_cmv_saude` (camelCase). Devolve os motivos de alerta a disparar.
 */
function avaliarAlertas(saude, { agora = Date.now(), horasWebhook = 24 } = {}) {
  const motivos = [];
  const reAlertar = (em) => !em || idade(em, agora) > REALERTA_MS;
  if (saude.comErro > saude.alertaErroQtd && reAlertar(saude.alertaErroEm)) motivos.push('erro');
  if (
    saude.webhookUltimoEm
    && idade(saude.webhookUltimoEm, agora) > horasWebhook * 3600 * 1000
    && reAlertar(saude.alertaWebhookEm)
  ) motivos.push('webhook');
  return motivos;
}

function ddmmhhmm(iso) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(iso)).replace(', ', ' ');
}

/** Envia (se há destinatário) e SEMPRE carimba o alerta no banco; falha de e-mail não derruba o ciclo. */
async function dispararAlertas(motivos, saude, { rpc, enviar, leaseToken, destinatario }) {
  for (const motivo of motivos) {
    if (destinatario) {
      const msg = motivo === 'erro'
        ? {
          assunto: '[Chat do app] Contas com erro no contato do CMV',
          texto: `${saude.comErro} contas estão com erro ao criar o contato no CMV. Veja em Chat do app no hub.`,
        }
        : {
          assunto: '[Chat do app] O CMV parou de avisar respostas',
          texto: `Nenhum aviso do webhook do CMV desde ${ddmmhhmm(saude.webhookUltimoEm)}. Confira o webhook da conexão App Motorista.`,
        };
      try {
        await enviar({ para: destinatario, assunto: msg.assunto, texto: msg.texto });
      } catch { /* enviarEmail não lança; defesa extra */ }
    }
    await rpc('hub_cmv_alerta_registrar', { p_lease: leaseToken, p_motivo: motivo, p_com_erro: saude.comErro });
  }
}

/**
 * Um ciclo completo. `estado.avisouDesligado` evita repetir o log de cliente desligado a cada tick.
 */
// Um token por processo: o lease de controle é retomado pelo mesmo dono a cada tick (revisão adversarial A1).
const TOKEN_PROCESSO = crypto.randomUUID();

async function executarCiclo({
  rpc = rpcPadrao, cliente = clienteCmv(), dormir = dormirPadrao, leaseToken = TOKEN_PROCESSO,
  agora = Date.now(), env = process.env, enviar = enviarEmail, log = console, estado = {},
} = {}) {
  if (!cliente.ativo()) {
    if (!estado.avisouDesligado) {
      log.info('[cmv-sync] cliente desligado; fila aguardando');
      estado.avisouDesligado = true;
    }
    return { processadas: 0, falhas: 0, desligado: true };
  }
  estado.avisouDesligado = false;

  let processadas = 0;
  let falhas = 0;
  for (let lotes = 0; lotes < MAX_LOTES_POR_CICLO; lotes += 1) {
    // eslint-disable-next-line no-await-in-loop
    const linhas = (await rpc('hub_cmv_contato_reivindicar', { p_lease: leaseToken, p_limite: LOTE })) || [];
    for (let i = 0; i < linhas.length; i += 1) {
      const linha = linhas[i];
      // eslint-disable-next-line no-await-in-loop
      if (processadas + falhas > 0) await dormir(PAUSA_ENTRE_CONTAS_MS);
      try {
        // eslint-disable-next-line no-await-in-loop
        const r = await sincronizarConta(linha, { cliente });
        // eslint-disable-next-line no-await-in-loop
        await rpc('hub_cmv_contato_registrar', {
          p_conta_id: linha.conta_motorista_id,
          p_lease: leaseToken,
          p_situacao: r.situacao,
          p_contato_ref: r.contatoRef ?? null,
          p_cpf_pendente: r.cpfPendente ?? false,
          p_erro_codigo: r.erroCodigo ?? null,
        });
        if (r.situacao === 'sincronizado') processadas += 1; else falhas += 1;
      } catch {
        falhas += 1; // uma conta com problema (ex.: registrar falhou) não para o lote; o lease dela vence sozinho
      }
    }
    if (linhas.length === 0) break; // lote parcial não é fila vazia: a RPC não devolve as inelegíveis que varreu (A2)
  }

  await rpc('hub_cmv_expurgar', {});
  const saude = await rpc('hub_cmv_saude', {});
  if (saude) {
    const motivos = avaliarAlertas(saude, { agora, horasWebhook: Number(env.CMV_ALERTA_WEBHOOK_HORAS) || 24 });
    await dispararAlertas(motivos, saude, { rpc, enviar, leaseToken, destinatario: env.CMV_ALERTA_EMAIL || '' });
  }
  log.info(`[cmv-sync] ciclo processadas=${processadas} falhas=${falhas}`);
  return { processadas, falhas };
}

let emCurso = false;
let timer = null;
const estadoTick = {};

function iniciarTick({ intervaloMs = TICK_INTERVALO_MS, ...deps } = {}) {
  if (timer) return timer;
  const tick = async () => {
    if (emCurso) return;
    emCurso = true;
    try {
      await executarCiclo({ ...deps, estado: estadoTick });
    } catch {
      // detalhe da exceção pode carregar corpo de resposta (dado pessoal): só o aviso fixo
      console.error('[cmv-sync] ciclo falhou');
    } finally {
      emCurso = false;
    }
  };
  tick();
  timer = setInterval(tick, intervaloMs);
  timer.unref();
  return timer;
}

function pararTick() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = {
  sincronizarConta, executarCiclo, avaliarAlertas, dispararAlertas, iniciarTick, pararTick,
  TICK_INTERVALO_MS, LOTE,
};
