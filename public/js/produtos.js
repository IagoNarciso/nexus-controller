let isRedirectingProdutos = false;

function criarElementoProd(tag, className = '', textContent = null) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (textContent !== null && textContent !== undefined) {
    el.textContent = String(textContent);
  }
  return el;
}

// Função centralizada para requisições autenticadas e prevenção de loop 401
async function fetchSeguraProdutos(url, options = {}) {
  const token =
    localStorage.getItem('token') ||
    localStorage.getItem('access_token') ||
    localStorage.getItem('nexus_token');

  if (!token) {
    encerrarSessaoProdutos();
    return null;
  }

  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
    'Authorization': `Bearer ${token}`
  };

  try {
    const response = await fetch(url, { ...options, headers });

    if (response.status === 401) {
      encerrarSessaoProdutos();
      return null;
    }

    return response;
  } catch (error) {
    throw error;
  }
}

function encerrarSessaoProdutos() {
  if (isRedirectingProdutos) return;
  isRedirectingProdutos = true;

  console.warn('Sessão expirada ou inválida em Produtos (401). Redirecionando para login...');
  localStorage.removeItem('token');
  localStorage.removeItem('access_token');
  localStorage.removeItem('nexus_token');
  localStorage.removeItem('nexus_user');
  localStorage.removeItem('nexus_user_name');
  sessionStorage.clear();

  window.location.replace('login.html');
}

// Paleta de cores para os avatares dos produtos
const avatarBgColors = [
  'bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300',
  'bg-purple-100 text-purple-700 dark:bg-purple-950/60 dark:text-purple-300',
  'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
  'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
  'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
  'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
];

let produtosCache = [];
let produtosPendentesCache = [];
let fornecedoresCache = [];
let statusFiltroAtivo = 'todos';
let produtoParaExcluirId = null;

function obterCargoAtual() {
  let userObj = {};
  try {
    userObj = JSON.parse(
      localStorage.getItem('nexus_user') ||
        localStorage.getItem('user') ||
        localStorage.getItem('usuario') ||
        '{}'
    );
  } catch (e) {}

  return String(
    localStorage.getItem('nexus_user_role') ||
      localStorage.getItem('nexus_user_nivel') ||
      userObj.cargo ||
      userObj.role ||
      'Administrador'
  )
    .toLowerCase()
    .trim();
}

function ehOperadorAtual() {
  const cargo = obterCargoAtual();
  return cargo === 'operador' || cargo === 'operator';
}

function podeAlterarAtivoOuExcluir() {
  const cargo = obterCargoAtual();
  return cargo === 'administrador' || cargo === 'admin';
}

// Aplicação instantânea do cache de pendências ao carregar o script
(function aplicarCacheInstantaneo() {
  const isOperador = ehOperadorAtual();
  const cacheSalvo = localStorage.getItem('nexus_pendentes_cache');

  if (cacheSalvo !== null && !isOperador) {
    const qtdCache = parseInt(cacheSalvo, 10);
    const badgeMenuProdutos = document.getElementById('badgeMenuProdutos');
    const badgeTabAprovacoes = document.getElementById('badgeTabAprovacoes');

    if (qtdCache > 0) {
      if (badgeMenuProdutos) {
        badgeMenuProdutos.textContent = qtdCache;
        badgeMenuProdutos.classList.remove('hidden');
      }
      if (badgeTabAprovacoes) {
        badgeTabAprovacoes.textContent = qtdCache;
        badgeTabAprovacoes.classList.remove('hidden');
      }
    }
  }
})();

function obterMetaLocalProdutos() {
  try {
    return JSON.parse(localStorage.getItem('nexus_produtos_meta') || '{}');
  } catch {
    return {};
  }
}

function salvarMetaLocalProduto(chave, dadosMeta) {
  if (!chave) return;
  const chaveNormalizada = String(chave).trim();
  if (!chaveNormalizada) return;

  const metaAtual = obterMetaLocalProdutos();
  metaAtual[chaveNormalizada] = { ...(metaAtual[chaveNormalizada] || {}), ...dadosMeta };
  localStorage.setItem('nexus_produtos_meta', JSON.stringify(metaAtual));
}

function obterMetaPorProduto(p, metaLocal) {
  if (!p || !metaLocal) return {};
  const chaveNome = (p.nome || '').toLowerCase().trim();
  return (
    metaLocal[p.id] ||
    (p.sku && metaLocal[p.sku]) ||
    (chaveNome && metaLocal[`nome:${chaveNome}`]) ||
    {}
  );
}

function gerarSKU(categoria) {
  const catLimpa = (categoria || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .replace(/[^a-zA-Z]/g, '');
  const prefixo = catLimpa.length >= 3 ? catLimpa.substring(0, 3).toUpperCase() : 'PRD';
  const numeroAleatorio = Math.floor(1000 + Math.random() * 9000);
  return `${prefixo}-${numeroAleatorio}`;
}

function tratarPrecoInput(valorTexto) {
  if (valorTexto === null || valorTexto === undefined || valorTexto === '') return 0;
  if (String(valorTexto).includes(',')) {
    const limpo = String(valorTexto).replace(/\./g, '').replace(',', '.');
    return parseFloat(limpo) || 0;
  }
  return parseFloat(valorTexto) || 0;
}

function calcularDadosMargem(precoCusto, precoVenda) {
  const custo = Number(precoCusto || 0);
  const venda = Number(precoVenda || 0);

  if (custo <= 0 || venda <= 0) {
    return { temMargem: false, lucroBruto: 0, margemPercentual: 0 };
  }

  const lucroBruto = venda - custo;
  const margemPercentual = (lucroBruto / venda) * 100;

  return {
    temMargem: true,
    lucroBruto,
    margemPercentual
  };
}

function formatarMoedaBRL(valor) {
  return Number(valor || 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  });
}

function aplicarPreferenciasGlobais() {
  try {
    const prefs = JSON.parse(localStorage.getItem('nexus_prefs'));
    if (!prefs) return;

    if (prefs.modoCompacto) {
      document.body.classList.add('modo-compacto-ativo');
      const estiloCompacto = document.createElement('style');
      estiloCompacto.id = 'estiloModoCompactoGlobal';
      estiloCompacto.textContent = `
        .modo-compacto-ativo td, .modo-compacto-ativo th {
          padding-top: 6px !important;
          padding-bottom: 6px !important;
        }
      `;
      if (!document.getElementById('estiloModoCompactoGlobal')) {
        document.head.appendChild(estiloCompacto);
      }
    } else {
      document.body.classList.remove('modo-compacto-ativo');
      document.getElementById('estiloModoCompactoGlobal')?.remove();
    }
  } catch (err) {
    console.warn('Erro ao aplicar preferências globais:', err);
  }
}

// Oculta a aba e a seção de Aprovações caso o usuário seja Operador
function aplicarRestricaoAprovacoesProdutos() {
  const isOperador = ehOperadorAtual();

  if (isOperador) {
    const tabAprovacoes = document.getElementById('tabAprovacoes');
    if (tabAprovacoes) {
      tabAprovacoes.style.display = 'none';
    }

    const secaoAprovacoes = document.getElementById('secaoAprovacoes');
    if (secaoAprovacoes) {
      secaoAprovacoes.style.display = 'none';
    }
  }
}

