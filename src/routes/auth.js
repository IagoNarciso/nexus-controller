const crypto = require('crypto');
const express = require('express');
const router = express.Router();
const { supabase, supabaseAdmin } = require('../config/supabase');
const autenticarToken = require('../middlewares/auth');
const { limiterLogin, limiterRecuperacao } = require('../middlewares/rateLimiter');
const barramentoCache = require('../helpers/barramentoCache');

const cachePerfil = new Map();
const TETO_CACHE_PERFIL_MS = 60 * 1000;

const COLUNAS_USUARIO_PUBLICAS = 'id, nome, email, cargo, empresa, empresa_id, cnpj, regiao, ativo, data_cadastro';
const COLUNAS_EQUIPE_BASICA = 'id, nome, email, cargo, empresa, empresa_id, regiao, data_cadastro, ativo';
const COLUNAS_EQUIPE_ADMIN = 'id, nome, email, cargo, cpf, data_nascimento, empresa, empresa_id, regiao, data_cadastro, ativo';

const PEPPER_CONVITE = process.env.INVITE_SECRET_PEPPER || process.env.SUPABASE_SERVICE_ROLE_KEY || 'nexus-convite-pepper';

const MATRIZ_ACOES = {
  'equipe:ler': new Set(['administrador', 'admin', 'operador', 'operator']),
  'equipe:dados_sensiveis': new Set(['administrador', 'admin']),
  'equipe:cadastrar': new Set(['administrador', 'admin']),
  'equipe:status': new Set(['administrador', 'admin']),
  'equipe:excluir': new Set(['administrador', 'admin']),
  'recuperacao:gerar': new Set(['administrador', 'admin']),
};

function normalizarEmail(email) {
  return typeof email === 'string' ? email.toLowerCase().trim() : '';
}

function normalizarCargo(cargoBruto) {
  return String(cargoBruto || '').toLowerCase().trim();
}

function isAdministrador(cargoBruto) {
  const c = normalizarCargo(cargoBruto);
  return c === 'administrador' || c === 'admin';
}

function formatarCargo(cargoBruto) {
  const cargoLower = normalizarCargo(cargoBruto);
  if (cargoLower === 'operador' || cargoLower === 'operator') return 'Operador';
  if (cargoLower === 'admin' || cargoLower === 'administrador') return 'Administrador';
  return cargoBruto ? String(cargoBruto).charAt(0).toUpperCase() + String(cargoBruto).slice(1) : null;
}

function possuiPermissaoAcao(acao, cargoBruto) {
  const permitidos = MATRIZ_ACOES[acao];
  if (!permitidos) return false;
  return permitidos.has(normalizarCargo(cargoBruto));
}

function gerarSegredoCriptografico(prefixo = '') {
  const token = crypto.randomBytes(24).toString('hex');
  return prefixo ? `${prefixo}-${token}` : token;
}

function calcularHashSegredo(segredo) {
  return crypto
    .createHmac('sha256', PEPPER_CONVITE)
    .update(String(segredo || '').trim())
    .digest('hex');
}

