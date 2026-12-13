const { supabase, supabaseAdmin } = require('../config/supabase');
const barramentoCache = require('../helpers/barramentoCache');

const dbClient = supabaseAdmin || supabase;

const cacheSessao = new Map();
const validacoesEmAndamento = new Map();

const METODOS_SENSIVEIS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const TETO_CACHE_MS = 60 * 1000;

let desinscreverBarramento = null;

function extrairToken(req) {
  let token = null;
  const authHeader = req.headers?.authorization || req.headers?.Authorization;

  if (authHeader && typeof authHeader === 'string') {
    const parts = authHeader.trim().split(/\s+/);
    if (parts.length === 2 && /^Bearer$/i.test(parts[0])) {
      token = parts[1];
    } else if (parts.length === 1) {
      token = parts[0];
    }
  }

  if ((!token || token === 'null' || token === 'undefined') && req.headers?.cookie) {
    const match = req.headers.cookie.match(
      /(?:^|;\s*)(?:token|access_token|supabase_token|nexus_token)=([^;]*)/
    );
    if (match) {
      token = decodeURIComponent(match[1]);
    }
  }

  if (!token) return null;
  token = token.replace(/^["']|["']$/g, '').trim();
  if (!token || token === 'null' || token === 'undefined') return null;

  return token;
}

function isOperacaoSensivel(req) {
  const metodo = String(req.method || '').toUpperCase();
  if (METODOS_SENSIVEIS.has(metodo)) return true;

  const url = String(req.originalUrl || req.url || '');
  return /\/(usuarios|utilizadores|permissoes|roles|empresas|configuracoes|admin|seed)/i.test(url);
}

function isErroIndisponibilidadeProvedor(err, authResult) {
  const mensagem = String(err?.message || authResult?.error?.message || '').toLowerCase();
  const status = Number(err?.status || authResult?.error?.status || 0);

  if (status >= 500 || status === 502 || status === 503 || status === 504) return true;
  return (
    mensagem.includes('fetch failed') ||
    mensagem.includes('network') ||
    mensagem.includes('timeout') ||
    mensagem.includes('econnrefused') ||
    mensagem.includes('enotfound') ||
    mensagem.includes('service unavailable') ||
    mensagem.includes('bad gateway')
  );
}

function calcularExpiracaoCacheMs(user, token) {
  const agoraMs = Date.now();
  let expMs = null;

  if (user?.expires_at) {
    const parsed =
      typeof user.expires_at === 'number'
        ? user.expires_at > 1e12
          ? user.expires_at
          : user.expires_at * 1000
        : Date.parse(user.expires_at);
    if (Number.isFinite(parsed)) expMs = parsed;
  }

  if (!expMs && token && token.split('.').length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
      if (typeof payload?.exp === 'number' && Number.isFinite(payload.exp)) {
        expMs = payload.exp * 1000;
      }
    } catch (_) {
      expMs = null;
    }
  }

  if (!expMs || expMs <= agoraMs) return 0;
  return Math.min(expMs - agoraMs, TETO_CACHE_MS);
}

async function buscarVinculoAtivo(userId, emailConfirmado) {
  let { data: usuarioDb, error } = await dbClient
    .from('usuarios')
    .select('id, nome, email, empresa, empresa_id, cargo, cnpj, regiao, ativo')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    throw error;
  }

  if (!usuarioDb && emailConfirmado) {
    const resEmail = await dbClient
      .from('usuarios')
      .select('id, nome, email, empresa, empresa_id, cargo, cnpj, regiao, ativo')
      .ilike('email', String(emailConfirmado).trim())
      .maybeSingle();

    if (resEmail.error) throw resEmail.error;
    usuarioDb = resEmail.data || null;
  }

  if (!usuarioDb) {
    return { erroStatus: 403, erroMsg: 'Usuário sem vínculo cadastrado no sistema.' };
  }

  if (usuarioDb.ativo !== true) {
    return { erroStatus: 403, erroMsg: 'O acesso desta conta encontra-se desativado.' };
  }

  if (!usuarioDb.empresa || !String(usuarioDb.empresa).trim()) {
    return { erroStatus: 403, erroMsg: 'Usuário sem vínculo ativo com empresa.' };
  }

  if (!usuarioDb.cargo || !String(usuarioDb.cargo).trim()) {
    return { erroStatus: 403, erroMsg: 'Usuário sem cargo ou permissão atribuída.' };
  }

  return {
    userObj: {
      id: usuarioDb.id,
      sub: usuarioDb.id,
      userId: usuarioDb.id,
      nome: usuarioDb.nome,
      email: usuarioDb.email || emailConfirmado || null,
      empresa: usuarioDb.empresa,
      empresa_id: usuarioDb.empresa_id || null,
      cargo: usuarioDb.cargo,
      cnpj: usuarioDb.cnpj || '',
      regiao: usuarioDb.regiao || '',
      ativo: true,
      user_metadata: {
        nome: usuarioDb.nome,
        empresa: usuarioDb.empresa,
        empresa_id: usuarioDb.empresa_id || null,
        cargo: usuarioDb.cargo,
        cnpj: usuarioDb.cnpj || '',
        regiao: usuarioDb.regiao || '',
      },
    },
  };
}

