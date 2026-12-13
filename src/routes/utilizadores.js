const express = require('express');
const router = express.Router();
const { supabase, supabaseAdmin } = require('../config/supabase');
const autenticarToken = require('../middlewares/auth');
const barramentoCache = require('../helpers/barramentoCache');

const cachePerfil = new Map();
const TETO_CACHE_PERFIL_MS = 60 * 1000;

const COLUNAS_USUARIO_PUBLICAS = 'id, nome, email, cargo, empresa, cnpj, regiao, ativo, data_cadastro';

function limparCachePerfilLocal(identificador) {
  if (!identificador) {
    cachePerfil.clear();
    return;
  }

  const idAlvo = typeof identificador === 'object' ? identificador.id : identificador;
  const emailAlvo =
    typeof identificador === 'object' && identificador.email
      ? String(identificador.email).toLowerCase().trim()
      : typeof identificador === 'string' && identificador.includes('@')
        ? identificador.toLowerCase().trim()
        : null;

  if (idAlvo) {
    cachePerfil.delete(idAlvo);
  }

  for (const [chave, valor] of cachePerfil.entries()) {
    const emailItem = valor?.dados?.email ? String(valor.dados.email).toLowerCase().trim() : null;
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
  await autenticarToken.limparCache({ id, email }, { propagar: true });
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

function formatarCargo(cargoBruto) {
  const cargoLower = String(cargoBruto || '').toLowerCase().trim();
  if (cargoLower === 'operador' || cargoLower === 'operator') return 'Operador';
  if (cargoLower === 'admin' || cargoLower === 'administrador') return 'Administrador';
  return cargoBruto ? String(cargoBruto).charAt(0).toUpperCase() + String(cargoBruto).slice(1) : null;
}

router.post('/login', async (req, res) => {
  const { email, password, senha } = req.body;
  const userPassword = password || senha;

  if (!email || !userPassword) {
    return res.status(400).json({ error: 'E-mail e senha são obrigatórios.' });
  }

  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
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
      .select('cargo, empresa, regiao, ativo')
      .eq('id', data.user.id)
      .maybeSingle();

    if (userData && userData.ativo === false) {
      return res.status(403).json({
        error: 'O acesso desta conta encontra-se desativado. Contacte o administrador.',
      });
    }

    const cargoFormatado = formatarCargo(userData?.cargo || data.user?.user_metadata?.cargo);
    const nomeUsuario = data.user?.user_metadata?.nome || data.user?.email?.split('@')[0] || 'Utilizador';

    return res.status(200).json({
      token: data.session.access_token,
      user: data.user,
      nome: nomeUsuario,
      cargo: cargoFormatado,
      empresa: userData?.empresa || data.user?.user_metadata?.empresa || null,
    });
  } catch (err) {
    console.error('Erro interno no servidor ao fazer login:', err);
    return res.status(500).json({ error: 'Erro interno no servidor ao fazer login.' });
  }
});

router.post('/register', async (req, res) => {
  const { nome, empresa, cnpj, regiao, email, password, senha, codigoConvite } = req.body;
  const userPassword = password || senha;

  if (!email || !userPassword) {
    return res.status(400).json({ error: 'E-mail e senha são obrigatórios.' });
  }

  if (!validarRequisitosSenha(userPassword)) {
    return res.status(400).json({
      error: 'A senha deve conter no mínimo 6 caracteres, 1 letra maiúscula, 1 número e 1 caractere especial.',
    });
  }

  if (!codigoConvite || !codigoConvite.trim()) {
    return res.status(403).json({ error: 'O código de convite corporativo é obrigatório.' });
  }

  const cnpjLimpo = cnpj ? cnpj.replace(/\D/g, '') : '';
  if (cnpjLimpo.length !== 14) {
    return res.status(400).json({ error: 'O CNPJ deve conter exatamente 14 dígitos numéricos válidos.' });
  }

  try {
    const codigoLimpo = codigoConvite.trim();

    const { data: conviteData, error: conviteError } = await supabaseAdmin
      .from('convites_empresas')
      .select('id, empresa_nome, expires_at')
      .eq('codigo', codigoLimpo)
      .in('tipo', ['registro', 'convite'])
      .eq('ativo', true)
      .maybeSingle();

    if (conviteError || !conviteData) {
      return res.status(403).json({ error: 'Código de registo inválido, expirado ou já utilizado.' });
    }

    if (conviteData.expires_at && new Date() > new Date(conviteData.expires_at)) {
      return res.status(403).json({ error: 'Este código de convite já expirou.' });
    }

    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
      email: email.trim(),
      password: userPassword,
      email_confirm: true,
      user_metadata: {
        nome: nome || 'Utilizador',
        empresa: empresa || conviteData.empresa_nome,
        cnpj: cnpj,
        regiao: regiao || 'Nacional / PR',
        cargo: 'Administrador',
      },
    });

    if (authError) {
      return res.status(400).json({ error: authError.message });
    }

    const userId = authData.user?.id;

    const payloadUsuario = {
      id: userId,
      nome: nome || 'Utilizador',
      email: email.trim(),
      empresa: empresa || conviteData.empresa_nome,
      cnpj: cnpj,
      regiao: regiao || 'Nacional / PR',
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
      return res.status(400).json({ error: 'Erro ao salvar dados do utilizador: ' + dbError.message });
    }

    await supabaseAdmin
      .from('convites_empresas')
      .update({ ativo: false })
      .eq('id', conviteData.id);

    return res.status(201).json({
      message: 'Conta criada com sucesso!',
      usuario: usuarioCriado,
    });
  } catch (err) {
    console.error('Erro interno no registro:', err);
    return res.status(500).json({ error: 'Erro interno ao criar conta.' });
  }
});