function hashesIguais(hashEsperado, hashFornecido) {
  if (!hashEsperado || !hashFornecido) return false;
  const bufA = Buffer.from(String(hashEsperado), 'utf8');
  const bufB = Buffer.from(String(hashFornecido), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function limparCachePerfilLocal(identificador) {
  if (!identificador) {
    cachePerfil.clear();
    return;
  }

  const idAlvo = typeof identificador === 'object' ? identificador.id : identificador;
  const emailAlvo =
    typeof identificador === 'object' && identificador.email
      ? normalizarEmail(identificador.email)
      : typeof identificador === 'string' && identificador.includes('@')
        ? normalizarEmail(identificador)
        : null;

  if (idAlvo) {
    cachePerfil.delete(idAlvo);
  }

  for (const [chave, valor] of cachePerfil.entries()) {
    const emailItem = valor?.dados?.email ? normalizarEmail(valor.dados.email) : null;
    if ((idAlvo && (chave === idAlvo || valor?.dados?.id === idAlvo)) || (emailAlvo && emailItem === emailAlvo)) {
      cachePerfil.delete(chave);
    }
  }
}

if (barramentoCache?.assinar) {
  barramentoCache.assinar((payload) => {
    limparCachePerfilLocal(payload);
  });
}

async function invalidarCachesEmTodasInstancias({ id = null, email = null } = {}) {
  limparCachePerfilLocal({ id, email });
  if (autenticarToken?.limparCache) {
    await autenticarToken.limparCache({ id, email }, { propagar: true });
  }
}

function calcularExpPerfilMs(req) {
  const agora = Date.now();
  const expSec = req.user?.exp;
  if (typeof expSec === 'number' && Number.isFinite(expSec)) {
    const expMs = expSec * 1000;
    if (expMs <= agora) return 0;
    return Math.min(expMs - agora, TETO_CACHE_PERFIL_MS);
  }
  return 0;
}

function validarRequisitosSenha(senha) {
  const temTamanho = senha.length >= 6;
  const temMaiuscula = /[A-Z]/.test(senha);
  const temNumero = /[0-9]/.test(senha);
  const temEspecial = /[^A-Za-z0-9]/.test(senha);
  return temTamanho && temMaiuscula && temNumero && temEspecial;
}

async function obterSolicitanteAutorizado(req, acao) {
  const usuarioId = req.user?.id || req.user?.sub || req.user?.userId;
  if (!usuarioId) {
    return { erroStatus: 401, erroMsg: 'Sessão inválida ou não autenticada.' };
  }

  const { data: solicitante, error } = await supabaseAdmin
    .from('usuarios')
    .select('id, nome, email, cargo, role, empresa, empresa_id, cnpj, regiao, ativo')
    .eq('id', usuarioId)
    .maybeSingle();

  if (error) {
    return { erroStatus: 503, erroMsg: 'Falha temporária ao consultar permissão do usuário.' };
  }

  if (!solicitante || solicitante.ativo !== true) {
    return { erroStatus: 403, erroMsg: 'Conta inativa ou sem vínculo válido.' };
  }

  const temEmpresa = Boolean(solicitante.empresa_id || (solicitante.empresa && String(solicitante.empresa).trim()));
  if (!temEmpresa) {
    return { erroStatus: 403, erroMsg: 'Usuário sem vínculo ativo com empresa.' };
  }

  const cargoEfetivo = solicitante.cargo || solicitante.role || req.user?.cargo;
  if (!possuiPermissaoAcao(acao, cargoEfetivo)) {
    return { erroStatus: 403, erroMsg: 'Acesso negado para o seu cargo nesta operação.' };
  }

  return {
    solicitante: {
      ...solicitante,
      cargoEfetivo,
      admin: isAdministrador(cargoEfetivo),
    },
  };
}

function aplicarEscopoEmpresa(query, solicitante) {
  if (solicitante.empresa_id) {
    return query.eq('empresa_id', solicitante.empresa_id);
  }
  return query.eq('empresa', solicitante.empresa);
}

function mesmaEmpresa(origem, alvo) {
  if (!origem || !alvo) return false;
  if (origem.empresa_id && alvo.empresa_id) {
    return String(origem.empresa_id) === String(alvo.empresa_id);
  }
  const empOrigem = origem.empresa_nome || origem.empresa;
  const empAlvo = alvo.empresa_nome || alvo.empresa;
  if (empOrigem && empAlvo) {
    return String(empOrigem).trim().toLowerCase() === String(empAlvo).trim().toLowerCase();
  }
  return false;
}

function sanitizarMembroEquipe(membro, incluirDadosSensiveis) {
  const base = {
    id: membro.id,
    nome: membro.nome,
    email: membro.email,
    cargo: formatarCargo(membro.cargo),
    empresa: membro.empresa,
    empresa_id: membro.empresa_id || null,
    regiao: membro.regiao || '',
    data_cadastro: membro.data_cadastro,
    ativo: membro.ativo !== false,
  };

  if (incluirDadosSensiveis) {
    return {
      ...base,
      cpf: membro.cpf || null,
      data_nascimento: membro.data_nascimento || null,
    };
  }

  return base;
}

async function localizarConviteValido({ codigo, tiposPermitidos, destinatarioEmail = null }) {
  const codigoLimpo = String(codigo || '').trim();
  const hashCandidato = calcularHashSegredo(codigoLimpo);
  const emailAlvo = normalizarEmail(destinatarioEmail);

  const { data: candidatos, error } = await supabaseAdmin
    .from('convites_empresas')
    .select('*')
    .in('tipo', tiposPermitidos)
    .eq('ativo', true);

  if (error || !Array.isArray(candidatos) || candidatos.length === 0) {
    return { convite: null, erro: 'Código inválido, expirado ou já utilizado.' };
  }

  const agora = Date.now();

  const conviteEncontrado = candidatos.find((item) => {
    if (item.expires_at && agora > new Date(item.expires_at).getTime()) {
      return false;
    }

    if (item.status_uso === 'reservado' || item.status_uso === 'consumido') {
      return false;
    }

    const correspondePorHash = item.codigo_hash && hashesIguais(item.codigo_hash, hashCandidato);
    const correspondePorCodigoLegado = !item.codigo_hash && item.codigo === codigoLimpo;
    if (!correspondePorHash && !correspondePorCodigoLegado) {
      return false;
    }

    const destinatarioConvite = normalizarEmail(item.destinatario_email || item.email_destinatario || item.email);
    if (destinatarioConvite && destinatarioConvite !== emailAlvo) {
      return false;
    }

    return true;
  });

  if (!conviteEncontrado) {
    return { convite: null, erro: 'Código inválido, expirado, de outra finalidade ou não vinculado ao destinatário.' };
  }

  return { convite: conviteEncontrado, erro: null };
}

async function reservarConviteAtomicamento(conviteId) {
  const agoraIso = new Date().toISOString();

  const { data: reservadoComStatus, error: errStatus } = await supabaseAdmin
    .from('convites_empresas')
    .update({
      ativo: false,
      status_uso: 'reservado',
      reservado_em: agoraIso,
    })
    .eq('id', conviteId)
    .eq('ativo', true)
    .select('id')
    .maybeSingle();

  if (!errStatus && reservadoComStatus) {
    return { reservado: true, modo: 'status_uso' };
  }

  const { data: reservadoSimples, error: errSimples } = await supabaseAdmin
    .from('convites_empresas')
    .update({ ativo: false })
    .eq('id', conviteId)
    .eq('ativo', true)
    .select('id')
    .maybeSingle();

  if (!errSimples && reservadoSimples) {
    return { reservado: true, modo: 'ativo_only' };
  }

  return { reservado: false, modo: null };
}

async function liberarReservaConvite(conviteId, modo) {
  if (!conviteId) return;
  if (modo === 'status_uso') {
    await supabaseAdmin
      .from('convites_empresas')
      .update({
        ativo: true,
        status_uso: 'disponivel',
        reservado_em: null,
      })
      .eq('id', conviteId);
    return;
  }

  await supabaseAdmin
    .from('convites_empresas')
    .update({ ativo: true })
    .eq('id', conviteId);
}

async function concluirConsumoConvite(conviteId, modo) {
  if (!conviteId || modo !== 'status_uso') return;
  await supabaseAdmin
    .from('convites_empresas')
    .update({
      ativo: false,
      status_uso: 'consumido',
      consumido_em: new Date().toISOString(),
    })
    .eq('id', conviteId);
}

async function buscarUsuarioAuthPorEmail(email) {
  const emailAlvo = normalizarEmail(email);
  if (!emailAlvo) return null;

  let page = 1;
  const perPage = 200;

  while (true) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage });
    if (error) throw error;

    const users = data?.users || [];
    const encontrado = users.find((u) => normalizarEmail(u.email) === emailAlvo);
    if (encontrado) return encontrado;

    if (users.length < perPage) break;
    page += 1;
  }

  return null;
}

