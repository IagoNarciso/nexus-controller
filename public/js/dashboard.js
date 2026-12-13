let isRedirectingDashboard = false;
let dashboardRefreshInterval = null;
let graficoCategoriaInstance = null;

function criarElemento(tag, className = '', textContent = null) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (textContent !== null && textContent !== undefined) {
    el.textContent = String(textContent);
  }
  return el;
}

// Função centralizada para requisições autenticadas e prevenção de loop 401 no Dashboard
async function fetchSeguraDashboard(url, options = {}) {
  const token =
    localStorage.getItem('token') ||
    localStorage.getItem('access_token') ||
    localStorage.getItem('nexus_token');

  if (!token) {
    encerrarSessaoDashboard();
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
      encerrarSessaoDashboard();
      return null;
    }

    return response;
  } catch (error) {
    throw error;
  }
}

function encerrarSessaoDashboard() {
  if (isRedirectingDashboard) return;
  isRedirectingDashboard = true;

  if (dashboardRefreshInterval) {
    clearInterval(dashboardRefreshInterval);
    dashboardRefreshInterval = null;
  }

  console.warn('Sessão expirada ou inválida no Dashboard (401). Redirecionando para login...');
  localStorage.removeItem('token');
  localStorage.removeItem('access_token');
  localStorage.removeItem('nexus_token');
  localStorage.removeItem('nexus_user');
  localStorage.removeItem('nexus_user_name');
  localStorage.clear();
  sessionStorage.clear();

  window.location.replace('login.html');
}