router.post('/recuperar-senha-direta', async (req, res) => {
  const { email, novaSenha, codigoConvite } = req.body;

  if (!email || !novaSenha || !codigoConvite) {
    return res.status(400).json({ error: 'Preencha o e-mail, a nova senha e o código de recuperação.' });
  }

  if (!validarRequisitosSenha(novaSenha)) {
    return res.status(400).json({
      error: 'A nova senha deve conter no mínimo 6 caracteres, 1 letra maiúscula, 1 número e 1 caractere especial.',
    });
  }

  try {
    const { data: conviteData, error: conviteError } = await supabaseAdmin
      .from('convites_empresas')
      .select('id, expires_at')
      .eq('codigo', codigoConvite.trim())
      .eq('tipo', 'recuperacao')
      .eq('ativo', true)
      .maybeSingle();

    if (conviteError || !conviteData) {
      return res.status(403).json({ error: 'Código de recuperação inválido, expirado ou incorreto.' });
    }

    if (conviteData.expires_at && new Date() > new Date(conviteData.expires_at)) {
      return res.status(403).json({ error: 'Este código de recuperação expirou após 24 horas.' });
    }

    const { data: usuariosList, error: listError } = await supabaseAdmin.auth.admin.listUsers();
    if (listError) throw listError;

    const utilizadorAuth = usuariosList?.users?.find(
      (u) => u.email.toLowerCase() === email.trim().toLowerCase()
    );

    if (!utilizadorAuth) {
      return res.status(404).json({ error: 'E-mail corporativo não encontrado no sistema.' });
    }

    const { error: updateError } = await supabaseAdmin.auth.admin.updateUserById(utilizadorAuth.id, {
      password: novaSenha,
    });

    if (updateError) throw updateError;

    await invalidarCachesEmTodasInstancias({
      id: utilizadorAuth.id,
      email: utilizadorAuth.email,
    });

    await supabaseAdmin
      .from('convites_empresas')
      .update({ ativo: false })
      .eq('id', conviteData.id);

    return res.status(200).json({ message: 'Senha redefinida com sucesso! Já pode fazer login.' });
  } catch (err) {
    console.error('Erro ao redefinir senha diretamente:', err);
    return res.status(500).json({ error: 'Erro interno ao atualizar a senha no servidor.' });
  }
});