router.post('/login', limiterLogin, async (req, res) => {
  const { email, password, senha } = req.body;
  const userPassword = password || senha;

  if (!email || !userPassword) {
    return res.status(400).json({ error: 'E-mail e senha são obrigatórios.' });
  }

  try {
    const emailLimpo = normalizarEmail(email);
    const { data, error } = await supabase.auth.signInWithPassword({
      email: emailLimpo,
      password: userPassword,
    });

    if (error) {
      return res.status(400).json({ error: error.message });
    }

    if (data.user?.id) {
      await invalidarCachesEmTodasInstancias({ id: data.user.id, email: data.user.email });
    }

    const { data: userData } = await supabaseAdmin
      .from('usuarios')
      .select('cargo, empresa, empresa_id, regiao, ativo')
      .eq('id', data.user.id)
      .maybeSingle();

    if (!userData || userData.ativo !== true) {
      return res.status(403).json({
        error: 'O acesso desta conta encontra-se inativo ou pendente de vinculação. Contacte o administrador.',
      });
    }

    const cargoFormatado = formatarCargo(userData?.cargo || data.user?.user_metadata?.cargo);
    const nomeUsuario = data.user?.user_metadata?.nome || data.user?.email?.split('@')[0] || 'Utilizador';

    return res.status(200).json({
      token: data.session.access_token,
      user: data.user,
      nome: nomeUsuario,
      cargo: cargoFormatado,
      empresa: userData.empresa || null,
      empresa_id: userData.empresa_id || null,
    });
  } catch (err) {
    console.error('Erro interno no servidor ao fazer login:', err);
    return res.status(500).json({ error: 'Erro interno no servidor ao fazer login.' });
  }
});

