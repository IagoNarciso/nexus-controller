const express = require('express');
const router = express.Router();
const { supabase, supabaseAdmin } = require('../config/supabase');
const authMiddleware = require('../middlewares/auth');

const dbClient = supabaseAdmin || supabase;

router.use(authMiddleware);

const MATRIZ_ACOES = {
  'produtos:ler': new Set(['administrador', 'admin', 'operador', 'operator']),
  'produtos:criar': new Set(['administrador', 'admin', 'operador', 'operator']),
  'produtos:editar': new Set(['administrador', 'admin', 'operador', 'operator']),
  'produtos:aprovar': new Set(['administrador', 'admin']),
  'produtos:ativo': new Set(['administrador', 'admin']),
  'produtos:excluir': new Set(['administrador', 'admin']),
};

function normalizarCargo(cargoBruto) {
  return String(cargoBruto || '').toLowerCase().trim();
}

function possuiPermissaoAcao(acao, cargoBruto) {
  const permitidos = MATRIZ_ACOES[acao];
  if (!permitidos) return false;
  return permitidos.has(normalizarCargo(cargoBruto));
}

function obterEscopoEmpresaUsuario(usuario) {
  if (!usuario) return null;
  const empresaId = usuario.empresa_id || usuario.user_metadata?.empresa_id || null;
  const empresaNome = usuario.empresa || usuario.user_metadata?.empresa || null;

  if (!empresaId && (!empresaNome || !String(empresaNome).trim())) {
    return null;
  }

  return {
    id: usuario.id || usuario.sub || usuario.userId,
    empresa_id: empresaId,
    empresa: empresaNome ? String(empresaNome).trim() : null,
    cnpj: usuario.cnpj || usuario.user_metadata?.cnpj || null,
    cargo: usuario.cargo || usuario.user_metadata?.cargo || '',
  };
}

function aplicarEscopoEmpresa(query, escopo) {
  if (escopo?.empresa) {
    return query.eq('empresa', escopo.empresa);
  }
  if (escopo?.empresa_id) {
    return query.eq('empresa_id', escopo.empresa_id);
  }
  return query;
}

async function autorizarRequisicaoProduto(req, acao) {
  const escopoBase = obterEscopoEmpresaUsuario(req.user);
  if (!escopoBase || !escopoBase.id) {
    return { erroStatus: 401, erroMsg: 'Sessão ou vínculo de empresa do utilizador não identificado.' };
  }

  const { data: usuarioDb, error } = await dbClient
    .from('usuarios')
    .select('id, cargo, empresa, empresa_id, cnpj, ativo')
    .eq('id', escopoBase.id)
    .maybeSingle();

  if (error) {
    console.error('[PRODUTOS] Erro ao consultar tabela usuarios em autorizarRequisicaoProduto:', {
      acao,
      usuarioId: escopoBase.id,
      message: error.message,
      code: error.code,
      details: error.details,
      hint: error.hint,
    });
    return { erroStatus: 503, erroMsg: 'Falha temporária ao validar permissão do utilizador.' };
  }

  if (!usuarioDb || usuarioDb.ativo !== true) {
    return { erroStatus: 403, erroMsg: 'Conta inativa ou sem vínculo válido.' };
  }

  const empresaId = usuarioDb.empresa_id || escopoBase.empresa_id || null;
  const empresaNome = usuarioDb.empresa || escopoBase.empresa || null;
  if (!empresaId && !empresaNome) {
    return { erroStatus: 403, erroMsg: 'Utilizador sem vínculo ativo com empresa.' };
  }

  const cargoEfetivo = usuarioDb.cargo || escopoBase.cargo;
  if (!possuiPermissaoAcao(acao, cargoEfetivo)) {
    return { erroStatus: 403, erroMsg: 'Acesso negado para o seu cargo nesta operação.' };
  }

  return {
    escopo: {
      id: usuarioDb.id,
      empresa_id: empresaId,
      empresa: empresaNome,
      cnpj: usuarioDb.cnpj || escopoBase.cnpj || null,
      cargo: cargoEfetivo,
    },
  };
}