router.post('/gerar-chave-recuperacao', autenticarToken, async (req, res) => {
  const adminId = req.user?.id || req.user?.sub || req.user?.userId;

  try {
    const { data: admin, error: erroAdmin } = await supabaseAdmin
      .from('usuarios')
      .select('id, cargo, role, empresa, ativo')
      .eq('id', adminId)
      .maybeSingle();

    if (erroAdmin || !admin || admin.ativo === false) {
      return res.status(403).json({ error: 'Sessão de administrador inválida ou inativa.' });
    }

    const cargoAdmin = (admin.cargo || admin.role || '').toLowerCase();
    if (cargoAdmin !== 'administrador' && cargoAdmin !== 'admin') {
      return res.status(403).json({ error: 'Acesso negado: apenas administradores podem gerar chaves de recuperação.' });
    }

    const randomSuffix = Math.random().toString(36).substring(2, 8).toUpperCase();
    const codigoRecuperacao = `REC-${randomSuffix}`;
    const dataExpiracao = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    const { data, error: insertError } = await supabaseAdmin
      .from('convites_empresas')
      .insert([
        {
          codigo: codigoRecuperacao,
          empresa_nome: admin.empresa,
          tipo: 'recuperacao',
          ativo: true,
          expires_at: dataExpiracao,
          created_at: new Date().toISOString(),
        },
      ])
      .select('codigo')
      .single();

    if (insertError) throw insertError;

    return res.status(201).json({
      message: 'Chave de recuperação gerada com sucesso!',
      codigo: data.codigo,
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
    const chaveCache = usuarioId || (usuarioEmail ? usuarioEmail.toLowerCase().trim() : null);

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
      query = query.eq('email', usuarioEmail);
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
      nome: usuario.nome,
      email: usuario.email,
      cargo: formatarCargo(usuario.cargo),
      empresa: usuario.empresa,
      cnpj: usuario.cnpj || '',
      regiao: usuario.regiao || '',
      data_cadastro: usuario.data_cadastro,
      ativo: true,
    };

    const ttlMs = calcularExpPerfilMs(req);
    if (chaveCache && ttlMs > 0) {
      cachePerfil.set(chaveCache, {
        dados: perfilFormatado,
        expiresAt: Date.now() + ttlMs,
      });
    }

    return res.json(perfilFormatado);
  } catch (err) {
    console.error('Erro interno ao buscar perfil:', err);
    return res.status(503).json({ error: 'Erro temporário ao buscar perfil.' });
  }
});

async function listarEquipeDaEmpresa(req, res) {
  try {
    const usuarioId = req.user?.id || req.user?.sub;
    const { data: adminLogado, error: erroAdmin } = await supabaseAdmin
      .from('usuarios')
      .select('empresa, ativo')
      .eq('id', usuarioId)
      .maybeSingle();

    if (erroAdmin) {
      return res.status(503).json({ error: 'Falha temporária ao consultar empresa do usuário.' });
    }

    if (!adminLogado || adminLogado.ativo === false || !adminLogado.empresa) {
      return res.status(403).json({ error: 'Usuário sem vínculo ativo com empresa.' });
    }

    const { data: equipe, error: erroEquipe } = await supabaseAdmin
      .from('usuarios')
      .select('id, nome, email, cargo, cpf, data_nascimento, empresa, regiao, data_cadastro, ativo')
      .eq('empresa', adminLogado.empresa)
      .order('nome', { ascending: true });

    if (erroEquipe) {
      return res.status(400).json({ error: erroEquipe.message });
    }

    return res.status(200).json(equipe || []);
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
  const adminId = req.user?.id || req.user?.sub;

  try {
    const { data: adminLogado } = await supabaseAdmin
      .from('usuarios')
      .select('cargo, empresa, email, ativo')
      .eq('id', adminId)
      .maybeSingle();

    if (!adminLogado || adminLogado.ativo === false) {
      return res.status(403).json({ error: 'Sessão de administrador inválida ou inativa.' });
    }

    const cargoAdmin = (adminLogado.cargo || '').toLowerCase();
    if (cargoAdmin !== 'administrador' && cargoAdmin !== 'admin') {
      return res.status(403).json({ error: 'Acesso negado: apenas administradores podem alterar o status.' });
    }

    const { data: funcionario, error: erroBusca } = await supabaseAdmin
      .from('usuarios')
      .select('id, empresa, email')
      .eq('id', id)
      .eq('empresa', adminLogado.empresa)
      .maybeSingle();

    if (erroBusca || !funcionario) {
      return res.status(404).json({ error: 'Funcionário não encontrado na sua empresa.' });
    }

    if (funcionario.email.toLowerCase() === adminLogado.email.toLowerCase()) {
      return res.status(400).json({ error: 'Não é permitido desativar a sua própria conta ativa.' });
    }

    const { error: erroUpdate } = await supabaseAdmin
      .from('usuarios')
      .update({ ativo: Boolean(ativo) })
      .eq('id', id);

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
  const { nome, empresa, cnpj, regiao, cpf, data_nascimento, email, cargo, senha } = req.body;
  const adminId = req.user?.id || req.user?.sub || req.user?.userId;

  if (!nome || !email || !senha) {
    return res.status(400).json({ error: 'Preencha todos os campos obrigatórios (nome, email e senha).' });
  }

  if (!validarRequisitosSenha(senha)) {
    return res.status(400).json({
      error: 'A senha do funcionário deve conter no mínimo 6 caracteres, 1 letra maiúscula, 1 número e 1 caractere especial.',
    });
  }

  try {
    const { data: admin, error: erroAdmin } = await supabaseAdmin
      .from('usuarios')
      .select('id, cargo, role, empresa, cnpj, regiao, ativo')
      .eq('id', adminId)
      .maybeSingle();

    if (erroAdmin || !admin || admin.ativo === false) {
      return res.status(403).json({ error: 'Sessão de administrador inválida ou inativa.' });
    }

    const cargoAdmin = (admin.cargo || admin.role || '').toLowerCase();
    if (cargoAdmin !== 'administrador' && cargoAdmin !== 'admin') {
      return res.status(403).json({ error: 'Acesso negado: apenas administradores podem cadastrar funcionários.' });
    }

    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
      email: email.trim(),
      password: senha,
      email_confirm: true,
      user_metadata: {
        nome,
        empresa: empresa || admin.empresa,
        cnpj: cnpj || admin.cnpj,
        regiao: regiao || admin.regiao,
        cargo: cargo || 'operador',
      },
    });

    if (authError) {
      return res.status(400).json({ error: 'Erro ao criar credenciais automáticas: ' + authError.message });
    }

    const novoId = authData.user.id;

    const { data: funcionarioCriado, error: dbError } = await supabaseAdmin
      .from('usuarios')
      .upsert([
        {
          id: novoId,
          nome,
          empresa: empresa || admin.empresa,
          cnpj: cnpj || admin.cnpj,
          regiao: regiao || admin.regiao,
          cpf: cpf || null,
          data_nascimento: data_nascimento || null,
          email: email.trim(),
          cargo: cargo || 'operador',
          data_cadastro: new Date().toISOString(),
          ativo: true,
        },
      ], { onConflict: 'id' })
      .select(COLUNAS_USUARIO_PUBLICAS)
      .single();

    if (dbError) {
      return res.status(400).json({ error: dbError.message });
    }

    return res.status(201).json({
      message: 'Funcionário cadastrado com sucesso!',
      usuario: funcionarioCriado,
    });
  } catch (err) {
    console.error('Erro interno no servidor ao cadastrar:', err);
    return res.status(500).json({ error: 'Erro interno no servidor.' });
  }
});