router.post('/register', async (req, res) => {
  const { nome, cnpj, regiao, email, password, senha, codigoConvite } = req.body;
  const userPassword = password || senha;

  if (!email || !userPassword) {
    return res.status(400).json({ error: 'E-mail e senha são obrigatórios.' });
  }

  if (!validarRequisitosSenha(userPassword)) {
    return res.status(400).json({
      error: 'A senha deve conter no mínimo 6 caracteres, 1 letra maiúscula, 1 número e 1 caractere especial.',
    });
  }

  if (!codigoConvite || !String(codigoConvite).trim()) {
    return res.status(403).json({ error: 'O código de convite corporativo é obrigatório.' });
  }

  const emailLimpo = normalizarEmail(email);
  const cnpjLimpo = cnpj ? String(cnpj).replace(/\D/g, '') : '';
  if (cnpjLimpo.length !== 14) {
    return res.status(400).json({ error: 'O CNPJ deve conter exatamente 14 dígitos numéricos válidos.' });
  }

  let reserva = null;
  let conviteIdAlvo = null;
  let usuarioAuthCriadoId = null;

  try {
    const { convite, erro } = await localizarConviteValido({
      codigo: codigoConvite,
      tiposPermitidos: ['registro', 'convite'],
      destinatarioEmail: emailLimpo,
    });

    if (!convite) {
      return res.status(403).json({ error: erro });
    }

    conviteIdAlvo = convite.id;

    const empresaDerivada = convite.empresa_nome || convite.empresa;
    const empresaIdDerivado = convite.empresa_id || null;

    if (!empresaDerivada && !empresaIdDerivado) {
      return res.status(400).json({ error: 'Convite sem vínculo válido com empresa.' });
    }

    reserva = await reservarConviteAtomicamento(convite.id);
    if (!reserva.reservado) {
      return res.status(409).json({ error: 'Este código de convite já está em processamento ou foi utilizado.' });
    }

    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
      email: emailLimpo,
      password: userPassword,
      email_confirm: true,
      user_metadata: {
        nome: nome || 'Utilizador',
        empresa: empresaDerivada,
        empresa_id: empresaIdDerivado,
        cnpj: cnpjLimpo,
        regiao: regiao || convite.regiao || 'Nacional / PR',
        cargo: 'Administrador',
      },
    });

    if (authError || !authData?.user?.id) {
      await liberarReservaConvite(convite.id, reserva.modo);
      return res.status(400).json({ error: authError?.message || 'Falha ao criar conta no provedor de autenticação.' });
    }

    usuarioAuthCriadoId = authData.user.id;

    const payloadUsuario = {
      id: usuarioAuthCriadoId,
      nome: nome || 'Utilizador',
      email: emailLimpo,
      empresa: empresaDerivada,
      ...(empresaIdDerivado ? { empresa_id: empresaIdDerivado } : {}),
      cnpj: cnpjLimpo,
      regiao: regiao || convite.regiao || 'Nacional / PR',
      cargo: 'Administrador',
      data_cadastro: new Date().toISOString(),
      ativo: true,
    };

    const { data: usuarioCriado, error: dbError } = await supabaseAdmin
      .from('usuarios')
      .upsert([payloadUsuario], { onConflict: 'id' })
      .select(COLUNAS_USUARIO_PUBLICAS)
      .single();

    if (dbError) {
      const { error: deleteAuthErr } = await supabaseAdmin.auth.admin.deleteUser(usuarioAuthCriadoId);
      if (deleteAuthErr) {
        await supabaseAdmin
          .from('usuarios')
          .upsert([{
            id: usuarioAuthCriadoId,
            nome: nome || 'Utilizador',
            email: emailLimpo,
            cargo: 'operador',
            ativo: false,
            data_cadastro: new Date().toISOString(),
          }], { onConflict: 'id' });
      }
      await liberarReservaConvite(convite.id, reserva.modo);
      return res.status(400).json({ error: 'Erro ao salvar dados do utilizador: ' + dbError.message });
    }

    await concluirConsumoConvite(convite.id, reserva.modo);

    return res.status(201).json({
      message: 'Conta criada com sucesso!',
      usuario: usuarioCriado,
    });
  } catch (err) {
    if (usuarioAuthCriadoId) {
      await supabaseAdmin.auth.admin.deleteUser(usuarioAuthCriadoId).catch(() => {});
    }
    if (reserva?.reservado && conviteIdAlvo) {
      await liberarReservaConvite(conviteIdAlvo, reserva.modo).catch(() => {});
    }
    console.error('Erro interno no registro:', err);
    return res.status(500).json({ error: 'Erro interno ao criar conta.' });
  }
});

