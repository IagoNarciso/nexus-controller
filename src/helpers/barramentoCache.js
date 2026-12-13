const EventEmitter = require('events');

const canalCompartilhado = globalThis.__NEXUS_BARRAMENTO_CACHE__ || new EventEmitter();
if (!globalThis.__NEXUS_BARRAMENTO_CACHE__) {
  canalCompartilhado.setMaxListeners(50);
  globalThis.__NEXUS_BARRAMENTO_CACHE__ = canalCompartilhado;
}

const EVENTO_INVALIDACAO_CACHE = 'nexus:cache:invalidar';

function publicar(payload = {}) {
  canalCompartilhado.emit(EVENTO_INVALIDACAO_CACHE, {
    id: payload.id || null,
    email: payload.email ? String(payload.email).toLowerCase().trim() : null,
    timestamp: Date.now(),
  });
}

function assinar(handler) {
  if (typeof handler !== 'function') {
    throw new Error('O handler de assinatura do barramento precisa ser uma função.');
  }
  canalCompartilhado.on(EVENTO_INVALIDACAO_CACHE, handler);
  return () => canalCompartilhado.off(EVENTO_INVALIDACAO_CACHE, handler);
}

module.exports = {
  publicar,
  assinar,
};