document.addEventListener('DOMContentLoaded', async () => {
  // Aplicar preferências visuais do usuário (Modo Compacto e Alertas)
  aplicarPreferenciasGlobais();

  // 1. Validar Autenticação
  const token =
    localStorage.getItem('token') ||
    localStorage.getItem('access_token') ||
    localStorage.getItem('nexus_token');
  const userString = localStorage.getItem('nexus_user');
  let user = {};

  if (!token) {
    encerrarSessaoDashboard();
    return;
  }

  try {
    user = userString ? JSON.parse(userString) : {};
  } catch (e) {
    console.error('Erro ao ler usuário do localStorage:', e);
  }

  // 2. Preencher Nome do Usuário, Saudação, Iniciais E NOME DA EMPRESA
  const nomeCompleto =
    localStorage.getItem('nexus_user_name') ||
    user.nome ||
    user.user_metadata?.nome ||
    user.user_metadata?.full_name ||
    'Usuário';

  const userNameElem = document.getElementById('userName');
  const welcomeNameElem = document.getElementById('welcomeName');
  const userAvatarElem = document.getElementById('userAvatar');
  const nomeEmpresaElem = document.getElementById('nomeEmpresaDestaque');

  if (userNameElem) userNameElem.textContent = nomeCompleto;
  if (welcomeNameElem) welcomeNameElem.textContent = nomeCompleto.split(' ')[0];

  if (nomeEmpresaElem) {
    const nomeDaEmpresa =
      localStorage.getItem('nexus_user_empresa') ||
      user.nome_empresa ||
      user.empresa ||
      user.user_metadata?.nome_empresa ||
      user.user_metadata?.empresa ||
      'Minha Empresa';
    nomeEmpresaElem.textContent = nomeDaEmpresa;
  }

  if (userAvatarElem) {
    const names = nomeCompleto.trim().split(' ').filter(Boolean);
    let initials = 'US';

    if (names.length >= 2) {
      initials = (names[0][0] + names[names.length - 1][0]).toUpperCase();
    } else if (names.length === 1 && names[0].length > 0) {
      initials = names[0].substring(0, 2).toUpperCase();
    }

    userAvatarElem.textContent = initials;
  }

  // 3. Botão de Logout
  const logoutBtn = document.getElementById('logoutBtn');
  const topbarLogoutBtn = document.getElementById('topbarLogoutBtn');

  const realizarLogout = (e) => {
    if (e) e.preventDefault();
    encerrarSessaoDashboard();
  };

  if (logoutBtn) logoutBtn.addEventListener('click', realizarLogout);
  if (topbarLogoutBtn) topbarLogoutBtn.addEventListener('click', realizarLogout);

  // 4. Configurar o Dropdown Customizado de Histórico Mensal via DOM
  const btnFiltroMes = document.getElementById('btnFiltroMes');
  const dropdownFiltroMes = document.getElementById('dropdownFiltroMes');
  const listaOpcoesMes = document.getElementById('listaOpcoesMes');
  const labelMesAtual = document.getElementById('labelMesAtual');

  const dataHoje = new Date();
  const mesAtualPadrao = `${dataHoje.getFullYear()}-${String(dataHoje.getMonth() + 1).padStart(2, '0')}`;
  window.mesFiltroAtivo = mesAtualPadrao;
  window.periodoGraficoAtivo = '7';

  if (btnFiltroMes && dropdownFiltroMes && listaOpcoesMes) {
    btnFiltroMes.addEventListener('click', (e) => {
      e.stopPropagation();
      dropdownFiltroMes.classList.toggle('hidden');
    });

    document.addEventListener('click', () => {
      dropdownFiltroMes.classList.add('hidden');
    });

    const nomesMeses = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
    const fragmentoOpcoes = document.createDocumentFragment();

    const criarBotaoOpcaoMes = (valor, rotulo, classeExtra = 'text-slate-700 dark:text-slate-300 font-medium') => {
      const btn = criarElemento(
        'button',
        `opcao-mes w-full text-left px-4 py-2 hover:bg-slate-50 dark:hover:bg-[#172722] ${classeExtra} transition-colors flex items-center justify-between cursor-pointer`
      );
      btn.type = 'button';
      btn.dataset.valor = valor;
      btn.dataset.rotulo = rotulo;

      const spanRotulo = criarElemento('span', '', rotulo);
      btn.appendChild(spanRotulo);

      btn.addEventListener('click', () => {
        if (labelMesAtual) labelMesAtual.textContent = rotulo;
        dropdownFiltroMes.classList.add('hidden');
        window.mesFiltroAtivo = valor;
        carregarDadosDashboard(window.mesFiltroAtivo, window.periodoGraficoAtivo, false);
      });

      return btn;
    };

    for (let i = 0; i < 6; i++) {
      const d = new Date(dataHoje.getFullYear(), dataHoje.getMonth() - i, 1);
      const valor = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const nomeMes = nomesMeses[d.getMonth()];
      const ano = d.getFullYear();

      const rotulo =
        i === 0
          ? `Este mês (${nomeMes}/${ano})`
          : i === 1
            ? `Mês passado (${nomeMes}/${ano})`
            : `${nomeMes}/${ano}`;

      if (i === 0 && labelMesAtual) {
        labelMesAtual.textContent = rotulo;
      }

      fragmentoOpcoes.appendChild(criarBotaoOpcaoMes(valor, rotulo));
    }

    const divisor = criarElemento('div', 'border-t border-slate-100 dark:border-[#1C2C26] my-1');
    fragmentoOpcoes.appendChild(divisor);

    fragmentoOpcoes.appendChild(
      criarBotaoOpcaoMes('todos', 'Todo o histórico', 'text-emerald-600 dark:text-emerald-400 font-bold')
    );

    listaOpcoesMes.replaceChildren(fragmentoOpcoes);
  }

  // 5. Carregamento Inicial e Atualização em Tempo Real a cada 30s
  await carregarDadosDashboard(window.mesFiltroAtivo, window.periodoGraficoAtivo, false);

  dashboardRefreshInterval = setInterval(() => {
    if (!isRedirectingDashboard) {
      carregarDadosDashboard(window.mesFiltroAtivo, window.periodoGraficoAtivo, true);
    }
  }, 30000);

  // 6. Configuração do Dropdown Customizado do Gráfico de Movimentação
  const btnPeriodoMov = document.getElementById('btnPeriodoMov');
  const dropdownPeriodoMov = document.getElementById('dropdownPeriodoMov');
  const labelPeriodoMov = document.getElementById('labelPeriodoMov');

  if (btnPeriodoMov && dropdownPeriodoMov) {
    btnPeriodoMov.addEventListener('click', (e) => {
      e.stopPropagation();
      dropdownPeriodoMov.classList.toggle('hidden');
    });

    document.addEventListener('click', () => {
      dropdownPeriodoMov.classList.add('hidden');
    });

    dropdownPeriodoMov.querySelectorAll('.opcao-periodo').forEach((opcao) => {
      opcao.addEventListener('click', (e) => {
        const valor = e.currentTarget.getAttribute('data-valor');
        const texto = e.currentTarget.textContent;

        window.periodoGraficoAtivo = valor;
        btnPeriodoMov.setAttribute('data-valor', valor);

        if (labelPeriodoMov) labelPeriodoMov.textContent = texto;
        dropdownPeriodoMov.classList.add('hidden');

        carregarDadosDashboard(window.mesFiltroAtivo, valor, false);
      });
    });
  }

  // 7. Configuração do Modal de Suporte e Dropdowns da Topbar
  setupModalSuporte();
  setupTopbarDropdowns();
});