router.post('/recuperar-senha-direta', limiterRecuperacao, async (req, res) => {
  const { email, novaSenha, codigoConvite } = req.body;

  if (!email || !novaSenha || !codigoConvite) {
    return res.status(400).json({ error: 'Preencha o e-mail, a nova senha e o código de recuperação.' });
  }

  if (!validarRequisitosSenha(novaSenha)) {
    return res.status(400).json({
      error: 'A nova senha deve conter no mínimo 6 caracteres, 1 letra maiúscula, 1 número e 1 caractere especial.',
    });
  }

  const emailLimpo = normalizarEmail(email);
  let reserva = null;
  let conviteIdAlvo = null;

  try {
    const { convite, erro } = await localizarConviteValido({
      codigo: codigoConvite,
      tiposPermitidos: ['recuperacao'],
      destinatarioEmail: emailLimpo,
    });

    if (!convite) {
      return res.status(403).json({ error: erro });
    }

    conviteIdAlvo = convite.id;

    const { data: perfilUsuario, error: erroPerfil } = await supabaseAdmin
      .from('usuarios')
      .select('id, email, empresa, empresa_id, ativo')
      .ilike('email', emailLimpo)
      .maybeSingle();

    if (erroPerfil || !perfilUsuario) {
      return res.status(404).json({ error: 'E-mail corporativo não encontrado no sistema.' });
    }

    if (!mesmaEmpresa(convite, perfilUsuario)) {
      return res.status(403).json({ error: 'Chave de recuperação não pertence à empresa do titular.' });
    }

    const utilizadorAuth = await buscarUsuarioAuthPorEmail(emailLimpo);
    if (!utilizadorAuth || utilizadorAuth.id !== perfilUsuario.id) {
      return res.status(404).json({ error: 'Titular da conta não localizado no provedor de autenticação.' });
    }

    reserva = await reservarConviteAtomicamento(convite.id);
    if (!reserva.reservado) {
      return res.status(409).json({ error: 'Esta chave de recuperação já está em uso ou foi consumida.' });
    }

    const { error: updateError } = await supabaseAdmin.auth.admin.updateUserById(utilizadorAuth.id, {
      password: novaSenha,
    });

    if (updateError) {
      await liberarReservaConvite(convite.id, reserva.modo);
      throw updateError;
    }

    await invalidarCachesEmTodasInstancias({
      id: utilizadorAuth.id,
      email: utilizadorAuth.email,
    });

    await concluirConsumoConvite(convite.id, reserva.modo);

    return res.status(200).json({ message: 'Senha redefinida com sucesso! Já pode fazer login.' });
  } catch (err) {
    if (reserva?.reservado && conviteIdAlvo) {
      await liberarReservaConvite(conviteIdAlvo, reserva.modo).catch(() => {});
    }
    console.error('Erro ao redefinir senha diretamente:', err);
    return res.status(500).json({ error: 'Erro interno ao atualizar a senha no servidor.' });
  }
});