function gerarSKU(categoria) {
  const prefixo =
    categoria && categoria.trim().length >= 3
      ? categoria.trim().substring(0, 3).toUpperCase()
      : 'PROD';
  const numeroAleatorio = Math.floor(10000 + Math.random() * 90000);
  return `${prefixo}-${numeroAleatorio}`;
}

function obterCustoUnitario(produto) {
  if (!produto) return 0;
  const custo = parseFloat(
    produto.preco_custo ??
      produto.custo ??
      produto.preco_compra ??
      produto.valor_custo ??
      0
  );
  if (!isNaN(custo) && custo > 0) {
    return custo;
  }
  return parseFloat(produto.preco_venda || produto.preco || 0);
}

// 1. GET /api/produtos - Listar produtos da empresa do utilizador logado
router.get('/', async (req, res) => {
  try {
    const authCheck = await autorizarRequisicaoProduto(req, 'produtos:ler');
    if (authCheck.erroStatus) {
      return res.status(authCheck.erroStatus).json({ error: authCheck.erroMsg });
    }

    const query = aplicarEscopoEmpresa(
      dbClient.from('produtos').select('*'),
      authCheck.escopo
    );

    const { data, error } = await query.order('created_at', { ascending: false });

    if (error) throw error;

    return res.status(200).json(data);
  } catch (err) {
    console.error('Erro ao buscar produtos:', err);
    return res.status(500).json({ error: 'Erro ao carregar produtos do banco de dados.' });
  }
});

// 1.1. GET /api/produtos/pendentes - Listar produtos que aguardam moderação
router.get('/pendentes', async (req, res) => {
  try {
    const authCheck = await autorizarRequisicaoProduto(req, 'produtos:ler');
    if (authCheck.erroStatus) {
      return res.status(authCheck.erroStatus).json({ error: authCheck.erroMsg });
    }

    const query = aplicarEscopoEmpresa(
      dbClient.from('produtos').select('*'),
      authCheck.escopo
    ).eq('status', 'pendente');

    const { data, error } = await query.order('created_at', { ascending: false });

    if (error) throw error;

    return res.status(200).json(data);
  } catch (err) {
    console.error('Erro ao carregar produtos pendentes:', err);
    return res.status(500).json({ error: 'Erro ao carregar produtos pendentes.' });
  }
});

// 1.2. GET /api/produtos/estoque-baixo - Listar produtos com estoque crítico (<= 12)
router.get('/estoque-baixo', async (req, res) => {
  try {
    const authCheck = await autorizarRequisicaoProduto(req, 'produtos:ler');
    if (authCheck.erroStatus) {
      return res.status(authCheck.erroStatus).json({ error: authCheck.erroMsg });
    }

    const query = aplicarEscopoEmpresa(
      dbClient.from('produtos').select('*'),
      authCheck.escopo
    ).lte('estoque', 12);

    const { data, error } = await query.order('estoque', { ascending: true });

    if (error) throw error;

    return res.status(200).json(data);
  } catch (err) {
    console.error('Erro ao buscar estoque baixo:', err);
    return res.status(500).json({ error: 'Erro ao carregar produtos com estoque baixo.' });
  }
});

// 2. POST /api/produtos - Criar novo produto vinculado à empresa
router.post('/', async (req, res) => {
  const {
    nome,
    sku,
    categoria,
    preco_venda,
    estoque,
    preco_custo,
    custo,
    quantidade_minima,
    fornecedor,
  } = req.body;

  if (!nome || preco_venda === undefined) {
    return res.status(400).json({ error: 'Campos obrigatórios: Nome e Preço de Venda.' });
  }

  const skuFinal = sku && sku.trim() !== '' ? sku.trim() : gerarSKU(categoria);
  const precoCustoFinal = parseFloat(preco_custo ?? custo ?? 0) || 0;
  const precoVendaFinal = parseFloat(preco_venda) || 0;
  const estoqueFinal = parseInt(estoque, 10) || 0;
  const qtdMinimaFinal = parseInt(quantidade_minima, 10) || 12;

  try {
    const authCheck = await autorizarRequisicaoProduto(req, 'produtos:criar');
    if (authCheck.erroStatus) {
      return res.status(authCheck.erroStatus).json({ error: authCheck.erroMsg });
    }
    const { escopo } = authCheck;

    const novoProdutoPayload = {
      nome: nome.trim(),
      sku: skuFinal,
      categoria: categoria || 'Geral',
      preco_venda: precoVendaFinal,
      estoque: estoqueFinal,
      preco_custo: precoCustoFinal,
      quantidade_minima: qtdMinimaFinal,
      fornecedor: fornecedor ? fornecedor.trim() : null,
      usuario_id: escopo.id,
      empresa: escopo.empresa,
      ...(escopo.empresa_id ? { empresa_id: escopo.empresa_id } : {}),
      cnpj: escopo.cnpj || null,
      ativo: true,
      status: 'pendente',
    };

    const { data, error } = await dbClient
      .from('produtos')
      .insert([novoProdutoPayload])
      .select();

    if (error) throw error;

    return res.status(201).json({
      ...data[0],
      preco_custo: data[0]?.preco_custo ?? precoCustoFinal,
    });
  } catch (err) {
    console.error('Erro ao criar produto:', err);
    return res.status(500).json({ error: 'Erro ao cadastrar produto no banco de dados.' });
  }
});