function atualizarSubtituloItensCadastrados(quantidade) {
  const total = Number(quantidade || 0);
  const textoFormatado = `${total} ${total === 1 ? 'item cadastrado' : 'itens cadastrados'}`;

  const badgeTotal = document.getElementById('totalItensBadge');
  if (badgeTotal) {
    badgeTotal.textContent = textoFormatado;
  }
}

async function inicializarPaginaProdutos() {
  aplicarPreferenciasGlobais();
  aplicarRestricaoAprovacoesProdutos();

  const token =
    localStorage.getItem('token') ||
    localStorage.getItem('access_token') ||
    localStorage.getItem('nexus_token');

  const userString = localStorage.getItem('nexus_user');
  let user = {};

  if (!token) {
    encerrarSessaoProdutos();
    return;
  }

  try {
    user = userString ? JSON.parse(userString) : {};
  } catch (e) {
    console.error('Erro ao ler usuário:', e);
  }

  const nomeCompleto =
    localStorage.getItem('nexus_user_name') ||
    user.nome ||
    user.user_metadata?.nome ||
    user.user_metadata?.full_name ||
    'Usuário';
  const userNameElem = document.getElementById('userName');
  const userRoleElem = document.getElementById('userRole');
  const userAvatarElem = document.getElementById('userAvatar');

  if (userNameElem) userNameElem.textContent = nomeCompleto;
  if (userRoleElem) {
    userRoleElem.textContent = ehOperadorAtual() ? 'Operador' : 'Administrador';
  }
  if (userAvatarElem) {
    const names = nomeCompleto.trim().split(' ').filter(Boolean);
    userAvatarElem.textContent =
      names.length > 1
        ? (names[0][0] + names[names.length - 1][0]).toUpperCase()
        : names[0].substring(0, 2).toUpperCase();
  }

  setupTopbarDropdowns();
  setupAbasNavegacao();
  setupListenersLote();
  setupModalEvents();
  setupConfirmacaoExclusao();
  setupModalSuporte();

  await carregarFornecedoresSugestao();
  await carregarProdutos();

  const isOperador = ehOperadorAtual();
  if (!isOperador) {
    await carregarProdutosPendentes();
  } else {
    const badgeMenuProdutos = document.getElementById('badgeMenuProdutos');
    if (badgeMenuProdutos) badgeMenuProdutos.classList.add('hidden');
  }

  document.getElementById('inputSearchProdutos')?.addEventListener('input', aplicarFiltros);

  document.querySelectorAll('.btn-filtro-status').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const botaoClicado = e.currentTarget;
      statusFiltroAtivo = botaoClicado.getAttribute('data-status') || 'todos';

      document.querySelectorAll('.btn-filtro-status').forEach((b) => {
        b.classList.remove(
          'bg-white',
          'dark:bg-[#1E332C]',
          'text-slate-800',
          'dark:text-slate-100',
          'shadow-2xs',
          'font-semibold'
        );
        b.classList.add('text-slate-500', 'dark:text-slate-400', 'font-medium');
      });

      botaoClicado.classList.remove('text-slate-500', 'dark:text-slate-400', 'font-medium');
      botaoClicado.classList.add(
        'bg-white',
        'dark:bg-[#1E332C]',
        'text-slate-800',
        'dark:text-slate-100',
        'shadow-2xs',
        'font-semibold'
      );

      aplicarFiltros();
    });
  });

  document.getElementById('btnExportar')?.addEventListener('click', exportarProdutosCSV);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', inicializarPaginaProdutos);
} else {
  inicializarPaginaProdutos();
}

function atualizarContadoresFiltro() {
  const lista = Array.isArray(produtosCache) ? produtosCache : [];

  let totalTodos = 0;
  let totalNormal = 0;
  let totalBaixo = 0;
  let totalInativo = 0;

  lista.forEach((p) => {
    totalTodos++;
    const estoque = Number(p.estoque ?? p.quantidade ?? 0);
    const min = Number(p.quantidade_minima ?? p.estoque_minimo ?? 12);
    const ativo = p.ativo !== false;

    if (!ativo) {
      totalInativo++;
    } else if (estoque <= min) {
      totalBaixo++;
    } else {
      totalNormal++;
    }
  });

  atualizarSubtituloItensCadastrados(totalTodos);

  const countTodos = document.getElementById('countFiltroTodos');
  const countNormal = document.getElementById('countFiltroNormal');
  const countBaixo = document.getElementById('countFiltroBaixo');
  const countInativo = document.getElementById('countFiltroInativo');

  if (countTodos) countTodos.textContent = `(${totalTodos})`;
  if (countNormal) countNormal.textContent = `(${totalNormal})`;
  if (countBaixo) countBaixo.textContent = `(${totalBaixo})`;
  if (countInativo) countInativo.textContent = `(${totalInativo})`;
}

function aplicarFiltros() {
  const termo = (document.getElementById('inputSearchProdutos')?.value || '').toLowerCase().trim();
  const lista = Array.isArray(produtosCache) ? produtosCache : [];

  const filtrados = lista.filter((p) => {
    const estoque = Number(p.estoque ?? p.quantidade ?? 0);
    const min = Number(p.quantidade_minima ?? p.estoque_minimo ?? 12);
    const ativo = p.ativo !== false;

    if (statusFiltroAtivo === 'normal' && (!ativo || estoque <= min)) return false;
    if ((statusFiltroAtivo === 'baixo' || statusFiltroAtivo === 'critico') && (!ativo || estoque > min)) return false;
    if (statusFiltroAtivo === 'inativo' && ativo) return false;

    if (!termo) return true;

    const nome = String(p.nome || '').toLowerCase();
    const sku = String(p.sku || '').toLowerCase();
    const categoria = String(p.categoria || '').toLowerCase();
    const fornecedor = String(p.fornecedor || '').toLowerCase();

    return nome.includes(termo) || sku.includes(termo) || categoria.includes(termo) || fornecedor.includes(termo);
  });

  renderizarTabela(filtrados);
}

function setupAbasNavegacao() {
  const tabCatalogo = document.getElementById('tabCatalogo');
  const tabSolicitacoes = document.getElementById('tabSolicitacoes');
  const tabAprovacoes = document.getElementById('tabAprovacoes');

  if (!tabCatalogo || !tabSolicitacoes) return;

  const classeAtiva =
    'flex items-center space-x-2 text-xs font-semibold text-[#0F392B] dark:text-emerald-400 pb-2 border-b-2 border-[#0F392B] dark:border-emerald-400 cursor-pointer';
  const classeInativa =
    'flex items-center space-x-2 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 pb-2 transition-colors cursor-pointer';

  const alternarAba = (nomeAba) => {
    document.body.setAttribute('data-aba-ativa', nomeAba);
    tabCatalogo.className = nomeAba === 'catalogo' ? classeAtiva : classeInativa;
    tabSolicitacoes.className = nomeAba === 'solicitacoes' ? classeAtiva : classeInativa;
    if (tabAprovacoes) {
      tabAprovacoes.className = nomeAba === 'aprovacoes' ? classeAtiva : classeInativa;
    }
  };

  tabCatalogo.addEventListener('click', () => alternarAba('catalogo'));
  tabSolicitacoes.addEventListener('click', () => alternarAba('solicitacoes'));

  if (tabAprovacoes && !ehOperadorAtual()) {
    tabAprovacoes.addEventListener('click', async () => {
      alternarAba('aprovacoes');
      await carregarProdutosPendentes();
    });
  }
}