router.post('/gerar-chave-recuperacao', autenticarToken, async (req, res) => {
  const { emailDestinatario } = req.body || {};

  try {
    const authCheck = await obterSolicitanteAutorizado(req, 'recuperacao:gerar');
    if (authCheck.erroStatus) {
      console.warn('[RBAC] Bloqueio em /gerar-chave-recuperacao:', {
        status: authCheck.erroStatus,
        motivo: authCheck.erroMsg,
        userId: req.user?.id || null,
        cargoToken: req.user?.cargo || null,
      });
      return res.status(authCheck.erroStatus).json({ error: authCheck.erroMsg });
    }
    const admin = authCheck.solicitante;

    const emailAlvo = normalizarEmail(emailDestinatario);
    if (!emailAlvo) {
      return res.status(400).json({ error: 'Informe o e-mail do destinatário para vincular a chave de recuperação.' });
    }

    const { data: alvoUsuario, error: erroAlvo } = await supabaseAdmin
      .from('usuarios')
      .select('id, email, empresa, empresa_id, ativo')
      .ilike('email', emailAlvo)
      .maybeSingle();

    if (erroAlvo || !alvoUsuario || alvoUsuario.ativo === false) {
      return res.status(404).json({ error: 'Destinatário não encontrado ou inativo na empresa.' });
    }

    if (!mesmaEmpresa(admin, alvoUsuario)) {
      return res.status(403).json({ error: 'Destinatário pertence a outra empresa.' });
    }

    const codigoRecuperacao = gerarSegredoCriptografico('REC');
    const codigoHash = calcularHashSegredo(codigoRecuperacao);
    const dataExpiracao = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    const { error: insertError } = await supabaseAdmin
      .from('convites_empresas')
      .insert([
        {
          codigo_hash: codigoHash,
          empresa_nome: alvoUsuario.empresa || admin.empresa,
          ...(alvoUsuario.empresa_id || admin.empresa_id
            ? { empresa_id: alvoUsuario.empresa_id || admin.empresa_id }
            : {}),
          destinatario_email: emailAlvo,
          tipo: 'recuperacao',
          ativo: true,
          expires_at: dataExpiracao,
          created_at: new Date().toISOString(),
        },
      ]);

    if (insertError) throw insertError;

    return res.status(201).json({
      message: 'Chave de recuperação gerada com sucesso (válida por 24 horas)!',
      codigo: codigoRecuperacao,
      destinatario: emailAlvo,
      expires_at: dataExpiracao,
    });
  } catch (err) {
    console.error('Erro ao gerar chave de recuperação:', err);
    return res.status(500).json({ error: 'Erro interno ao gerar a chave.' });
  }
});

router.get('/perfil', autenticarToken, async (req, res) => {
  try {
    const usuarioId = req.user?.id || req.user?.sub || req.user?.userId;
    const usuarioEmail = req.user?.email;
    const chaveCache = usuarioId || (usuarioEmail ? normalizarEmail(usuarioEmail) : null);

    if (chaveCache && cachePerfil.has(chaveCache)) {
      const itemCache = cachePerfil.get(chaveCache);
      if (itemCache.expiresAt && Date.now() < itemCache.expiresAt && itemCache.dados?.ativo === true) {
        return res.json(itemCache.dados);
      }
      cachePerfil.delete(chaveCache);
    }

    let query = supabaseAdmin.from('usuarios').select(COLUNAS_USUARIO_PUBLICAS);

    if (usuarioId) {
      query = query.eq('id', usuarioId);
    } else if (usuarioEmail) {
      query = query.eq('email', normalizarEmail(usuarioEmail));
    } else {
      return res.status(401).json({ error: 'Nenhum identificador válido encontrado no token.' });
    }

    const { data: usuario, error } = await query.maybeSingle();

    if (error) {
      return res.status(503).json({ error: 'Falha temporária ao consultar o perfil.' });
    }

    if (!usuario) {
      return res.status(403).json({ error: 'Utilizador sem vínculo ativo no sistema.' });
    }

    if (usuario.ativo === false) {
      return res.status(403).json({ error: 'O acesso desta conta encontra-se desativado.' });
    }

    const perfilFormatado = {
      id: usuario.id,
      nome: usuario.nome || 'Utilizador Nexus',
      email: usuario.email,
      cargo: formatarCargo(usuario.cargo),
      empresa: usuario.empresa,
      empresa_id: usuario.empresa_id || null,
      cnpj: usuario.cnpj || '',
      regiao: usuario.regiao || 'Nacional / PR',
      data_cadastro: usuario.data_cadastro,
      ativo: true,
    };

    const ttlMs = calcularExpPerfilMs(req);
    if (chaveCache && ttlMs > 0) {
      cachePerfil.set(chaveCache, { dados: perfilFormatado, expiresAt: Date.now() + ttlMs });
    }

    return res.json(perfilFormatado);
  } catch (err) {
    console.error('Erro interno ao buscar perfil:', err);
    return res.status(503).json({ error: 'Erro temporário ao buscar perfil.' });
  }
});

