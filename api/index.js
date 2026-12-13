const crypto = require('crypto');
const app = require('../src/server.js');

function normalizarCaminho(urlOriginal = '') {
  const semQuery = String(urlOriginal).split('?')[0];
  return semQuery
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi, '/:id')
    .replace(/\/\d+/g, '/:id');
}

module.exports = (req, res) => {
  const inicioMs = Date.now();
  const requestId =
    req.headers?.['x-request-id'] ||
    req.headers?.['x-vercel-id'] ||
    crypto.randomUUID();

  res.setHeader('X-Request-Id', requestId);

  res.on('finish', () => {
    const duracaoMs = Date.now() - inicioMs;
    const caminho = normalizarCaminho(req.originalUrl || req.url);
    console.log(
      JSON.stringify({
        requestId,
        method: req.method,
        path: caminho,
        status: res.statusCode,
        durationMs: duracaoMs,
      })
    );
  });

  return app(req, res);
};