// =========================================================
// MODAL DE CADASTRO E EDIÇÃO DE PRODUTO
// =========================================================
function atualizarPreviewMargemModal() {
  const previewEl = document.getElementById('previewMargemModal');
  if (!previewEl) return;

  const custo = tratarPrecoInput(document.getElementById('prodPrecoCusto')?.value);
  const venda = tratarPrecoInput(document.getElementById('prodPrecoVenda')?.value);
  const { temMargem, lucroBruto, margemPercentual } = calcularDadosMargem(custo, venda);

  if (!temMargem) {
    previewEl.textContent = '';
    return;
  }

  const sinal = margemPercentual >= 0 ? '+' : '';
  previewEl.textContent = `${sinal}${margemPercentual.toFixed(1)}% (${formatarMoedaBRL(lucroBruto)})`;
  previewEl.className =
    margemPercentual >= 0
      ? 'text-[10px] font-bold text-emerald-600 dark:text-emerald-400'
      : 'text-[10px] font-bold text-rose-600 dark:text-rose-400';
}

function abrirModalNovoProduto() {
  const modal = document.getElementById('modalProduto');
  const form = document.getElementById('formProduto');
  const titulo = document.getElementById('modalTitulo');

  if (!modal || !form) return;

  form.reset();
  const inputId = document.getElementById('prodId');
  const inputSku = document.getElementById('prodSku');
  if (inputId) inputId.value = '';
  if (inputSku) inputSku.value = gerarSKU('');
  if (titulo) titulo.textContent = 'Novo Produto';

  atualizarPreviewMargemModal();
  modal.classList.remove('hidden');
}

function fecharModalProduto() {
  const modal = document.getElementById('modalProduto');
  if (modal) modal.classList.add('hidden');
}

function editarProduto(id) {
  const produto = produtosCache.find((item) => String(item.id) === String(id));
  if (!produto) {
    mostrarNotificacaoToast('Produto não encontrado para edição.', 'erro');
    return;
  }

  const modal = document.getElementById('modalProduto');
  const titulo = document.getElementById('modalTitulo');
  if (!modal) return;

  if (titulo) titulo.textContent = 'Editar Produto';

  const setVal = (elId, val) => {
    const el = document.getElementById(elId);
    if (el) el.value = val ?? '';
  };

  setVal('prodId', produto.id);
  setVal('prodNome', produto.nome || '');
  setVal('prodSku', produto.sku || '');
  setVal('prodCategoria', produto.categoria || '');
  setVal('prodFornecedor', produto.fornecedor || '');
  setVal('prodPrecoCusto', Number(produto.preco_custo || 0) > 0 ? Number(produto.preco_custo) : '');
  setVal('prodPrecoVenda', Number(produto.preco_venda ?? produto.preco ?? 0));
  setVal('prodEstoque', Number(produto.estoque ?? produto.quantidade ?? 0));
  setVal('prodEstoqueMinimo', Number(produto.quantidade_minima ?? produto.estoque_minimo ?? 12));

  atualizarPreviewMargemModal();
  modal.classList.remove('hidden');
}

let isSalvandoProduto = false;

function setupModalEvents() {
  const modal = document.getElementById('modalProduto');
  const form = document.getElementById('formProduto');
  const btnNovo = document.getElementById('btnNovoProduto');
  const btnFechar = document.getElementById('btnFecharModal');
  const btnCancelar = document.getElementById('btnCancelarModal');

  btnNovo?.addEventListener('click', abrirModalNovoProduto);
  btnFechar?.addEventListener('click', fecharModalProduto);
  btnCancelar?.addEventListener('click', fecharModalProduto);

  modal?.addEventListener('click', (e) => {
    if (e.target === modal) fecharModalProduto();
  });

  document.getElementById('prodCategoria')?.addEventListener('input', (e) => {
    const id = document.getElementById('prodId')?.value;
    const skuInput = document.getElementById('prodSku');
    if (!id && skuInput) {
      skuInput.value = gerarSKU(e.target.value);
    }
  });

  document.getElementById('prodPrecoCusto')?.addEventListener('input', atualizarPreviewMargemModal);
  document.getElementById('prodPrecoVenda')?.addEventListener('input', atualizarPreviewMargemModal);

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSalvandoProduto) return;

    const id = (document.getElementById('prodId')?.value || '').trim();
    const nome = (document.getElementById('prodNome')?.value || '').trim();
    const categoria = (document.getElementById('prodCategoria')?.value || '').trim();
    const sku = (document.getElementById('prodSku')?.value || '').trim() || gerarSKU(categoria);
    const fornecedor = (document.getElementById('prodFornecedor')?.value || '').trim();
    const precoCusto = tratarPrecoInput(document.getElementById('prodPrecoCusto')?.value);
    const precoVenda = tratarPrecoInput(document.getElementById('prodPrecoVenda')?.value);
    const estoque = parseInt(document.getElementById('prodEstoque')?.value || '0', 10) || 0;
    const minimoRaw = document.getElementById('prodEstoqueMinimo')?.value;
    const quantidadeMinima = minimoRaw ? Math.max(1, parseInt(minimoRaw, 10) || 12) : 12;

    if (!nome || !categoria) {
      mostrarNotificacaoToast('Preencha o nome e a categoria do produto.', 'erro');
      return;
    }

    const payload = {
      nome,
      sku,
      categoria,
      fornecedor,
      preco_custo: precoCusto,
      preco_venda: precoVenda,
      preco: precoVenda,
      estoque,
      quantidade: estoque,
      quantidade_minima: quantidadeMinima,
      estoque_minimo: quantidadeMinima
    };

    const btnSubmit = form.querySelector('button[type="submit"]');
    const textoOriginal = btnSubmit?.textContent || 'Salvar Produto';
    isSalvandoProduto = true;
    if (btnSubmit) {
      btnSubmit.disabled = true;
      btnSubmit.textContent = 'Salvando...';
    }

    try {
      const url = id ? `/api/produtos/${encodeURIComponent(id)}` : '/api/produtos';
      const method = id ? 'PUT' : 'POST';

      const res = await fetchSeguraProdutos(url, {
        method,
        body: JSON.stringify(payload)
      });

      if (!res) return;

      const data = await res.json().catch(() => ({}));

      if (res.ok) {
        const chaveMeta = data.id || id || sku;
        salvarMetaLocalProduto(chaveMeta, {
          preco_custo: precoCusto,
          quantidade_minima: quantidadeMinima,
          fornecedor
        });
        salvarMetaLocalProduto(`nome:${nome.toLowerCase()}`, {
          preco_custo: precoCusto,
          quantidade_minima: quantidadeMinima,
          fornecedor
        });

        fecharModalProduto();
        const isPendente = data.status === 'pendente' || (!id && ehOperadorAtual());
        mostrarNotificacaoToast(
          id
            ? 'Produto atualizado com sucesso!'
            : isPendente
              ? 'Produto enviado para aprovação do administrador!'
              : 'Produto cadastrado com sucesso!',
          'sucesso'
        );

        await carregarProdutos();
        if (!ehOperadorAtual()) {
          await carregarProdutosPendentes();
        }
      } else {
        mostrarNotificacaoToast(data.error || 'Erro ao salvar produto.', 'erro');
      }
    } catch (err) {
      mostrarNotificacaoToast('Erro de comunicação ao salvar o produto.', 'erro');
    } finally {
      isSalvandoProduto = false;
      if (btnSubmit) {
        btnSubmit.disabled = false;
        btnSubmit.textContent = textoOriginal;
      }
    }
  });
}