async function listarEquipeDaEmpresa(req, res) {
  try {
    const authCheck = await obterSolicitanteAutorizado(req, 'equipe:ler');
    if (authCheck.erroStatus) {
      return res.status(authCheck.erroStatus).json({ error: authCheck.erroMsg });
    }
    const solicitante = authCheck.solicitante;
    const incluirDadosSensiveis = possuiPermissaoAcao('equipe:dados_sensiveis', solicitante.cargoEfetivo);

    const colunas = incluirDadosSensiveis ? COLUNAS_EQUIPE_ADMIN : COLUNAS_EQUIPE_BASICA;
    const queryEquipe = aplicarEscopoEmpresa(
      supabaseAdmin.from('usuarios').select(colunas),
      solicitante
    );

    const { data: equipe, error: erroEquipe } = await queryEquipe.order('nome', { ascending: true });

    if (erroEquipe) {
      return res.status(400).json({ error: erroEquipe.message });
    }

    const equipeSanitizada = (equipe || []).map((membro) =>
      sanitizarMembroEquipe(membro, incluirDadosSensiveis)
    );

    return res.status(200).json(equipeSanitizada);
  } catch (err) {
    console.error('Erro interno ao listar equipa:', err);
    return res.status(500).json({ error: 'Erro interno no servidor.' });
  }
}

router.get('/equipe', autenticarToken, listarEquipeDaEmpresa);
router.get('/', autenticarToken, listarEquipeDaEmpresa);

router.patch('/status/:id', autenticarToken, async (req, res) => {
  const { id } = req.params;
  const { ativo } = req.body;

  try {
    const authCheck = await obterSolicitanteAutorizado(req, 'equipe:status');
    if (authCheck.erroStatus) {
      return res.status(authCheck.erroStatus).json({ error: authCheck.erroMsg });
    }
    const adminLogado = authCheck.solicitante;

    const queryFunc = aplicarEscopoEmpresa(
      supabaseAdmin.from('usuarios').select('id, empresa, empresa_id, email').eq('id', id),
      adminLogado
    );

    const { data: funcionario, error: erroBusca } = await queryFunc.maybeSingle();

    if (erroBusca || !funcionario) {
      return res.status(404).json({ error: 'Funcionário não encontrado na sua empresa.' });
    }

    if (normalizarEmail(funcionario.email) === normalizarEmail(adminLogado.email)) {
      return res.status(400).json({ error: 'Não é permitido desativar a sua própria conta ativa.' });
    }

    const queryUpdate = aplicarEscopoEmpresa(
      supabaseAdmin.from('usuarios').update({ ativo: Boolean(ativo) }).eq('id', id),
      adminLogado
    );

    const { error: erroUpdate } = await queryUpdate;

    if (erroUpdate) {
      return res.status(400).json({ error: erroUpdate.message });
    }

    await invalidarCachesEmTodasInstancias({
      id: funcionario.id,
      email: funcionario.email,
    });

    return res.status(200).json({
      message: `Funcionário ${ativo ? 'ativado' : 'desativado'} com sucesso!`,
    });
  } catch (err) {
    console.error('Erro ao alterar status:', err);
    return res.status(500).json({ error: 'Erro interno no servidor.' });
  }
});

router.post('/cadastrar', autenticarToken, async (req, res) => {
  const { nome, regiao, cpf, data_nascimento, email, cargo, senha } = req.body;

  if (!nome || !email || !senha) {
    return res.status(400).json({ error: 'Preencha todos os campos obrigatórios (nome, email e senha).' });
  }

  if (!validarRequisitosSenha(senha)) {
    return res.status(400).json({
      error: 'A senha do funcionário deve conter no mínimo 6 caracteres, 1 letra maiúscula, 1 número e 1 caractere especial.',
    });
  }

  let novoAuthId = null;

  try {
    const authCheck = await obterSolicitanteAutorizado(req, 'equipe:cadastrar');
    if (authCheck.erroStatus) {
      return res.status(authCheck.erroStatus).json({ error: authCheck.erroMsg });
    }
    const admin = authCheck.solicitante;

    const emailLimpo = normalizarEmail(email);
    const empresaVinculada = admin.empresa;
    const empresaIdVinculado = admin.empresa_id || null;
    const cnpjVinculado = admin.cnpj || '';
    const regiaoVinculada = regiao || admin.regiao || 'Nacional / PR';
    const cargoNormalizado = ['operador', 'operator'].includes(normalizarCargo(cargo))
      ? 'operador'
      : ['administrador', 'admin'].includes(normalizarCargo(cargo))
        ? 'administrador'
        : 'operador';

    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
      email: emailLimpo,
      password: senha,
      email_confirm: true,
      user_metadata: {
        nome,
        empresa: empresaVinculada,
        empresa_id: empresaIdVinculado,
        cnpj: cnpjVinculado,
        regiao: regiaoVinculada,
        cargo: cargoNormalizado,
      },
    });

    if (authError || !authData?.user?.id) {
      return res.status(400).json({ error: 'Erro ao criar credenciais automáticas: ' + (authError?.message || 'falha no Auth') });
    }

    novoAuthId = authData.user.id;

    const { data: funcionarioCriado, error: dbError } = await supabaseAdmin
      .from('usuarios')
      .upsert(
        [
          {
            id: novoAuthId,
            nome,
            empresa: empresaVinculada,
            ...(empresaIdVinculado ? { empresa_id: empresaIdVinculado } : {}),
            cnpj: cnpjVinculado,
            regiao: regiaoVinculada,
            cpf: cpf || null,
            data_nascimento: data_nascimento || null,
            email: emailLimpo,
            cargo: cargoNormalizado,
            data_cadastro: new Date().toISOString(),
            ativo: true,
          },
        ],
        { onConflict: 'id' }
      )
      .select(COLUNAS_USUARIO_PUBLICAS)
      .single();

    if (dbError) {
      const { error: delAuthErr } = await supabaseAdmin.auth.admin.deleteUser(novoAuthId);
      if (delAuthErr) {
        await supabaseAdmin
          .from('usuarios')
          .upsert([{
            id: novoAuthId,
            nome,
            email: emailLimpo,
            cargo: 'operador',
            ativo: false,
            data_cadastro: new Date().toISOString(),
          }], { onConflict: 'id' });
      }
      return res.status(400).json({ error: dbError.message });
    }

    return res.status(201).json({
      message: 'Funcionário cadastrado com sucesso!',
      usuario: funcionarioCriado,
    });
  } catch (err) {
    if (novoAuthId) {
      await supabaseAdmin.auth.admin.deleteUser(novoAuthId).catch(() => {});
    }
    console.error('Erro interno no servidor ao cadastrar:', err);
    return res.status(500).json({ error: 'Erro interno no servidor.' });
  }
});

