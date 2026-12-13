const rateLimit = require('express-rate-limit');

function lerLimiteEnv(nomeVar, padrao) {
  const bruto = Number(process.env[nomeVar]);
  return Number.isFinite(bruto) && bruto > 0 ? bruto : padrao;
}

// Limitador estrito para a operação de login (compartilhado entre aliases de login)
const limiterLogin = rateLimit({
  windowMs: lerLimiteEnv('RATE_LIMIT_LOGIN_WINDOW_MS', 15 * 60 * 1000),
  max: lerLimiteEnv('RATE_LIMIT_LOGIN_MAX', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Muitas tentativas de início de sessão a partir deste IP. Tente novamente após 15 minutos.'
  }
  // Em múltiplas instâncias, conecte um store compartilhado (ex.: RedisStore)
});

// Limitador específico para recuperação de senha / conta
const limiterRecuperacao = rateLimit({
  windowMs: lerLimiteEnv('RATE_LIMIT_RECOVERY_WINDOW_MS', 15 * 60 * 1000),
  max: lerLimiteEnv('RATE_LIMIT_RECOVERY_MAX', 5),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Muitas solicitações de recuperação a partir deste IP. Tente novamente após 15 minutos.'
  }
  // Em múltiplas instâncias, conecte um store compartilhado (ex.: RedisStore)
});

// Limitador geral para rotas da API
const limiterGeral = rateLimit({
  windowMs: lerLimiteEnv('RATE_LIMIT_GERAL_WINDOW_MS', 1 * 60 * 1000),
  max: lerLimiteEnv('RATE_LIMIT_GERAL_MAX', 120),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Demasiadas requisições. Por favor, aguarde um momento.'
  }
});

module.exports = {
  limiterLogin,
  limiterRecuperacao,
  limiterGeral
};