router.delete('/excluir', autenticarToken, async (req, res) => {
  const { nome, cpf, email, senha_admin } = req.body;
  const adminId = req.user?.id || req.user?.sub || req.user?.userId;

  if (!nome || !cpf || !email || !senha_admin) {
    return res.status(400).json({ error: 'Preencha todos os campos obrigatórios para confirmar a exclusão.' });
  }

  try {
    const { data: admin, error: erroAdmin } = await supabaseAdmin
      .from('usuarios')
      .select('id, email, cargo, role, ativo')
      .eq('id', adminId)
      .maybeSingle();

    if (erroAdmin || !admin || admin.ativo === false) {
      return res.status(403).json({ error: 'Sessão de administrador inválida ou inativa.' });
    }

    const cargoAdmin = (admin.cargo || admin.role || '').toLowerCase();
    if (cargoAdmin !== 'administrador' && cargoAdmin !== 'admin') {
      return res.status(403).json({ error: 'Acesso negado: apenas administradores podem excluir funcionários.' });
    }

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

    if (admin.email.toLowerCase() === email.trim().toLowerCase()) {
      return res.status(400).json({ error: 'Não é permitido excluir a própria conta de administrador ativa.' });
    }

    const { data: funcionario, error: erroBusca } = await supabaseAdmin
      .from('usuarios')
      .select('id, email')
      .ilike('nome', nome.trim())
      .eq('cpf', cpf.trim())
      .ilike('email', email.trim())
      .maybeSingle();

    if (erroBusca || !funcionario) {
      return res.status(404).json({
        error: 'Funcionário não encontrado. Verifique se o Nome, CPF e E-mail coincidem exatamente com o registo.',
      });
    }

    await invalidarCachesEmTodasInstancias({
      id: funcionario.id,
      email: funcionario.email,
    });

    const { error: erroExclusao } = await supabaseAdmin
      .from('usuarios')
      .delete()
      .eq('id', funcionario.id);

    if (erroExclusao) {
      return res.status(400).json({ error: erroExclusao.message });
    }

    await supabaseAdmin.auth.admin.deleteUser(funcionario.id);

    return res.status(200).json({ message: 'Funcionário excluído com sucesso!' });
  } catch (err) {
    console.error('Erro interno ao processar exclusão:', err);
    return res.status(500).json({ error: 'Erro interno no servidor.' });
  }
});

module.exports = router;