// 3. PUT /api/produtos/:id - Editar produto existente
router.put('/:id', async (req, res) => {
  const { id } = req.params;
  const {
    nome,
    sku,
    categoria,
    preco_venda,
    estoque,
    ativo,
    preco_custo,
    custo,
    quantidade_minima,
    fornecedor,
  } = req.body;

  try {
    const authCheck = await autorizarRequisicaoProduto(req, 'produtos:editar');
    if (authCheck.erroStatus) {
      return res.status(authCheck.erroStatus).json({ error: authCheck.erroMsg });
    }
    const { escopo } = authCheck;

    const updatePayload = {};
    if (nome !== undefined) updatePayload.nome = nome.trim();
    if (sku !== undefined) updatePayload.sku = sku;
    if (categoria !== undefined) updatePayload.categoria = categoria;
    if (preco_venda !== undefined) updatePayload.preco_venda = parseFloat(preco_venda);
    if (estoque !== undefined) updatePayload.estoque = parseInt(estoque, 10);
    if (ativo !== undefined) updatePayload.ativo = ativo;
    if (preco_custo !== undefined || custo !== undefined) {
      updatePayload.preco_custo = parseFloat(preco_custo ?? custo) || 0;
    }
    if (quantidade_minima !== undefined) {
      updatePayload.quantidade_minima = parseInt(quantidade_minima, 10) || 12;
    }
    if (fornecedor !== undefined) updatePayload.fornecedor = fornecedor ? fornecedor.trim() : null;

    updatePayload.ultima_atualizacao = new Date().toISOString();

    const queryUpdate = aplicarEscopoEmpresa(
      dbClient.from('produtos').update(updatePayload).eq('id', id),
      escopo
    );

    const { data, error } = await queryUpdate.select();

    if (error) throw error;

    if (!data || data.length === 0) {
      return res.status(404).json({ error: 'Produto não encontrado na sua empresa ou não autorizado.' });
    }

    const produtoEditado = data[0];

    if (updatePayload.preco_custo !== undefined && updatePayload.preco_custo > 0) {
      const queryMov = aplicarEscopoEmpresa(
        dbClient
          .from('movimentacoes')
          .update({ valor_unitario: updatePayload.preco_custo })
          .eq('produto_id', id)
          .in('tipo', ['compra', 'entrada']),
        escopo
      );
      await queryMov;
    }

    return res.status(200).json(produtoEditado);
  } catch (err) {
    console.error('Erro ao atualizar produto:', err);
    return res.status(500).json({ error: 'Erro ao atualizar produto no banco de dados.' });
  }
});