// Aplica as preferências globais salvas no localStorage (Modo Compacto e Alertas)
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

    const containerAlertas = document.getElementById('lowStockList');
    if (containerAlertas && prefs.alertaEstoque === false) {
      containerAlertas.style.opacity = '0.3';
      containerAlertas.title = 'Alertas visuais desativados nas configurações';
    }
  } catch (err) {
    console.warn('Erro ao aplicar preferências globais:', err);
  }
}

// Controle dos menus suspensos da Topbar (Perfil e Notificações)
function setupTopbarDropdowns() {
  const btnPerfilMenu = document.getElementById('btnPerfilMenu');
  const dropdownPerfil = document.getElementById('dropdownPerfil');
  const btnNotificacoes = document.getElementById('btnNotificacoes');
  const dropdownNotificacoes = document.getElementById('dropdownNotificacoes');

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
}

// Função para abrir e fechar o modal de suporte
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

function criarPlaceholderSpinner(corIcone = 'text-emerald-500', texto = 'Carregando...', classeWrapper = 'inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 dark:text-slate-500 animate-pulse') {
  const wrapper = criarElemento('span', classeWrapper);
  const icone = criarElemento('i', `fa-solid fa-circle-notch fa-spin ${corIcone}`.trim());
  wrapper.appendChild(icone);
  if (texto) {
    wrapper.appendChild(document.createTextNode(` ${texto}`));
  }
  return wrapper;
}

function criarPlaceholderLista(corIcone, mensagem, extraPadding = 'p-4 bg-slate-50 dark:bg-[#14231E] rounded-xl') {
  const box = criarElemento(
    'div',
    `${extraPadding} text-xs text-slate-400 dark:text-slate-500 flex items-center justify-center gap-2 animate-pulse`
  );
  const icone = criarElemento('i', `fa-solid fa-circle-notch fa-spin ${corIcone}`);
  const span = criarElemento('span', '', mensagem);
  box.append(icone, span);
  return box;
}