let isAlternandoStatus = false;

async function alternarStatusProduto(id, novoAtivo) {
  if (isAlternandoStatus) return;
  isAlternandoStatus = true;

  try {
    const res = await fetchSeguraProdutos(`/api/produtos/${encodeURIComponent(id)}/ativo`, {
      method: 'PATCH',
      body: JSON.stringify({ ativo: Boolean(novoAtivo) })
    });

    if (!res) return;

    const data = await res.json().catch(() => ({}));

    if (res.ok) {
      mostrarNotificacaoToast(
        novoAtivo ? 'Produto ativado no catálogo!' : 'Produto desativado no catálogo.',
        'sucesso'
      );
      await carregarProdutos();
    } else {
      mostrarNotificacaoToast(
        data.error || 'Não foi possível alterar o status do produto.',
        'erro'
      );
    }
  } catch (err) {
    mostrarNotificacaoToast('Erro de comunicação ao alterar o status.', 'erro');
  } finally {
    isAlternandoStatus = false;
  }
}

async function carregarFornecedoresSugestao() {
  try {
    const res = await fetchSeguraProdutos('/api/fornecedores');
    if (!res) return;

    if (res.ok) {
      const dados = await res.json();
      if (Array.isArray(dados)) {
        fornecedoresCache = dados;
      }
    }
  } catch {}
}

function atualizarDatalistsModal() {
  const datalistForn = document.getElementById('listaFornecedores');
  const datalistCat = document.getElementById('listaCategorias');

  if (datalistForn) {
    const nomesDaApi = fornecedoresCache
      .map((f) => (f.nome || f.razao_social || f.empresa || '').trim())
      .filter(Boolean);
    const nomesDosProdutos = produtosCache.map((p) => (p.fornecedor || '').trim()).filter(Boolean);
    const todosFornecedores = [...new Set([...nomesDaApi, ...nomesDosProdutos])].sort();

    const fragForn = document.createDocumentFragment();
    todosFornecedores.forEach((forn) => {
      const opt = document.createElement('option');
      opt.value = forn;
      fragForn.appendChild(opt);
    });
    datalistForn.replaceChildren(fragForn);
  }

  if (datalistCat) {
    const categoriasUnicas = [
      ...new Set(produtosCache.map((p) => (p.categoria || '').trim()).filter(Boolean))
    ].sort();

    const fragCat = document.createDocumentFragment();
    categoriasUnicas.forEach((cat) => {
      const opt = document.createElement('option');
      opt.value = cat;
      fragCat.appendChild(opt);
    });
    datalistCat.replaceChildren(fragCat);
  }
}

function setupTopbarDropdowns() {
  const btnPerfilMenu = document.getElementById('btnPerfilMenu');
  const dropdownPerfil = document.getElementById('dropdownPerfil');
  const btnNotificacoes = document.getElementById('btnNotificacoes');
  const dropdownNotificacoes = document.getElementById('dropdownNotificacoes');
  const sidebarLogoutBtn = document.getElementById('logoutBtn');

  if (btnPerfilMenu && dropdownPerfil) {
    btnPerfilMenu.addEventListener('click', (e) => {
      e.stopPropagation();
      dropdownPerfil.classList.toggle('hidden');
      dropdownNotificacoes?.classList.add('hidden');
    });
  }

  if (btnNotificacoes && dropdownNotificacoes) {
    btnNotificacoes.addEventListener('click', (e) => {
      e.stopPropagation();
      dropdownNotificacoes.classList.toggle('hidden');
      dropdownPerfil?.classList.add('hidden');
      carregarNotificacoesTopo();
    });
  }

  document.addEventListener('click', () => {
    dropdownPerfil?.classList.add('hidden');
    dropdownNotificacoes?.classList.add('hidden');
  });

  if (sidebarLogoutBtn) {
    sidebarLogoutBtn.addEventListener('click', (e) => {
      e.preventDefault();
      encerrarSessaoProdutos();
    });
  }
}

async function carregarNotificacoesTopo() {
  const lista = document.getElementById('listaNotificacoes');
  if (!lista) return;

  let alertasAtivos = true;
  try {
    const prefs = JSON.parse(localStorage.getItem('nexus_prefs'));
    if (prefs && typeof prefs.alertaEstoque === 'boolean') {
      alertasAtivos = prefs.alertaEstoque;
    }
  } catch (e) {}

  if (!alertasAtivos) {
    const box = criarElementoProd('div', 'p-4 text-center');
    const titulo = criarElementoProd(
      'p',
      'text-xs font-semibold text-slate-500 dark:text-slate-400',
      'Alertas visuais desativados'
    );
    const sub = criarElementoProd(
      'p',
      'text-[10px] text-slate-400 dark:text-slate-500 mt-0.5',
      'Pode reativá-los na página de Configurações.'
    );
    box.append(titulo, sub);
    lista.replaceChildren(box);
    document.getElementById('dotNotificacao')?.classList.add('hidden');
    return;
  }

  try {
    const res = await fetchSeguraProdutos('/api/produtos');
    if (!res) return;

    if (res.ok) {
      const produtos = await res.json();
      const metaLocal = obterMetaLocalProdutos();

      const criticos = produtos.filter((p) => {
        if (p.status === 'pendente' || p.status === 'rejeitado') return false;
        const meta = obterMetaPorProduto(p, metaLocal);
        const estoque = Number(p.estoque ?? p.quantidade ?? 0);
        const min = Number(p.quantidade_minima ?? p.estoque_minimo ?? meta.quantidade_minima ?? 12);
        return p.ativo !== false && estoque <= min;
      });

      if (criticos.length === 0) {
        lista.replaceChildren(
          criarElementoProd(
            'div',
            'p-4 text-center text-xs text-slate-400 font-medium',
            'Nenhum alerta pendente. Tudo em ordem!'
          )
        );
        document.getElementById('dotNotificacao')?.classList.add('hidden');
        return;
      }

      document.getElementById('dotNotificacao')?.classList.remove('hidden');
      const frag = document.createDocumentFragment();

      criticos.forEach((p) => {
        const linha = criarElementoProd(
          'div',
          'p-3 hover:bg-slate-50 dark:hover:bg-[#15241F] transition-colors flex items-center justify-between border-b border-slate-100 dark:border-[#1C2C26] last:border-0'
        );
        const info = criarElementoProd('div');
        const nomeProd = criarElementoProd('p', 'font-semibold text-slate-800 dark:text-slate-200 text-xs', p.nome || '');
        const estoqueAtual = p.estoque ?? p.quantidade ?? 0;
        const detalhe = criarElementoProd(
          'p',
          'text-[10px] text-amber-600 dark:text-amber-400 font-medium',
          `Estoque crítico: apenas ${estoqueAtual} un.`
        );
        const badge = criarElementoProd(
          'span',
          'px-2 py-0.5 bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 rounded-md text-[10px] font-bold border border-amber-200/50',
          'Atenção'
        );

        info.append(nomeProd, detalhe);
        linha.append(info, badge);
        frag.appendChild(linha);
      });

      lista.replaceChildren(frag);
    }
  } catch (err) {
    lista.replaceChildren(
      criarElementoProd('div', 'p-4 text-center text-xs text-rose-500 font-medium', 'Erro ao carregar notificações.')
    );
  }
}

