// Leitura dos setores do CMV com cache de 60 s e single-flight — um módulo, dois usos (hub-chat-app e
// motorista-chat). Falha não é cacheada; `forcar` ignora o cache (validar um setor recém-criado).
'use strict';

const { clienteCmv } = require('./cmv-client');

const TTL_MS = 60 * 1000;
const porCliente = new WeakMap();

function criarLeitorSetores(cliente, { ttlMs = TTL_MS, agora = Date.now } = {}) {
  let cache = null; // { em, lista }
  let voo = null;
  return {
    async listar({ forcar = false } = {}) {
      if (!forcar && cache && agora() - cache.em < ttlMs) return cache.lista;
      if (voo && !forcar) return voo;
      const p = cliente.listarSetores().then((lista) => {
        cache = { em: agora(), lista };
        return lista;
      }).finally(() => { if (voo === p) voo = null; });
      voo = p;
      return p;
    },
  };
}

/** Leitor compartilhado por cliente (o do processo, em produção). */
function leitorSetores(cliente = clienteCmv()) {
  if (!porCliente.has(cliente)) porCliente.set(cliente, criarLeitorSetores(cliente));
  return porCliente.get(cliente);
}

module.exports = { criarLeitorSetores, leitorSetores };