// Exibe placeholders animados de carregamento nos cards e listas do Dashboard
function exibirEstadoCarregamentoDashboard() {
  const elVendasMes = document.getElementById('cardVendasMes');
  const elGastosMes = document.getElementById('cardGastosMes');
  const elTotalProdutos = document.getElementById('statTotalProdutos');
  const elValorEstoque = document.getElementById('statValorEstoque');
  const statBadge = document.getElementById('statEstoqueBaixo');
  const elSaidasMes = document.getElementById('statSaidasMes');

  if (elVendasMes) elVendasMes.replaceChildren(criarPlaceholderSpinner('text-emerald-500'));
  if (elGastosMes) elGastosMes.replaceChildren(criarPlaceholderSpinner('text-amber-500'));
  if (elTotalProdutos) elTotalProdutos.replaceChildren(criarPlaceholderSpinner('text-indigo-500'));
  if (elValorEstoque) elValorEstoque.replaceChildren(criarPlaceholderSpinner('text-emerald-500'));
  if (statBadge) statBadge.replaceChildren(criarPlaceholderSpinner('text-amber-500'));
  if (elSaidasMes) elSaidasMes.replaceChildren(criarPlaceholderSpinner('text-purple-500'));

  const elGiroTopo = document.getElementById('resumoGiro');
  const elCoberturaTopo = document.getElementById('resumoCobertura');
  const elPedidosTopo = document.getElementById('resumoPedidos');
  const classeResumo = 'inline-flex items-center gap-1.5 text-xs font-normal text-emerald-300/80 animate-pulse';

  if (elGiroTopo) elGiroTopo.replaceChildren(criarPlaceholderSpinner('', 'Carregando...', classeResumo));
  if (elCoberturaTopo) elCoberturaTopo.replaceChildren(criarPlaceholderSpinner('', 'Carregando...', classeResumo));
  if (elPedidosTopo) elPedidosTopo.replaceChildren(criarPlaceholderSpinner('', 'Carregando...', classeResumo));

  const listaMaisVendidos = document.getElementById('listaMaisVendidos');
  const listaMaisCaros = document.getElementById('listaMaisCaros');
  const listContainer = document.getElementById('lowStockList');
  const badgeContainer = document.getElementById('lowStockBadge');
  const containerPercentuais = document.getElementById('listaCategoriasPercentual');

  if (listaMaisVendidos) {
    listaMaisVendidos.replaceChildren(criarPlaceholderLista('text-emerald-500', 'Carregando mais vendidos...'));
  }

  if (listaMaisCaros) {
    listaMaisCaros.replaceChildren(criarPlaceholderLista('text-indigo-500', 'Carregando itens de maior valor...'));
  }

  if (badgeContainer) {
    badgeContainer.replaceChildren(criarElemento('i', 'fa-solid fa-circle-notch fa-spin text-[9px]'));
  }

  if (listContainer) {
    listContainer.replaceChildren(criarPlaceholderLista('text-amber-500', 'Verificando estoque...'));
  }

  if (containerPercentuais) {
    containerPercentuais.replaceChildren(criarPlaceholderLista('text-emerald-500', 'Carregando categorias...', 'py-4'));
  }

  const elGiroGlobal = document.getElementById('giroGlobal');
  const elMediaPerm = document.getElementById('mediaPermanencia');
  const elTaxaRuptura = document.getElementById('taxaRuptura');
  const elSaudeScore = document.getElementById('saudeScore');
  const elClassificacao = document.getElementById('saudeClassificacao');
  const txtSaudavel = document.getElementById('txtEstoqueSaudavel');
  const txtBaixo = document.getElementById('txtAbaixoMinimo');

  if (elGiroGlobal) elGiroGlobal.replaceChildren(criarElemento('i', 'fa-solid fa-circle-notch fa-spin text-xs text-slate-400'));
  if (elMediaPerm) elMediaPerm.replaceChildren(criarElemento('i', 'fa-solid fa-circle-notch fa-spin text-xs text-slate-400'));
  if (elTaxaRuptura) elTaxaRuptura.replaceChildren(criarElemento('i', 'fa-solid fa-circle-notch fa-spin text-xs text-emerald-500'));
  if (elSaudeScore) elSaudeScore.replaceChildren(criarElemento('i', 'fa-solid fa-circle-notch fa-spin text-xs'));
  if (elClassificacao) elClassificacao.textContent = 'Calculando...';
  if (txtSaudavel) txtSaudavel.replaceChildren(criarElemento('i', 'fa-solid fa-circle-notch fa-spin text-xs text-slate-400'));
  if (txtBaixo) txtBaixo.replaceChildren(criarElemento('i', 'fa-solid fa-circle-notch fa-spin text-xs text-slate-400'));
}

function renderizarGraficoCategoria(dadosCategorias) {
  const canvas =
    document.getElementById('graficoCategorias') ||
    document.getElementById('graficoCategoria') ||
    document.getElementById('chartCategorias');

  if (!canvas || typeof Chart === 'undefined') return;

  const lista = Array.isArray(dadosCategorias?.percentuais)
    ? dadosCategorias.percentuais
    : Array.isArray(dadosCategorias)
      ? dadosCategorias
      : [];

  const labels = lista.length > 0 ? lista.map((c) => c.nome || 'Geral') : ['Sem dados'];
  const valores = lista.length > 0 ? lista.map((c) => Number(c.percentual ?? c.total ?? 0)) : [100];
  const cores = ['#0F392B', '#10B981', '#F59E0B', '#6366F1', '#EC4899', '#64748B'];

  if (graficoCategoriaInstance) {
    graficoCategoriaInstance.destroy();
    graficoCategoriaInstance = null;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  graficoCategoriaInstance = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels,
      datasets: [
        {
          data: valores,
          backgroundColor: lista.length > 0 ? cores.slice(0, labels.length) : ['#CBD5E1'],
          borderWidth: 0
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '70%',
      plugins: {
        legend: { display: false }
      }
    }
  });
}