function setupModalSuporte() {
  const modal = document.getElementById('modalSuporte');
  const btnAbrir = document.getElementById('btnAbrirSuporte');
  const btnFechar = document.getElementById('btnFecharSuporte');
  const btnFecharModal = document.getElementById('btnFecharSuporteModal');

  if (!modal || !btnAbrir) return;

  const abrirModal = () => modal.classList.remove('hidden');
  const fecharModal = () => modal.classList.add('hidden');

  btnAbrir.addEventListener('click', (e) => {
    e.preventDefault();
    abrirModal();
  });

  if (btnFechar) btnFechar.addEventListener('click', fecharModal);
  if (btnFecharModal) btnFecharModal.addEventListener('click', fecharModal);

  modal.addEventListener('click', (e) => {
    if (e.target === modal) fecharModal();
  });
}

async function carregarProdutos() {
  try {
    const response = await fetchSeguraProdutos('/api/produtos');
    if (!response) return;

    if (response.ok) {
      const dadosApi = await response.json();
      const metaLocal = obterMetaLocalProdutos();

      const apenasAprovados = dadosApi.filter((p) => p.status !== 'pendente' && p.status !== 'rejeitado');

      produtosCache = apenasAprovados.map((p) => {
        const meta = obterMetaPorProduto(p, metaLocal);
        const custoBanco = Number(p.preco_custo ?? p.custo ?? p.preco_compra ?? 0);
        const custoMeta = Number(meta.preco_custo ?? 0);
        const precoCustoReal = custoBanco > 0 ? custoBanco : custoMeta;

        if (precoCustoReal > 0 && p.id) {
          salvarMetaLocalProduto(p.id, {
            preco_custo: precoCustoReal,
            quantidade_minima: p.quantidade_minima ?? p.estoque_minimo ?? meta.quantidade_minima ?? 12,
            fornecedor: p.fornecedor ?? p.fornecedor_nome ?? meta.fornecedor ?? ''
          });
        }

        return {
          ...p,
          preco_custo: precoCustoReal,
          quantidade_minima: p.quantidade_minima ?? p.estoque_minimo ?? meta.quantidade_minima ?? 12,
          fornecedor: p.fornecedor ?? p.fornecedor_nome ?? meta.fornecedor ?? ''
        };
      });
    } else {
      produtosCache = [];
    }

    atualizarDatalistsModal();
    atualizarContadoresFiltro();
    aplicarFiltros();
  } catch (error) {
    produtosCache = [];
    atualizarContadoresFiltro();
    renderizarTabela([]);
  }
}

async function carregarProdutosPendentes() {
  try {
    const res = await fetchSeguraProdutos('/api/produtos/pendentes');
    if (!res) return;

    if (res.ok) {
      const dados = await res.json();
      produtosPendentesCache = Array.isArray(dados) ? dados : [];
    } else {
      produtosPendentesCache = [];
    }

    renderizarTabelaAprovacoes(produtosPendentesCache);
  } catch (err) {
    produtosPendentesCache = [];
    renderizarTabelaAprovacoes([]);
  }
}

function prepararInterfaceCheckboxesAprovacao(tbody) {
  const inputQtd = document.getElementById('inputQtdLote');
  if (inputQtd) {
    const containerQtd = inputQtd.parentElement;
    if (containerQtd && containerQtd.id !== 'containerAcoesEmMassa') {
      const spanCont = criarElementoProd(
        'span',
        'text-xs font-semibold text-slate-500 dark:text-slate-400 px-2',
        '0 selecionado(s)'
      );
      spanCont.id = 'contadorSelecionadosLote';
      containerQtd.replaceChildren(spanCont);
    } else {
      inputQtd.classList.add('hidden');
    }
  }

  if (!tbody) return;
  const tabela = tbody.closest('table');
  const primeiroTh = tabela?.querySelector('thead tr th:first-child');

  if (primeiroTh && !document.getElementById('checkTodosAprovacoes')) {
    const label = criarElementoProd('label', 'inline-flex items-center space-x-3 cursor-pointer select-none');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.id = 'checkTodosAprovacoes';
    cb.className =
      'w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-[#0F392B] focus:ring-emerald-500 cursor-pointer accent-[#0F392B] dark:accent-emerald-500';
    const spanTxt = criarElementoProd('span', '', 'PRODUTO');
    label.append(cb, spanTxt);
    primeiroTh.replaceChildren(label);

    cb.addEventListener('change', (e) => {
      const isChecked = e.target.checked;
      document.querySelectorAll('.check-item-aprovacao').forEach((itemCb) => {
        itemCb.checked = isChecked;
      });
      atualizarEstadoSelecaoAprovacoes();
    });
  }
}

function atualizarEstadoSelecaoAprovacoes() {
  const todosCheckboxes = Array.from(document.querySelectorAll('.check-item-aprovacao'));
  const marcados = todosCheckboxes.filter((cb) => cb.checked);
  const checkTodos = document.getElementById('checkTodosAprovacoes');
  const contadorEl = document.getElementById('contadorSelecionadosLote');

  if (checkTodos) {
    if (todosCheckboxes.length === 0) {
      checkTodos.checked = false;
      checkTodos.indeterminate = false;
      checkTodos.disabled = true;
    } else {
      checkTodos.disabled = false;
      checkTodos.checked = marcados.length === todosCheckboxes.length;
      checkTodos.indeterminate = marcados.length > 0 && marcados.length < todosCheckboxes.length;
    }
  }

  if (contadorEl) {
    contadorEl.textContent = `${marcados.length} selecionado(s)`;
    contadorEl.className =
      marcados.length > 0
        ? 'text-xs font-bold text-emerald-600 dark:text-emerald-400 px-2'
        : 'text-xs font-semibold text-slate-500 dark:text-slate-400 px-2';
  }
}

