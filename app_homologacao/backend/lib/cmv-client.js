// Cliente da API do CMV (Chat Master Veloz) — único ponto do backend que fala com ela nesta
// feature. Contrato: docs/specs/chat-motorista/contracts/cmv-api.md.
//
// Regras duras: nenhuma exceção do transporte propaga (vira CmvErro); o log nunca leva URL com
// corpo, token, cabeçalho, nome, telefone ou CPF; a mensagem de erro do CMV nunca é guardada.

const https = require('node:https');
const crypto = require('node:crypto');

class CmvErro extends Error {
  constructor(tipo, codigo, status) {
    super(codigo);
    this.name = 'CmvErro';
    this.tipo = tipo; // 'negocio' | 'indisponivel'
    this.codigo = codigo;
    this.status = status;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REF_C = /^[0-9A-Za-z_-]{1,64}$/;
const REF_H = /^[0-9A-Za-z]{16,64}$/;

// Página do Chat Externo. Fixa (não env): o app só aceita ESTE host/caminho (frontend_motorista/lib/chat-externo.ts).
const PAGINA_CANAL = 'https://app.chatmasterveloz.com/chat/index.html';

// --- funções puras -----------------------------------------------------------------------------

function extrairLista(corpo) {
  let lista = null;
  if (Array.isArray(corpo)) lista = corpo;
  else if (corpo && typeof corpo === 'object') {
    for (const k of ['queues', 'data', 'rows']) {
      if (Array.isArray(corpo[k])) {
        lista = corpo[k];
        break;
      }
    }
  }
  if (!lista) return [];
  const saida = [];
  for (const it of lista) {
    if (!it || typeof it !== 'object') continue;
    const nome = typeof (it.name ?? it.nome) === 'string' ? (it.name ?? it.nome).trim() : '';
    if (Number.isInteger(it.id) && it.id > 0 && nome) saida.push({ id: it.id, nome });
  }
  return saida;
}

function idValido(v) {
  if (Number.isInteger(v) && v > 0) return v;
  if (typeof v === 'string' && /^[0-9A-Za-z_-]{1,64}$/.test(v)) return v;
  return null;
}

/** Só a ESTRUTURA de uma resposta (nomes de campo e código ERR_), nunca valores: diagnóstico sem PII. */
function formatoDaResposta(corpo) {
  if (corpo === null || typeof corpo !== 'object') return `tipo=${corpo === null ? 'null' : typeof corpo}`;
  if (Array.isArray(corpo)) return `tipo=array tam=${corpo.length}`;
  const campos = (o) => Object.keys(o).filter((k) => /^[A-Za-z_]{1,32}$/.test(k)).slice(0, 12).join(',') || '-';
  const sub = Object.entries(corpo)
    .filter(([k, v]) => /^[A-Za-z_]{1,32}$/.test(k) && v && typeof v === 'object' && !Array.isArray(v))
    .slice(0, 3).map(([k, v]) => ` ${k}.campos=${campos(v)}`).join('');
  const err = typeof corpo.error === 'string' && /^ERR_[A-Z_]{1,64}$/.test(corpo.error) ? ` cmv=${corpo.error}` : '';
  return `campos=${campos(corpo)}${sub}${err}`;
}

function extrairId(corpo) {
  if (!corpo || typeof corpo !== 'object') return null;
  for (const c of [corpo.id, corpo.contact?.id, corpo.data?.id]) {
    const id = idValido(c);
    if (id !== null) return id;
  }
  return null;
}

/** CPF → '000.000.000-00' ou null (só aceita 11 dígitos). */
function formatarCpf(cpf) {
  const d = String(cpf ?? '').replace(/\D/g, '');
  if (d.length !== 11) return null;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}

function montarNomeContato(nome, cpf) {
  const base = String(nome ?? '').trim().replace(/\s+/g, ' ');
  const fmt = formatarCpf(cpf);
  return { nome: `${base} — ${fmt ? `CPF ${fmt}` : 'CPF pendente'}`, cpfPendente: !fmt, cpfFormatado: fmt };
}

/** Telefone do webhook → formas com e sem o 9 após o DDD (só números com DDI 55). */
function variantesTelefoneBR(s) {
  const d = String(s ?? '').replace(/\D/g, '');
  if (!d.startsWith('55')) return [];
  if (d.length === 13 && d[4] === '9') return [d, d.slice(0, 4) + d.slice(5)];
  if (d.length === 13) return [d];
  if (d.length === 12) return [d, `${d.slice(0, 4)}9${d.slice(4)}`];
  return [];
}

/** URL do canal para o app (o `h` é credencial: só para o dono da conversa). `api` = base da API, como a página lê. */
function montarUrlCanal(c, h, apiBase) {
  const q = new URLSearchParams({ c, h, api: String(apiBase).replace(/\/+$/, '') });
  return `${PAGINA_CANAL}?${q}`;
}

/** HMAC do webhook (F13): tamanho diferente compara contra o próprio esperado e recusa, sem atalho. */
function assinaturaConfere(corpoBuffer, cabecalho, chave) {
  if (!chave) return false;
  const esperado = Buffer.from('sha256=' + crypto.createHmac('sha256', chave).update(corpoBuffer).digest('hex'));
  const recebido = Buffer.from(typeof cabecalho === 'string' ? cabecalho : '');
  if (recebido.length !== esperado.length) {
    crypto.timingSafeEqual(esperado, esperado);
    return false;
  }
  return crypto.timingSafeEqual(recebido, esperado);
}

// --- cliente -----------------------------------------------------------------------------------

// 429 do CMV: `retryAfter` (segundos, 1..60) vem de retry-after/ratelimit-reset; sem cabeçalho legível, 30.
function segundosDeEspera(headers) {
  const n = Number(headers?.get?.('retry-after') ?? headers?.get?.('ratelimit-reset'));
  return Number.isFinite(n) && n > 0 ? Math.min(Math.ceil(n), 60) : 30;
}

// Código de recusa do CMV no corpo (`{ error: "ERR_..." }`, o mesmo que a página de entrada lê): só o código, nunca texto livre.
const CODIGO_CMV = /^ERR_[A-Z_]{1,64}$/; // sem dígitos: nem um telefone vazaria por aqui

function classificar(status, headers, cmv = '') {
  if (status === 429) return Object.assign(new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 429), { retryAfter: segundosDeEspera(headers) });
  if (status === 401 || status === 403) return new CmvErro('indisponivel', 'CREDENCIAL_RECUSADA', status);
  if (status >= 500) return new CmvErro('indisponivel', 'CMV_INDISPONIVEL', status);
  return Object.assign(new CmvErro('negocio', 'CMV_RECUSOU', status), cmv ? { cmv } : {});
}

function criarClienteCmv({ env = process.env, fetchImpl = fetch, httpsRequest = https.request, log = console } = {}) {
  const base = String(env.CMV_API_BASE_URL || '').replace(/\/+$/, '');
  const token = env.CMV_CHAT_TOKEN || '';
  const timeoutMs = Number(env.CMV_TIMEOUT_MS) > 0 ? Number(env.CMV_TIMEOUT_MS) : 10000;
  const entrada = env.CMV_CHAT_ENTRADA || '';
  const httpsOk = /^https:\/\//i.test(base); // guarda:G-HTTPS
  const ligado = httpsOk && !!token;
  if (base && !httpsOk) log.warn('[cmv] integração desligada: base_url_sem_https');

  const registrar = (operacao, erro) =>
    log.warn(`[cmv] operacao=${operacao} codigo=${erro.codigo} status=${erro.status ?? 0}${erro.cmv ? ` cmv=${erro.cmv}` : ''}`);

  const falhar = (operacao, erro) => {
    registrar(operacao, erro);
    throw erro;
  };

  const headers = () => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });

  // `publica`: rotas da página do Chat Externo (sem Authorization — o token da conexão não sai para elas).
  async function chamar(operacao, metodo, caminho, corpo, { lerCorpo = false, aceita404 = false, publica = false } = {}) {
    let res;
    try {
      res = await fetchImpl(base + caminho, {
        method: metodo,
        headers: publica ? { 'Content-Type': 'application/json' } : headers(),
        body: corpo === undefined ? undefined : JSON.stringify(corpo),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return falhar(operacao, new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 0));
    }
    // Mede o limitador da página de entrada (5/janela por IP; janela desconhecida): só números, cru, sem o teto de 60 s.
    if (res.headers?.get?.('ratelimit-limit') != null) {
      const n = (k) => (/^\d{1,7}$/.test(String(res.headers.get(k) ?? '').trim()) ? String(res.headers.get(k)).trim() : '-');
      log.info(`[cmv] limite operacao=${operacao} status=${res.status} restante=${n('ratelimit-remaining')} reset=${n('ratelimit-reset')}`);
    }
    if (aceita404 && res.status === 404) return null;
    if (res.status < 200 || res.status > 299) {
      let cmv = '';
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        const j = await res.json().catch(() => null);
        cmv = typeof j?.error === 'string' && CODIGO_CMV.test(j.error) ? j.error : '';
      } else {
        try {
          res.body?.cancel?.();
        } catch {
          /* nada */
        }
      }
      return falhar(operacao, classificar(res.status, res.headers, cmv));
    }
    if (!lerCorpo) {
      try {
        res.body?.cancel?.();
      } catch {
        /* nada */
      }
      return true;
    }
    // aceita404: null quer dizer 404 ("não existe"); corpo ilegível num 2xx não pode se passar por isso.
    return res.json().catch(() => (aceita404 ? falhar(operacao, new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 0)) : null));
  }

  // GET com corpo JSON (F11): fetch não permite, por isso https.request (R4).
  function buscarContatoHttp(numero) {
    return new Promise((resolve, reject) => {
      const url = new URL(base + '/api/contacts/single');
      const payload = JSON.stringify({ number: String(numero ?? '').replace(/\D/g, '') });
      const req = httpsRequest(
        url,
        { method: 'GET', headers: { ...headers(), 'Content-Length': Buffer.byteLength(payload) } },
        (res) => {
          const partes = [];
          res.on('data', (c) => partes.push(c));
          res.on('error', () => reject(new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 0)));
          res.on('end', () => {
            if (res.statusCode === 404) return resolve(null);
            if (res.statusCode < 200 || res.statusCode > 299) return reject(classificar(res.statusCode));
            try {
              resolve(JSON.parse(Buffer.concat(partes).toString('utf8')));
            } catch {
              resolve(null);
            }
          });
        },
      );
      req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
      req.on('error', (e) => reject(e instanceof CmvErro ? e : new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 0)));
      req.end(payload);
    });
  }

  const comCpf = (obj, cpf) => {
    const fmt = formatarCpf(cpf);
    return fmt ? { ...obj, cpfcnpj: fmt } : obj;
  };

  return {
    ativo: () => ligado,

    async listarSetores() {
      return extrairLista(await chamar('listarSetores', 'GET', '/api/company/queues', undefined, { lerCorpo: true }));
    },

    async buscarContato(numero) {
      let corpo;
      try {
        corpo = await buscarContatoHttp(numero);
      } catch (e) {
        return falhar('buscarContato', e instanceof CmvErro ? e : new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 0));
      }
      return corpo === null ? null : extrairId(corpo);
    },

    async criarContato({ nome, numero, cpf }) {
      const corpo = await chamar('criarContato', 'POST', '/api/contacts', comCpf({ name: nome, number: numero }, cpf), {
        lerCorpo: true,
      });
      // Contato que o CMV já conhece (casado por lid/altnumber, que a busca por número exato não acha):
      // `{ alreadyExists: true, existingContact: { id, ... } }` — nada foi criado; quem chama atualiza o existente.
      if (corpo?.alreadyExists === true) return { id: idValido(corpo.existingContact?.id), jaExistia: true };
      const id = extrairId(corpo);
      if (id === null) log.warn(`[cmv] criarContato sem id: ${formatoDaResposta(corpo)}`);
      return { id, jaExistia: false };
    },

    async atualizarContato({ id, nome, numero, cpf }) {
      await chamar('atualizarContato', 'POST', '/api/contact/update', comCpf({ id, name: nome, number: numero }, cpf));
    },

    urlCanal: (c, h) => montarUrlCanal(c, h, base),

    // ponytail/Degrau 0: ÚNICO ponto que usa a rota PÚBLICA da página do Chat Externo (a mesma que o formulário
    // chama; sem autenticação, com limitador por origem). ponytail: teto do CMV = 5 entradas/janela POR IP e todo o
    // backend sai de um IP só; estourou → CmvErro 429 (rota devolve 429 CMV_OCUPADO). Upgrade: Degrau 1 (rota autenticada)
    // ou liberar o IP do backend no CMV. Será trocada pela rota autenticada pelo Token da
    // Conexão (Degrau 1, pedido ao CMV) sem tocar nos chamadores.
    // R1 (PLANO-CHAMAR-MOTORISTA, 16/12): entra SEMPRE sem telefone. Com telefone o CMV usa o nome do contato que já
    // tem aquele número (ou o próprio número); sem telefone grava o nome que mandamos ("Nome — CPF ..."), que é o que o
    // atendente busca. Depende de "Permitir entrar sem telefone" ligado na conexão: desligado, toda entrada volta
    // CMV_RECUSOU com cmv=ERR_EXTERNAL_CHAT_ENTRY_PHONE_REQUIRED no log.
    async abrirConversaCanal({ nome }) {
      if (!UUID.test(entrada)) return falhar('abrirConversaCanal', new CmvErro('indisponivel', 'CMV_ENTRADA_AUSENTE', 0));
      const corpo = await chamar(
        'abrirConversaCanal', 'POST', `/external-chat-entrada/${entrada}/conversa`,
        { ddi: '55', telefone: '', semTelefone: true, nome, aceite: true, website: '' },
        { lerCorpo: true, publica: true },
      );
      const c = String(corpo?.c ?? '');
      const h = typeof corpo?.h === 'string' ? corpo.h : '';
      if (!corpo || corpo.success === false || !REF_C.test(c) || !REF_H.test(h)) {
        return falhar('abrirConversaCanal', new CmvErro('negocio', 'CANAL_SEM_CONVERSA', 0));
      }
      return { c, h };
    },

    /** → { ticketId:number|null, status, closed } ou null se o canal não existe (404). O `h` nunca vai a log. */
    async lerConfigCanal(c, h) {
      if (!REF_C.test(String(c)) || !REF_H.test(String(h))) throw new CmvErro('negocio', 'CANAL_INVALIDO', 0);
      const corpo = await chamar('lerConfigCanal', 'GET', `/external-chat-canal/${c}/${h}/config`, undefined, {
        lerCorpo: true, publica: true, aceita404: true,
      });
      if (corpo === null) return null; // 404
      if (typeof corpo !== 'object' || Array.isArray(corpo)) throw new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 0);
      const id = Number(corpo.ticketId);
      return {
        ticketId: Number.isSafeInteger(id) && id > 0 ? id : null,
        status: typeof corpo.status === 'string' ? corpo.status : null,
        closed: corpo.closed === true,
      };
    },

    // Só ticketId e queueId (o resto do ticket não muda); avisa o webhook com origemDoEvento "api". `nota`: texto curto
    // FIXO sem dado pessoal, mostrado à equipe como nota de transferência (campo `notaDeTransferencia`, até 1000).
    // `aguardando` (a equipe chamou pelo hub): na MESMA chamada, o ticket vai para a fila Aguardando do setor, sem atendente.
    async fixarSetorTicket(ticketId, queueId, nota, { aguardando = false } = {}) {
      const corpo = { ticketId: String(ticketId), queueId: String(queueId) };
      if (typeof nota === 'string' && nota.trim()) corpo.notaDeTransferencia = nota.trim().slice(0, 1000);
      if (aguardando) Object.assign(corpo, { status: 'pending', userId: null });
      await chamar('fixarSetorTicket', 'POST', '/api/tickets/updateAPI', corpo);
    },

    /**
     * "API Obter um Ticket" (rota AUTENTICADA, token da conexão) → { status, userId|null, queueId|null } ou null (404).
     * A resposta traz o contato inteiro: só estes 3 campos saem daqui e nada do corpo vai a log (só a estrutura).
     * Status fora de open/pending/closed → CMV_INDISPONIVEL: quem decide a troca falha fechado.
     */
    async lerTicket(ticketId) {
      const id = Number(ticketId);
      if (!Number.isSafeInteger(id) || id <= 0) throw new CmvErro('negocio', 'TICKET_INVALIDO', 0);
      const corpo = await chamar('lerTicket', 'GET', `/api/tickets/${id}`, undefined, { lerCorpo: true, aceita404: true });
      if (corpo === null) return null;
      const status = corpo && typeof corpo === 'object' ? corpo.status : undefined;
      if (!['open', 'pending', 'closed'].includes(status)) {
        log.warn(`[cmv] lerTicket formato inesperado: ${formatoDaResposta(corpo)}`);
        return falhar('lerTicket', new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 0));
      }
      const idOuNull = (v) => {
        const n = typeof v === 'string' && /^[0-9]{1,15}$/.test(v) ? Number(v) : v;
        return Number.isSafeInteger(n) && n > 0 ? n : null;
      };
      return { status, userId: idOuNull(corpo.userId), queueId: idOuNull(corpo.queueId) };
    },

    // R2: encerra o ticket aberto pela entrada ("API Encerrar Ticket", selo Todas, Token da Conexão). Volta para
    // Aguardando quando o motorista escreve; a conclusão da conexão (vazia hoje) sairia ao motorista a cada encerramento.
    async encerrarTicket(ticketId) {
      await chamar('encerrarTicket', 'POST', '/api/messages/finish', { ticketId: String(ticketId) });
    },
  };
}

let instancia;
/** Instância padrão (lazy) lendo process.env. */
function clienteCmv() {
  if (!instancia) instancia = criarClienteCmv();
  return instancia;
}

module.exports = {
  criarClienteCmv,
  clienteCmv,
  CmvErro,
  extrairLista,
  extrairId,
  formatarCpf,
  montarNomeContato,
  variantesTelefoneBR,
  assinaturaConfere,
  montarUrlCanal,
};