router.delete('/excluir', autenticarToken, async (req, res) => {
  const { nome, cpf, email, senha_admin } = req.body;

  if (!nome || !cpf || !email || !senha_admin) {
    return res.status(400).json({ error: 'Preencha todos os campos obrigatórios para confirmar a exclusão.' });
  }

  try {
    const authCheck = await obterSolicitanteAutorizado(req, 'equipe:excluir');
    if (authCheck.erroStatus) {
      return res.status(authCheck.erroStatus).json({ error: authCheck.erroMsg });
    }
    const admin = authCheck.solicitante;

    if (!admin.email) {
      return res.status(401).json({ error: 'E-mail do administrador não encontrado para reautenticação.' });
    }

    const { error: authCheckError } = await supabase.auth.signInWithPassword({
      email: admin.email,
      password: senha_admin,
    });

    if (authCheckError) {
      return res.status(401).json({ error: 'Senha de administrador incorreta.' });
    }

    if (normalizarEmail(admin.email) === normalizarEmail(email)) {
      return res.status(400).json({ error: 'Não é permitido excluir a própria conta de administrador ativa.' });
    }

    const queryBusca = aplicarEscopoEmpresa(
      supabaseAdmin
        .from('usuarios')
        .select('id, email, empresa, empresa_id')
        .ilike('nome', nome.trim())
        .eq('cpf', cpf.trim())
        .ilike('email', email.trim()),
      admin
    );

    const { data: funcionario, error: erroBusca } = await queryBusca.maybeSingle();

    if (erroBusca || !funcionario) {
      return res.status(404).json({
        error: 'Funcionário não encontrado na sua empresa. Verifique se o Nome, CPF e E-mail coincidem exatamente com o registo.',
      });
    }

    await invalidarCachesEmTodasInstancias({
      id: funcionario.id,
      email: funcionario.email,
    });

    const queryExclusao = aplicarEscopoEmpresa(
      supabaseAdmin.from('usuarios').delete().eq('id', funcionario.id),
      admin
    );

    const { error: erroExclusao } = await queryExclusao;

    if (erroExclusao) {
      return res.status(400).json({ error: erroExclusao.message });
    }

    await supabaseAdmin.auth.admin.deleteUser(funcionario.id).catch((authErr) => {
      console.warn('Falha ao remover usuário do Auth após exclusão na tabela usuarios:', authErr?.message || authErr);
    });

    return res.status(200).json({ message: 'Funcionário excluído com sucesso! Todo o histórico de movimentações e produtos foi preservado.' });
  } catch (err) {
    console.error('Erro interno ao processar exclusão:', err);
    return res.status(500).json({ error: 'Erro interno no servidor.' });
  }
});

module.exports = router;