async function renderizarTabelaAprovacoes(pendentes) {
  const tbody = document.getElementById('tabelaAprovacoesBody');
  const badgeAprovacoes = document.getElementById('badgeTabAprovacoes');
  const badgeSolicitacoes = document.getElementById('badgeTabSolicitacoes');
  const badgeMenuProdutos = document.getElementById('badgeMenuProdutos');
  const containerAcoesLote = document.getElementById('containerAcoesEmMassa');

  const isOperador = ehOperadorAtual();
  if (isOperador) {
    if (badgeMenuProdutos) badgeMenuProdutos.classList.add('hidden');
    return;
  }

  prepararInterfaceCheckboxesAprovacao(tbody);

  const qtdAprovacoes = Array.isArray(pendentes) ? pendentes.length : 0;

  if (containerAcoesLote) {
    if (qtdAprovacoes > 0) {
      containerAcoesLote.classList.remove('hidden');
    } else {
      containerAcoesLote.classList.add('hidden');
    }
  }

  let qtdSolicitacoes = 0;
  try {
    const token =
      localStorage.getItem('token') || localStorage.getItem('access_token') || localStorage.getItem('nexus_token');
    const resSol = await fetch('/api/solicitacoes', { headers: { Authorization: `Bearer ${token}` } });
    if (resSol.ok) {
      const solicitacoes = await resSol.json();
      const pendentesSol = Array.isArray(solicitacoes)
        ? solicitacoes.filter((s) => (s.status || '').toLowerCase() === 'pendente')
        : [];
      qtdSolicitacoes = pendentesSol.length;

      if (badgeSolicitacoes) {
        if (qtdSolicitacoes > 0) {
          badgeSolicitacoes.textContent = qtdSolicitacoes;
          badgeSolicitacoes.classList.remove('hidden');
        } else {
          badgeSolicitacoes.classList.add('hidden');
        }
      }
    }
  } catch (e) {
    console.warn('Erro ao buscar contagem de solicitações:', e);
  }

  const totalGeralPendentes = qtdAprovacoes + qtdSolicitacoes;
  localStorage.setItem('nexus_pendentes_cache', totalGeralPendentes);

  if (badgeAprovacoes) {
    if (qtdAprovacoes > 0) {
      badgeAprovacoes.textContent = qtdAprovacoes;
      badgeAprovacoes.classList.remove('hidden');
    } else {
      badgeAprovacoes.textContent = '0';
      badgeAprovacoes.classList.add('hidden');
    }
  }

  if (badgeMenuProdutos) {
    if (totalGeralPendentes > 0) {
      badgeMenuProdutos.textContent = totalGeralPendentes;
      badgeMenuProdutos.classList.remove('hidden');
    } else {
      badgeMenuProdutos.classList.add('hidden');
    }
  }

  if (!tbody) return;

  if (qtdAprovacoes === 0) {
    const trVazio = criarElementoProd('tr');
    const tdVazio = criarElementoProd(
      'td',
      'py-12 text-center text-slate-400 font-medium text-xs',
      'Nenhum produto pendente de aprovação no momento.'
    );
    tdVazio.colSpan = 6;
    trVazio.appendChild(tdVazio);
    tbody.replaceChildren(trVazio);
    atualizarEstadoSelecaoAprovacoes();
    return;
  }

  const frag = document.createDocumentFragment();

  pendentes.forEach((p) => {
    const precoVenda = formatarMoedaBRL(p.preco_venda ?? p.preco ?? 0);
    const estoque = Number(p.estoque ?? p.quantidade ?? 0);
    const dataSubmissao = p.created_at ? new Date(p.created_at).toLocaleDateString('pt-BR') : 'Data N/A';

    const tr = criarElementoProd('tr', 'hover:bg-slate-50/80 dark:hover:bg-[#15241F]/60 transition-colors');

    const tdProd = criarElementoProd('td', 'py-3.5 px-6');
    const labelProd = criarElementoProd('label', 'flex items-center space-x-3 cursor-pointer');
    const cbItem = document.createElement('input');
    cbItem.type = 'checkbox';
    cbItem.value = String(p.id);
    cbItem.className =
      'check-item-aprovacao w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-[#0F392B] focus:ring-emerald-500 cursor-pointer accent-[#0F392B] dark:accent-emerald-500 shrink-0';
    cbItem.addEventListener('change', atualizarEstadoSelecaoAprovacoes);

    const infoProd = criarElementoProd('div');
    const pNome = criarElementoProd('p', 'font-bold text-slate-800 dark:text-slate-200 text-xs', p.nome || 'Sem nome');
    const pSku = criarElementoProd('p', 'text-[10px] text-slate-400 font-medium', p.sku || 'N/A');
    infoProd.append(pNome, pSku);
    labelProd.append(cbItem, infoProd);
    tdProd.appendChild(labelProd);

    const tdCat = criarElementoProd('td', 'py-3.5 px-4 text-xs font-medium text-slate-600 dark:text-slate-300', p.categoria || 'Geral');
    const tdEst = criarElementoProd('td', 'py-3.5 px-4 text-xs font-semibold text-slate-800 dark:text-slate-200', `${estoque} un.`);
    const tdPreco = criarElementoProd('td', 'py-3.5 px-4 text-xs font-bold text-slate-800 dark:text-slate-100', precoVenda);
    const tdData = criarElementoProd('td', 'py-3.5 px-4 text-xs text-slate-500 dark:text-slate-400', dataSubmissao);

    const tdAcoes = criarElementoProd('td', 'py-3.5 px-6 text-right space-x-2 whitespace-nowrap');
    const btnAprovar = criarElementoProd(
      'button',
      'px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-xl text-xs transition-colors shadow-xs cursor-pointer'
    );
    btnAprovar.type = 'button';
    btnAprovar.append(criarElementoProd('i', 'fa-solid fa-check mr-1'), document.createTextNode('Aprovar'));
    btnAprovar.addEventListener('click', () => moderarProduto(p.id, 'aprovado'));

    const btnRejeitar = criarElementoProd(
      'button',
      'px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white font-semibold rounded-xl text-xs transition-colors shadow-xs cursor-pointer'
    );
    btnRejeitar.type = 'button';
    btnRejeitar.append(criarElementoProd('i', 'fa-solid fa-xmark mr-1'), document.createTextNode('Rejeitar'));
    btnRejeitar.addEventListener('click', () => moderarProduto(p.id, 'rejeitado'));

    tdAcoes.append(btnAprovar, btnRejeitar);
    tr.append(tdProd, tdCat, tdEst, tdPreco, tdData, tdAcoes);
    frag.appendChild(tr);
  });

  tbody.replaceChildren(frag);
  atualizarEstadoSelecaoAprovacoes();
}

let isModerandoProduto = false;

async function moderarProduto(id, novoStatus) {
  if (isModerandoProduto) return;

  const isAprovacao = novoStatus === 'aprovado';
  const acaoTexto = isAprovacao ? 'aprovar' : 'rejeitar';

  const mensagem = `Deseja realmente ${acaoTexto} este produto?`;
  const tipoModal = isAprovacao ? 'sucesso' : 'perigo';

  let confirmado = false;
  if (typeof window.mostrarConfirmacaoCustomizada === 'function') {
    confirmado = await window.mostrarConfirmacaoCustomizada(mensagem, tipoModal);
  } else {
    confirmado = confirm(mensagem);
  }

  if (!confirmado) return;

  isModerandoProduto = true;
  try {
    await executarModeracao(id, novoStatus);
  } finally {
    isModerandoProduto = false;
  }
}

function setupListenersLote() {
  const btnAprovarLote = document.getElementById('btnAprovarLote');
  const btnRejeitarLote = document.getElementById('btnRejeitarLote');

  btnAprovarLote?.addEventListener('click', () => moderarLoteProdutos('aprovado'));
  btnRejeitarLote?.addEventListener('click', () => moderarLoteProdutos('rejeitado'));
}

let isModerandoLote = false;