// Função unificada para buscar e atualizar as estatísticas do painel via API
async function carregarDadosDashboard(mesSelecionado = '', periodoGrafico = '7', silencioso = false) {
  if (isRedirectingDashboard) return;

  if (!silencioso) {
    exibirEstadoCarregamentoDashboard();
  }

  const listContainer = document.getElementById('lowStockList');
  const badgeContainer = document.getElementById('lowStockBadge');
  const statBadge = document.getElementById('statEstoqueBaixo');
  const elVendasMes = document.getElementById('cardVendasMes');
  const elGastosMes = document.getElementById('cardGastosMes');
  const listaMaisCaros = document.getElementById('listaMaisCaros');
  const listaMaisVendidos = document.getElementById('listaMaisVendidos');

  const elTotalProdutos = document.getElementById('statTotalProdutos');
  const elValorEstoque = document.getElementById('statValorEstoque');
  const elSaidasMes = document.getElementById('statSaidasMes');

  const elGiroTopo = document.getElementById('resumoGiro');
  const elCoberturaTopo = document.getElementById('resumoCobertura');
  const elPedidosTopo = document.getElementById('resumoPedidos');
  const elGiroGlobal = document.getElementById('giroGlobal');
  const elMediaPerm = document.getElementById('mediaPermanencia');
  const elTaxaRuptura = document.getElementById('taxaRuptura');
  const elSaudeScore = document.getElementById('saudeScore');
  const barraSaude = document.getElementById('barraSaudeProgresso');
  const containerPercentuais = document.getElementById('listaCategoriasPercentual');

  const elClassificacao = document.getElementById('saudeClassificacao');
  const txtSaudavel = document.getElementById('txtEstoqueSaudavel');
  const txtBaixo = document.getElementById('txtAbaixoMinimo');
  const txtStatus = document.getElementById('txtStatusSistema');
  const dotStatus = document.getElementById('dotStatusSistema');

  try {
    let url = `/api/dashboard/estatisticas?periodo=${encodeURIComponent(periodoGrafico)}`;
    if (mesSelecionado) {
      url += `&mes=${encodeURIComponent(mesSelecionado)}`;
    }

    const response = await fetchSeguraDashboard(url);
    if (!response) return;

    if (!response.ok) {
      throw new Error('Falha ao carregar estatísticas do inventário');
    }

    const data = await response.json();

    if (elTotalProdutos) elTotalProdutos.textContent = data.totalProdutos || 0;
    if (elValorEstoque) {
      elValorEstoque.textContent = Number(data.valorTotalEstoque || 0).toLocaleString('pt-BR', {
        style: 'currency',
        currency: 'BRL'
      });
    }
    if (elSaidasMes) elSaidasMes.textContent = data.totalSaidasMes || 0;

    window.dadosMovimentacaoGlobal = data.movimentacao || {};

    if (typeof renderizarGraficoMovimentacao === 'function') {
      renderizarGraficoMovimentacao(window.dadosMovimentacaoGlobal, periodoGrafico);
    }

    if (typeof renderizarGraficoCategoria === 'function') {
      renderizarGraficoCategoria(data.categorias || null);
    }

    if (elVendasMes) {
      elVendasMes.textContent = Number(data.totalVendasMes || 0).toLocaleString('pt-BR', {
        style: 'currency',
        currency: 'BRL'
      });
    }

    if (elGastosMes) {
      elGastosMes.textContent = Number(data.totalGastosMes || 0).toLocaleString('pt-BR', {
        style: 'currency',
        currency: 'BRL'
      });
    }

    if (elGiroTopo) elGiroTopo.textContent = `${data.giroEstoque || '0'}x`;
    if (elCoberturaTopo) elCoberturaTopo.textContent = `${data.coberturaMedia || '0'} dias`;
    if (elPedidosTopo) elPedidosTopo.textContent = data.pedidosPendentes || '0';

    const subGiro = document.getElementById('subGiro');
    const subCobertura = document.getElementById('subCobertura');
    const subPedidos = document.getElementById('subPedidos');

    if (subGiro) {
      subGiro.textContent = Number(data.giroEstoque || 0) > 1 ? 'Ritmo saudável de saída' : 'Atenção ao giro';
    }
    if (subCobertura) {
      subCobertura.textContent = `Estoque para ~${data.coberturaMedia || 0} dias`;
    }
    if (subPedidos) {
      subPedidos.textContent =
        data.pedidosPendentes > 0 ? `${data.pedidosPendentes} aguardando aprovação` : 'Nenhum pedido pendente';
    }

    if (elGiroGlobal) elGiroGlobal.textContent = `${data.giroEstoque || '0'}x / ano`;
    if (elMediaPerm) elMediaPerm.textContent = `${data.coberturaMedia || '0'} dias`;
    if (elTaxaRuptura) elTaxaRuptura.textContent = `${data.taxaRuptura || '0'}%`;

    const score = Number(data.saudeEstoque || 0);

    if (elSaudeScore) {
      elSaudeScore.textContent = `${score}%`;
      elSaudeScore.className = `w-9 h-9 rounded-full font-bold text-xs flex items-center justify-center border transition-colors ${
        score >= 70
          ? 'bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
          : score >= 40
            ? 'bg-amber-50 dark:bg-amber-950 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
            : 'bg-rose-50 dark:bg-rose-950 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
      }`;
    }

    if (barraSaude) {
      barraSaude.style.width = `${score}%`;
      barraSaude.className = `h-full rounded-full transition-all duration-1000 ${
        score >= 70 ? 'bg-emerald-600 dark:bg-emerald-500' : score >= 40 ? 'bg-amber-500' : 'bg-rose-500'
      }`;
    }

    if (elClassificacao) {
      if (score >= 70) {
        elClassificacao.textContent = 'Muito bom';
        elClassificacao.className = 'text-emerald-700 dark:text-emerald-400 font-semibold';
      } else if (score >= 40) {
        elClassificacao.textContent = 'Regular (Atenção)';
        elClassificacao.className = 'text-amber-600 dark:text-amber-400 font-semibold';
      } else {
        elClassificacao.textContent = 'Crítico';
        elClassificacao.className = 'text-rose-600 dark:text-rose-400 font-semibold';
      }
    }

    const qtdSaudavel = data.itensSaudaveis ?? Math.max(0, (data.totalProdutos || 0) - (data.qtdEstoqueBaixo || 0));
    const qtdBaixo = data.qtdEstoqueBaixo || 0;

    if (txtSaudavel) {
      txtSaudavel.textContent = qtdSaudavel > 0 ? `${qtdSaudavel} item(ns) em conformidade` : 'Nenhum item ideal';
    }
    if (txtBaixo) {
      txtBaixo.textContent = qtdBaixo > 0 ? `${qtdBaixo} item(ns) em alerta` : '0 alertas (Tudo OK)';
      txtBaixo.className =
        qtdBaixo > 0
          ? 'font-bold text-amber-600 dark:text-amber-400'
          : 'font-bold text-emerald-600 dark:text-emerald-400';
    }
    if (txtStatus) {
      const horaAtual = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      txtStatus.textContent = `Ativo (${horaAtual})`;
      txtStatus.className = 'font-bold text-emerald-600 dark:text-emerald-400';
    }
    if (dotStatus) {
      dotStatus.className = 'w-2 h-2 rounded-full bg-emerald-500 animate-pulse';
    }

    if (containerPercentuais && data.categorias && data.categorias.percentuais) {
      if (data.categorias.percentuais.length === 0) {
        containerPercentuais.replaceChildren(
          criarElemento('div', 'py-4 text-xs text-slate-400 text-center', 'Sem categorias registradas.')
        );
      } else {
        const cores = ['bg-[#0F392B]', 'bg-emerald-500', 'bg-amber-500'];
        const fragCategorias = document.createDocumentFragment();

        data.categorias.percentuais.forEach((cat, idx) => {
          const linha = criarElemento(
            'div',
            'flex items-center justify-between border-b border-slate-100 dark:border-[#1C2C26] pb-1.5 mt-2'
          );
          const ladoEsquerdo = criarElemento('div', 'flex items-center space-x-2');
          const bolinha = criarElemento('span', `w-2.5 h-2.5 rounded-full ${cores[idx] || 'bg-slate-400'}`);
          const nomeCat = criarElemento(
            'span',
            'text-xs text-slate-600 dark:text-slate-300 font-medium',
            cat.nome || 'Geral'
          );
          const percentual = criarElemento(
            'span',
            'text-xs font-bold text-slate-800 dark:text-slate-100',
            `${cat.percentual}%`
          );

          ladoEsquerdo.append(bolinha, nomeCat);
          linha.append(ladoEsquerdo, percentual);
          fragCategorias.appendChild(linha);
        });

        containerPercentuais.replaceChildren(fragCategorias);
      }
    }

    const count = data.qtdEstoqueBaixo || 0;
    if (badgeContainer) badgeContainer.textContent = count;
    if (statBadge) statBadge.textContent = count;

    if (listContainer) {
      if (count === 0) {
        const boxOk = criarElemento('div', 'text-center py-4');
        const iconeOk = criarElemento('i', 'fa-solid fa-circle-check text-emerald-500 text-lg mb-1');
        const textoOk = criarElemento('p', 'text-xs text-slate-500', 'Todos os estoques estão normais!');
        boxOk.append(iconeOk, textoOk);
        listContainer.replaceChildren(boxOk);
      } else {
        const boxAlerta = criarElemento(
          'div',
          'bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/50 text-amber-800 dark:text-amber-300 p-3 rounded-xl text-center'
        );
        const iconeAlerta = criarElemento('i', 'fa-solid fa-triangle-exclamation text-amber-500 text-base mb-1');
        const tituloAlerta = criarElemento('p', 'text-xs font-bold', `${count} item(ns) precisam de reposição`);
        const subAlerta = criarElemento(
          'p',
          'text-[10px] text-amber-700/80 dark:text-amber-400/80 mt-0.5',
          'Consulte a aba de produtos.'
        );
        boxAlerta.append(iconeAlerta, tituloAlerta, subAlerta);
        listContainer.replaceChildren(boxAlerta);
      }
    }

    if (listaMaisCaros) {
      if (!data.maisCaros || data.maisCaros.length === 0) {
        listaMaisCaros.replaceChildren(
          criarElemento(
            'div',
            'p-3 bg-slate-50 dark:bg-[#14231E] rounded-xl text-xs text-slate-400 text-center',
            'Nenhum produto cadastrado.'
          )
        );
      } else {
        const fragCaros = document.createDocumentFragment();
        data.maisCaros.forEach((p) => {
          const item = criarElemento(
            'div',
            'flex items-center justify-between p-2.5 bg-slate-50 dark:bg-[#14231E] rounded-xl text-xs'
          );
          const nomeProd = criarElemento('span', 'font-semibold text-slate-700 dark:text-slate-200', p.nome || '');
          const valorFormatado = Number(p.preco_venda || p.preco || 0).toLocaleString('pt-BR', {
            minimumFractionDigits: 2
          });
          const precoProd = criarElemento(
            'span',
            'font-bold text-indigo-600 dark:text-indigo-400',
            `R$ ${valorFormatado}`
          );

          item.append(nomeProd, precoProd);
          fragCaros.appendChild(item);
        });
        listaMaisCaros.replaceChildren(fragCaros);
      }
    }

    if (listaMaisVendidos) {
      if (
        !data.maisVendidos ||
        data.maisVendidos.length === 0 ||
        data.maisVendidos.every((p) => p.totalVendido === 0)
      ) {
        listaMaisVendidos.replaceChildren(
          criarElemento(
            'div',
            'p-3 bg-slate-50 dark:bg-[#14231E] rounded-xl text-xs text-slate-400 text-center',
            'Sem registros de vendas neste período.'
          )
        );
      } else {
        const fragVendidos = document.createDocumentFragment();
        data.maisVendidos.forEach((p) => {
          const item = criarElemento(
            'div',
            'flex items-center justify-between p-2.5 bg-slate-50 dark:bg-[#14231E] rounded-xl text-xs'
          );
          const nomeProd = criarElemento('span', 'font-semibold text-slate-700 dark:text-slate-200', p.nome || '');
          const qtdVendida = criarElemento(
            'span',
            'font-bold text-emerald-600 dark:text-emerald-400',
            `${p.totalVendido} un. vendidas`
          );

          item.append(nomeProd, qtdVendida);
          fragVendidos.appendChild(item);
        });
        listaMaisVendidos.replaceChildren(fragVendidos);
      }
    }
  } catch (error) {
    console.error('Erro ao carregar estatísticas do dashboard:', error);
    if (listContainer) {
      listContainer.replaceChildren(
        criarElemento('p', 'text-xs text-slate-400 text-center py-4', 'Status de estoque em monitoramento.')
      );
    }
    if (txtStatus) {
      txtStatus.textContent = 'Offline';
      txtStatus.className = 'font-bold text-rose-600 dark:text-rose-400';
    }
    if (dotStatus) {
      dotStatus.className = 'w-2 h-2 rounded-full bg-rose-500';
    }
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
    const box = criarElemento('div', 'p-4 text-center');
    const titulo = criarElemento(
      'p',
      'text-xs font-semibold text-slate-500 dark:text-slate-400',
      'Alertas visuais desativados'
    );
    const sub = criarElemento(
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
    const res = await fetchSeguraDashboard('/api/produtos');
    if (!res) return;

    if (res.ok) {
      const produtos = await res.json();

      const criticos = produtos.filter((p) => {
        if (p.status === 'pendente' || p.status === 'rejeitado') return false;
        const estoque = Number(p.estoque ?? p.quantidade ?? 0);
        const min = Number(p.quantidade_minima ?? 12);
        return p.ativo !== false && estoque <= min;
      });

      if (criticos.length === 0) {
        lista.replaceChildren(
          criarElemento(
            'div',
            'p-4 text-center text-xs text-slate-400 font-medium',
            'Nenhum alerta pendente. Tudo em ordem!'
          )
        );
        document.getElementById('dotNotificacao')?.classList.add('hidden');
        return;
      }

      document.getElementById('dotNotificacao')?.classList.remove('hidden');
      const fragNotif = document.createDocumentFragment();

      criticos.forEach((p) => {
        const linha = criarElemento(
          'div',
          'p-3 hover:bg-slate-50 dark:hover:bg-[#15241F] transition-colors flex items-center justify-between border-b border-slate-100 dark:border-[#1C2C26] last:border-0'
        );
        const info = criarElemento('div');
        const nomeProd = criarElemento('p', 'font-semibold text-slate-800 dark:text-slate-200 text-xs', p.nome || '');
        const estoqueAtual = p.estoque ?? p.quantidade ?? 0;
        const detalhe = criarElemento(
          'p',
          'text-[10px] text-amber-600 dark:text-amber-400 font-medium',
          `Estoque crítico: apenas ${estoqueAtual} un.`
        );
        const badge = criarElemento(
          'span',
          'px-2 py-0.5 bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 rounded-md text-[10px] font-bold border border-amber-200/50',
          'Atenção'
        );

        info.append(nomeProd, detalhe);
        linha.append(info, badge);
        fragNotif.appendChild(linha);
      });

      lista.replaceChildren(fragNotif);
    }
  } catch (err) {
    lista.replaceChildren(
      criarElemento('div', 'p-4 text-center text-xs text-rose-500 font-medium', 'Erro ao carregar notificações.')
    );
  }
}

function renderizarGraficoMovimentacao(dadosOrigem, periodo = '7') {
  const chartCanvas = document.getElementById('movimentacaoChart');
  if (!chartCanvas || typeof Chart === 'undefined') return;

  const ctx = chartCanvas.getContext('2d');

  if (window.movimentacaoChartInstance) {
    window.movimentacaoChartInstance.destroy();
  }

  const dadosAtuais = (dadosOrigem && (dadosOrigem[periodo] || dadosOrigem[7])) || {
    labels: [],
    entradas: [],
    saidas: []
  };

  window.movimentacaoChartInstance = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: dadosAtuais.labels,
      datasets: [
        {
          label: 'Entradas',
          data: dadosAtuais.entradas,
          backgroundColor: '#236E50',
          borderRadius: 3,
          borderSkipped: false,
          maxBarThickness: 17
        },
        {
          label: 'Saídas',
          data: dadosAtuais.saidas,
          backgroundColor: '#C2E0D4',
          borderRadius: 3,
          borderSkipped: false,
          maxBarThickness: 17
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      categoryPercentage: periodo === '12' ? 0.6 : 0.35,
      barPercentage: 0.75,
      plugins: {
        legend: {
          position: 'top',
          align: 'end',
          labels: {
            usePointStyle: true,
            pointStyle: 'rect',
            boxWidth: 10,
            boxHeight: 10,
            font: { size: 11, family: 'Inter, sans-serif' },
            color: '#64748B'
          }
        }
      },
      scales: {
        y: {
          beginAtZero: true
        }
      }
    }
  });
}