async function resolverUsuarioPorToken(token) {
  let authResult;
  try {
    authResult = await dbClient.auth.getUser(token);
  } catch (err) {
    return {
      erroStatus: 503,
      erroMsg: 'Provedor de autenticação temporariamente indisponível.',
    };
  }

  const user = authResult?.data?.user || null;
  if (!user || !user.id || authResult?.error) {
    if (isErroIndisponibilidadeProvedor(null, authResult)) {
      return {
        erroStatus: 503,
        erroMsg: 'Provedor de autenticação temporariamente indisponível.',
      };
    }
    return { erroStatus: 401, erroMsg: 'Token inválido ou expirado.' };
  }

  try {
    const vinculo = await buscarVinculoAtivo(user.id, user.email);
    if (vinculo.erroStatus) {
      return vinculo;
    }

    const ttlMs = calcularExpiracaoCacheMs(user, token);
    return {
      userObj: vinculo.userObj,
      expiresAt: ttlMs > 0 ? Date.now() + ttlMs : 0,
    };
  } catch (err) {
    return {
      erroStatus: 503,
      erroMsg: 'Falha temporária ao validar vínculo do usuário.',
    };
  }
}

function limparCacheLocal(identificador) {
  if (!identificador) {
    cacheSessao.clear();
    return;
  }

  const idAlvo = typeof identificador === 'object' ? identificador.id : identificador;
  const emailAlvo =
    typeof identificador === 'object' && identificador.email
      ? String(identificador.email).toLowerCase().trim()
      : typeof identificador === 'string' && identificador.includes('@')
        ? identificador.toLowerCase().trim()
        : null;

  for (const [chaveToken, valor] of cacheSessao.entries()) {
    const u = valor?.userObj;
    const correspondeId = idAlvo && (u?.id === idAlvo || u?.userId === idAlvo);
    const correspondeEmail =
      emailAlvo && u?.email && String(u.email).toLowerCase().trim() === emailAlvo;

    if (correspondeId || correspondeEmail) {
      cacheSessao.delete(chaveToken);
    }
  }
}

if (!desinscreverBarramento && barramentoCache?.assinar) {
  desinscreverBarramento = barramentoCache.assinar((payload) => {
    limparCacheLocal(payload);
  });
}

const autenticarToken = async (req, res, next) => {
  const token = extrairToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Token não fornecido.' });
  }

  const ignorarCache = isOperacaoSensivel(req);

  try {
    if (!ignorarCache && cacheSessao.has(token)) {
      const itemCache = cacheSessao.get(token);
      if (itemCache.expiresAt && Date.now() < itemCache.expiresAt && itemCache.userObj?.ativo === true) {
        req.user = itemCache.userObj;
        return next();
      }
      cacheSessao.delete(token);
    }

    let promessaValidacao = validacoesEmAndamento.get(token);
    if (!promessaValidacao) {
      promessaValidacao = resolverUsuarioPorToken(token);
      validacoesEmAndamento.set(token, promessaValidacao);
    }

    let resultado;
    try {
      resultado = await promessaValidacao;
    } finally {
      validacoesEmAndamento.delete(token);
    }

    if (resultado.erroStatus) {
      return res.status(resultado.erroStatus).json({ error: resultado.erroMsg });
    }

    if (!ignorarCache && resultado.expiresAt && resultado.expiresAt > Date.now()) {
      cacheSessao.set(token, {
        userObj: resultado.userObj,
        expiresAt: resultado.expiresAt,
      });
    }

    req.user = resultado.userObj;
    return next();
  } catch (err) {
    console.error('🔥 [AUTH INSPECTOR] Erro no middleware:', err);
    return res.status(503).json({ error: 'Erro temporário ao validar autenticação.' });
  }
};

autenticarToken.limparCache = async (identificador, { propagar = false } = {}) => {
  limparCacheLocal(identificador);
  if (propagar && barramentoCache?.publicar) {
    const payload =
      typeof identificador === 'object' && identificador !== null
        ? identificador
        : {
            id: identificador && !String(identificador).includes('@') ? identificador : null,
            email: identificador && String(identificador).includes('@') ? identificador : null,
          };
    barramentoCache.publicar(payload);
  }
};

autenticarToken.limparCacheLocal = limparCacheLocal;

module.exports = autenticarToken;