async function moderarLoteProdutos(novoStatus) {
  if (isModerandoLote) return;

  if (!produtosPendentesCache || produtosPendentesCache.length === 0) {
    mostrarNotificacaoToast('Não há produtos pendentes para processar.', 'erro');
    return;
  }

  const checkboxesMarcados = Array.from(document.querySelectorAll('.check-item-aprovacao:checked'));
  const idsSelecionados = checkboxesMarcados.map((cb) => String(cb.value));

  if (idsSelecionados.length === 0) {
    mostrarNotificacaoToast('Selecione pelo menos um produto nos checkboxes para processar em lote.', 'erro');
    return;
  }

  const itensParaProcessar = produtosPendentesCache.filter((item) =>
    idsSelecionados.includes(String(item.id))
  );

  const isAprovacao = novoStatus === 'aprovado';
  const acaoTexto = isAprovacao ? 'aprovar' : 'rejeitar';
  const tipoModal = isAprovacao ? 'sucesso' : 'perigo';

  const mensagem = `Deseja realmente ${acaoTexto} ${itensParaProcessar.length} produto(s) selecionado(s)?`;

  let confirmado = false;
  if (typeof window.mostrarConfirmacaoCustomizada === 'function') {
    confirmado = await window.mostrarConfirmacaoCustomizada(mensagem, tipoModal);
  } else {
    confirmado = confirm(mensagem);
  }

  if (!confirmado) return;

  isModerandoLote = true;
  let sucessos = 0;
  try {
    for (const item of itensParaProcessar) {
      try {
        const res = await fetchSeguraProdutos(`/api/produtos/${item.id}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status: novoStatus })
        });
        if (res && res.ok) sucessos++;
      } catch (e) {
        console.error(`Erro ao processar item ${item.id}:`, e);
      }
    }

    const acaoMsg = isAprovacao ? 'aprovado(s)' : 'rejeitado(s)';
    mostrarNotificacaoToast(`${sucessos} de ${itensParaProcessar.length} produto(s) ${acaoMsg} com sucesso!`, 'sucesso');

    await carregarProdutos();
    await carregarProdutosPendentes();
  } finally {
    isModerandoLote = false;
  }
}

async function executarModeracao(id, novoStatus) {
  try {
    const res = await fetchSeguraProdutos(`/api/produtos/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status: novoStatus })
    });

    if (!res) return;

    if (res.ok) {
      const acaoMsg = novoStatus === 'aprovado' ? 'aprovado' : 'rejeitado';
      mostrarNotificacaoToast(`Produto ${acaoMsg} com sucesso!`, 'sucesso');

      await carregarProdutos();
      await carregarProdutosPendentes();
    } else {
      const data = await res.json();
      mostrarNotificacaoToast(data.error || 'Erro ao moderar o produto.', 'erro');
    }
  } catch (err) {
    mostrarNotificacaoToast('Ocorreu um erro de comunicação com o servidor.', 'erro');
  }
}

function obterNumColunasTabela(tbody) {
  const thCount = tbody?.closest('table')?.querySelectorAll('thead tr th')?.length;
  return thCount && thCount > 0 ? thCount : 7;
}

function criarBotaoIconeAcao(titulo, classesCor, iconeClasse, onClickHandler) {
  const btn = criarElementoProd(
    'button',
    `p-1.5 rounded-lg transition-colors cursor-pointer ${classesCor}`
  );
  btn.type = 'button';
  btn.title = titulo;
  btn.setAttribute('aria-label', titulo);
  btn.appendChild(criarElementoProd('i', iconeClasse));
  btn.addEventListener('click', onClickHandler);
  return btn;
}

// Renderização segura da tabela de catálogo por DOM (sem innerHTML)
function renderizarTabela(lista) {
  const tbody = document.getElementById('tabelaProdutosBody');
  if (!tbody) return;

  const totalColunas = obterNumColunasTabela(tbody);
  const podeGerirStatusEExcluir = podeAlterarAtivoOuExcluir();

  if (!lista || lista.length === 0) {
    const tr = criarElementoProd('tr');
    const td = criarElementoProd(
      'td',
      'py-12 text-center text-slate-400 font-medium text-xs',
      'Nenhum produto encontrado.'
    );
    td.colSpan = totalColunas;
    tr.appendChild(td);
    tbody.replaceChildren(tr);
    return;
  }

  const frag = document.createDocumentFragment();

  lista.forEach((p, idx) => {
    const nomeLiteral = String(p.nome ?? '');
    const skuLiteral = String(p.sku ?? 'N/A');
    const categoriaLiteral = String(p.categoria ?? 'Geral');

    const estoque = Number(p.estoque ?? p.quantidade ?? 0);
    const min = Number(p.quantidade_minima ?? p.estoque_minimo ?? 12);
    const custo = Number(p.preco_custo ?? 0);
    const venda = Number(p.preco_venda ?? p.preco ?? 0);
    const { temMargem, lucroBruto, margemPercentual } = calcularDadosMargem(custo, venda);
    const ativo = p.ativo !== false;

    const tr = criarElementoProd('tr', 'hover:bg-slate-50/80 dark:hover:bg-[#15241F]/60 transition-colors');

    // Coluna 1: Produto
    const tdProd = criarElementoProd('td', 'py-3.5 px-6');
    const flexProd = criarElementoProd('div', 'flex items-center space-x-3');
    const iniciais =
      nomeLiteral
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((parte) => parte[0])
        .join('')
        .toUpperCase() || 'PR';
    const avatar = criarElementoProd(
      'div',
      `w-9 h-9 rounded-xl font-bold text-xs flex items-center justify-center shrink-0 ${avatarBgColors[idx % avatarBgColors.length]}`,
      iniciais
    );
    const infoProd = criarElementoProd('div');
    const pNome = criarElementoProd('p', 'font-bold text-slate-800 dark:text-slate-200 text-xs', nomeLiteral);
    const pSku = criarElementoProd('p', 'text-[10px] text-slate-400 font-medium', skuLiteral);
    infoProd.append(pNome, pSku);
    flexProd.append(avatar, infoProd);
    tdProd.appendChild(flexProd);

    // Coluna 2: Categoria
    const tdCat = criarElementoProd(
      'td',
      'py-3.5 px-4 text-xs font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap',
      categoriaLiteral
    );

    // Coluna 3: Estoque / Mín.
    const tdEst = criarElementoProd('td', 'py-3.5 px-4 text-xs whitespace-nowrap');
    const pEst = criarElementoProd('p', 'font-semibold text-slate-800 dark:text-slate-200', `${estoque} un.`);
    const pMin = criarElementoProd('p', 'text-[10px] text-slate-400', `Mín: ${min} un.`);
    tdEst.append(pEst, pMin);

    // Coluna 4: Preço de custo
    const tdCusto = criarElementoProd(
      'td',
      'py-3.5 px-4 text-xs font-medium text-slate-700 dark:text-slate-300 whitespace-nowrap',
      formatarMoedaBRL(custo)
    );

    // Coluna 5: Venda & Margem (+XX.X% (R$ ...))
    const tdPreco = criarElementoProd('td', 'py-3.5 px-4 text-xs whitespace-nowrap');
    const pVenda = criarElementoProd(
      'p',
      'font-bold text-slate-800 dark:text-slate-100',
      formatarMoedaBRL(venda)
    );

    let textoMargem = 'N/A';
    let classeMargem = 'text-[10px] text-slate-400 font-medium';
    if (temMargem) {
      const sinal = margemPercentual >= 0 ? '+' : '';
      textoMargem = `${sinal}${margemPercentual.toFixed(1)}% (${formatarMoedaBRL(lucroBruto)})`;
      classeMargem =
        margemPercentual >= 0
          ? 'text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold'
          : 'text-[10px] text-rose-600 dark:text-rose-400 font-semibold';
    }
    const pMargem = criarElementoProd('p', classeMargem, textoMargem);
    tdPreco.append(pVenda, pMargem);

    // Coluna 6: Status
    const tdStatus = criarElementoProd('td', 'py-3.5 px-4 text-xs whitespace-nowrap');
    const statusLabel = !ativo ? 'Inativo' : estoque <= min ? 'Estoque baixo' : 'Estoque normal';
    const statusClass = !ativo
      ? 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
      : estoque <= min
        ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300'
        : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300';
    tdStatus.appendChild(
      criarElementoProd('span', `px-2.5 py-1 rounded-full text-[11px] font-semibold ${statusClass}`, statusLabel)
    );

    // Coluna 7: Ações (Editar liberado; Alternar Status e Excluir apenas para administrador)
    const tdAcoes = criarElementoProd('td', 'py-3.5 px-6 text-right space-x-1 whitespace-nowrap');

    tdAcoes.appendChild(
      criarBotaoIconeAcao(
        'Editar produto',
        'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1A2D26]',
        'fa-regular fa-pen-to-square text-xs',
        () => editarProduto(p.id)
      )
    );

    if (podeGerirStatusEExcluir) {
      tdAcoes.appendChild(
        criarBotaoIconeAcao(
          ativo ? 'Desativar produto' : 'Ativar produto',
          ativo
            ? 'text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30'
            : 'text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30',
          ativo ? 'fa-solid fa-toggle-on text-sm' : 'fa-solid fa-toggle-off text-sm',
          () => alternarStatusProduto(p.id, !ativo)
        )
      );

      const btnExcluir = criarBotaoIconeAcao(
        'Excluir produto',
        'text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40',
        'fa-regular fa-trash-can text-xs',
        () => confirmarExclusaoProduto(p.id, nomeLiteral)
      );
      btnExcluir.dataset.produtoId = String(p.id);
      tdAcoes.appendChild(btnExcluir);
    }

    tr.append(tdProd, tdCat, tdEst, tdCusto, tdPreco, tdStatus, tdAcoes);
    frag.appendChild(tr);
  });

  tbody.replaceChildren(frag);
}