// 4. PATCH /api/produtos/:id/status - Aprovar ou Rejeitar produto (apenas administrador)
router.patch('/:id/status', async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;

  if (!['aprovado', 'rejeitado'].includes(status)) {
    return res.status(400).json({ error: 'Estado inválido. Utilize "aprovado" ou "rejeitado".' });
  }

  try {
    const authCheck = await autorizarRequisicaoProduto(req, 'produtos:aprovar');
    if (authCheck.erroStatus) {
      return res.status(authCheck.erroStatus).json({ error: authCheck.erroMsg });
    }
    const { escopo } = authCheck;

    const queryStatus = aplicarEscopoEmpresa(
      dbClient
        .from('produtos')
        .update({ status, ultima_atualizacao: new Date().toISOString() })
        .eq('id', id),
      escopo
    );

    const { data, error } = await queryStatus.select();

    if (error) throw error;

    if (!data || data.length === 0) {
      return res.status(404).json({ error: 'Produto não encontrado na sua empresa ou não autorizado.' });
    }

    const produtoAtualizado = data[0];

    if (status === 'aprovado') {
      const quantidadeEstoque = parseInt(produtoAtualizado.estoque || produtoAtualizado.quantidade || 0, 10);
      const custoUnitarioCompra = obterCustoUnitario(produtoAtualizado);

      if (quantidadeEstoque > 0 && custoUnitarioCompra > 0) {
        const { error: erroMov } = await dbClient
          .from('movimentacoes')
          .insert([
            {
              usuario_id: escopo.id,
              empresa: produtoAtualizado.empresa || escopo.empresa,
              ...(produtoAtualizado.empresa_id || escopo.empresa_id
                ? { empresa_id: produtoAtualizado.empresa_id || escopo.empresa_id }
                : {}),
              produto_id: produtoAtualizado.id,
              tipo: 'compra',
              quantidade: quantidadeEstoque,
              valor_unitario: custoUnitarioCompra,
              observacao: `Aprovação automática de entrada do produto: ${produtoAtualizado.nome}`,
              lida: false,
            },
          ]);

        if (erroMov) {
          console.error('Erro ao gerar movimentação financeira na aprovação:', erroMov);
        }
      }
    }

    return res.status(200).json({ message: `Produto ${status} com sucesso!`, produto: produtoAtualizado });
  } catch (err) {
    console.error('Erro ao atualizar status do produto:', err);
    return res.status(500).json({ error: 'Erro ao atualizar status no banco de dados.' });
  }
});

// 5. PATCH /api/produtos/:id/ativo - Alternar ativo/inativo (apenas administrador)
router.patch('/:id/ativo', async (req, res) => {
  const { id } = req.params;
  const { ativo } = req.body;

  try {
    const authCheck = await autorizarRequisicaoProduto(req, 'produtos:ativo');
    if (authCheck.erroStatus) {
      return res.status(authCheck.erroStatus).json({ error: authCheck.erroMsg });
    }
    const { escopo } = authCheck;

    const queryAtivo = aplicarEscopoEmpresa(
      dbClient
        .from('produtos')
        .update({ ativo, ultima_atualizacao: new Date().toISOString() })
        .eq('id', id),
      escopo
    );

    const { data, error } = await queryAtivo.select();

    if (error) throw error;

    if (!data || data.length === 0) {
      return res.status(404).json({ error: 'Produto não encontrado na sua empresa ou não autorizado.' });
    }

    return res.status(200).json({ message: 'Status alterado com sucesso!', produto: data[0] });
  } catch (err) {
    console.error('Erro ao alterar status:', err);
    return res.status(500).json({ error: 'Erro ao alterar status no banco de dados.' });
  }
});

// 6. DELETE /api/produtos/:id - Remover produto (apenas administrador)
router.delete('/:id', async (req, res) => {
  const { id } = req.params;

  try {
    const authCheck = await autorizarRequisicaoProduto(req, 'produtos:excluir');
    if (authCheck.erroStatus) {
      return res.status(authCheck.erroStatus).json({ error: authCheck.erroMsg });
    }
    const { escopo } = authCheck;

    const queryDelete = aplicarEscopoEmpresa(
      dbClient.from('produtos').delete().eq('id', id),
      escopo
    );

    const { data, error } = await queryDelete.select();

    if (error) throw error;

    if (!data || data.length === 0) {
      return res.status(404).json({ error: 'Produto não encontrado na sua empresa ou não autorizado.' });
    }

    return res.status(200).json({ message: 'Produto removido com sucesso.' });
  } catch (err) {
    console.error('Erro ao excluir produto:', err);
    return res.status(500).json({ error: 'Erro ao excluir produto no banco de dados.' });
  }
});

module.exports = router;