let isExcluindoProduto = false;

async function executarExclusaoProduto(idAlvo) {
  if (!idAlvo || isExcluindoProduto) return;
  isExcluindoProduto = true;

  try {
    const res = await fetchSeguraProdutos(`/api/produtos/${encodeURIComponent(idAlvo)}`, {
      method: 'DELETE'
    });
    if (!res) return;

    const data = await res.json().catch(() => ({}));

    if (res.ok) {
      mostrarNotificacaoToast('Produto excluído com sucesso!', 'sucesso');
      await carregarProdutos();
      if (!ehOperadorAtual()) {
        await carregarProdutosPendentes();
      }
    } else {
      mostrarNotificacaoToast(data.error || 'Erro ao excluir o produto.', 'erro');
    }
  } catch (err) {
    mostrarNotificacaoToast('Ocorreu um erro de comunicação com o servidor.', 'erro');
  } finally {
    isExcluindoProduto = false;
  }
}

async function confirmarExclusaoProduto(id, nomeProdutoExplicitado = null) {
  const produtoEncontrado = produtosCache.find((item) => String(item.id) === String(id));
  const nomeLiteral = String(nomeProdutoExplicitado ?? produtoEncontrado?.nome ?? 'este produto');

  produtoParaExcluirId = id;
  const mensagem = `Deseja realmente excluir o produto "${nomeLiteral}"? Esta ação não pode ser desfeita.`;

  let confirmado = false;
  if (typeof window.mostrarConfirmacaoCustomizada === 'function') {
    confirmado = await window.mostrarConfirmacaoCustomizada(mensagem, 'perigo');
  } else {
    confirmado = confirm(mensagem);
  }

  if (confirmado) {
    await executarExclusaoProduto(id);
  }
  produtoParaExcluirId = null;
}

function fecharModalConfirmacao() {
  produtoParaExcluirId = null;
  const modal = document.getElementById('modalConfirmacaoCustom');
  if (modal) {
    modal.classList.add('hidden');
  }
}

function setupConfirmacaoExclusao() {
  // Mantido para compatibilidade com inicialização
}

function mostrarNotificacaoToast(mensagem, tipo = 'sucesso') {
  if (typeof window.showToast === 'function') {
    window.showToast(mensagem, tipo);
    return;
  }

  const container = document.getElementById('toastContainer') || document.body;
  const toast = criarElementoProd(
    'div',
    `px-4 py-3 rounded-xl shadow-lg text-xs font-semibold text-white pointer-events-auto transition-opacity ${
      tipo === 'erro' ? 'bg-rose-600' : 'bg-emerald-600'
    }`,
    mensagem
  );
  container.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 3500);
}

function exportarProdutosCSV() {
  if (!produtosCache || produtosCache.length === 0) {
    mostrarNotificacaoToast('Não há produtos para exportar.', 'erro');
    return;
  }

  const cabecalhos = [
    'SKU',
    'Produto',
    'Categoria',
    'Fornecedor',
    'Estoque Atual',
    'Estoque Minimo',
    'Preco Custo (R$)',
    'Preco Venda (R$)',
    'Margem (%)',
    'Status'
  ];
  const linhas = produtosCache.map((p) => {
    const estoque = Number(p.estoque ?? p.quantidade ?? 0);
    const min = Number(p.quantidade_minima ?? p.estoque_minimo ?? 12);
    const custo = Number(p.preco_custo ?? 0);
    const venda = Number(p.preco_venda ?? p.preco ?? 0);
    const { temMargem, margemPercentual } = calcularDadosMargem(custo, venda);
    const status = p.ativo === false ? 'Inativo' : estoque <= min ? 'Estoque baixo' : 'Estoque normal';

    return [
      `"${p.sku || ''}"`,
      `"${(p.nome || '').replace(/"/g, '""')}"`,
      `"${p.categoria || 'Geral'}"`,
      `"${(p.fornecedor || 'Não informado').replace(/"/g, '""')}"`,
      estoque,
      min,
      custo.toFixed(2).replace('.', ','),
      venda.toFixed(2).replace('.', ','),
      temMargem ? `${margemPercentual.toFixed(1).replace('.', ',')}%` : 'N/A',
      `"${status}"`
    ].join(';');
  });

  const csvContent = '\uFEFF' + [cabecalhos.join(';'), ...linhas].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', `catalogo_produtos_${new Date().toISOString().slice(0, 10)}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

window.atualizarEstadoSelecaoAprovacoes = atualizarEstadoSelecaoAprovacoes;
window.moderarProduto = moderarProduto;
window.editarProduto = editarProduto;
window.alternarStatusProduto = alternarStatusProduto;
window.confirmarExclusaoProduto = confirmarExclusaoProduto;
window.fecharModalConfirmacao = fecharModalConfirmacao;