/* =====================================================================
   PEDIDOGO V1 - app.js
   Lógica de integração com Supabase, navegação, PDV, Cozinha (Realtime),
   Configurações e gerador de cupom ESC/POS.
===================================================================== */

// ---------------------------------------------------------------------
// 0. CLIENTE SUPABASE
// ---------------------------------------------------------------------
const { createClient } = supabase;
const sb = createClient(
  window.PEDIDOGO_CONFIG.SUPABASE_URL,
  window.PEDIDOGO_CONFIG.SUPABASE_ANON_KEY
);

// ---------------------------------------------------------------------
// 1. ESTADO GLOBAL
// ---------------------------------------------------------------------
const state = {
  session: null,
  profile: null, // linha da tabela profiles do usuário logado
  produtos: [],
  adicionais: [],
  cardapioCategoriaAtiva: 'Todos',
  cardapioBusca: '',
  carrinhoPublicoTipoEntrega: 'ENTREGA',
  cozinhaFiltro: 'ativos',
  carrinhoPublico: [],
  pdv: {
    clienteId: null,
    clienteEncontrado: false,
    clienteTelefone: null,
    clienteCep: null,
    tipoEntrega: null, // 'ENTREGA' | 'RETIRADA'
    bairroAtual: null,
    taxaEntrega: 0,
    taxaJaExisteNoBanco: false,
    pagamento: null,
    carrinho: [] // { uid, produtoId, nome, tamanho, precoUnitario, quantidade, adicionais:[{id,nome,preco}], observacoes }
  },
  modal: {
    produtoAtual: null,
    quantidade: 1,
    tamanho: null, // 'Grande' | 'Junior' | null
    target: 'pdv' // 'pdv' | 'publico'
  },
  cozinhaChannel: null
};

const WHATSAPP_DESTINO = (window.PEDIDOGO_CONFIG && window.PEDIDOGO_CONFIG.WHATSAPP_DESTINO) || '';
const DEFAULT_PHONE_PREFIX = '16';

// Ordem de exibição das categorias reais do cardápio (demais categorias
// cadastradas depois aparecem ao final, em ordem alfabética).
const CATEGORY_ORDER = [
  'Lanches',
  'Lanches de Hambúrguer',
  'Lanches de Frango',
  'Lanches de Lombo',
  'Lanches de Contra Filé',
  'Bauru',
  'Hot Dog',
  'Porções',
  'Bebidas'
];

function ordenarPorCategoria(produtos) {
  return [...produtos].sort((a, b) => {
    const idxA = CATEGORY_ORDER.indexOf(a.categoria);
    const idxB = CATEGORY_ORDER.indexOf(b.categoria);
    const posA = idxA === -1 ? CATEGORY_ORDER.length : idxA;
    const posB = idxB === -1 ? CATEGORY_ORDER.length : idxB;
    if (posA !== posB) return posA - posB;
    if (a.categoria !== b.categoria) return a.categoria.localeCompare(b.categoria, 'pt-BR');
    return a.nome.localeCompare(b.nome, 'pt-BR');
  });
}

function getSizeLabels(produto) {
  if (produto && produto.categoria === 'Porções') {
    return { grande: 'Inteira', junior: 'Meia' };
  }
  return { grande: 'Grande', junior: 'Junior' };
}

function getSizeDisplayLabel(produto, tamanho) {
  if (!tamanho) return '';
  const labels = getSizeLabels(produto);
  return tamanho === 'Junior' ? labels.junior : labels.grande;
}

const STATUS_LABELS = {
  PENDENTE: 'Pendente',
  EM_PREPARACAO: 'Em Preparação',
  SAIU_PARA_ENTREGA: 'Saiu para Entrega',
  PRONTO_PARA_RETIRADA: 'Pronto para Retirada',
  CONCLUIDO: 'Concluído',
  CANCELADO: 'Cancelado'
};
const STATUS_ORDER = ['PENDENTE', 'EM_PREPARACAO', 'SAIU_PARA_ENTREGA', 'PRONTO_PARA_RETIRADA', 'CONCLUIDO', 'CANCELADO'];
const STATUS_BADGE_CLASSES = {
  PENDENTE: 'bg-yellow-100 text-yellow-700',
  EM_PREPARACAO: 'bg-blue-100 text-blue-700',
  SAIU_PARA_ENTREGA: 'bg-purple-100 text-purple-700',
  PRONTO_PARA_RETIRADA: 'bg-indigo-100 text-indigo-700',
  CONCLUIDO: 'bg-green-100 text-green-700',
  CANCELADO: 'bg-red-100 text-red-700'
};

// ---------------------------------------------------------------------
// 2. HELPERS GERAIS
// ---------------------------------------------------------------------
function formatCurrency(value) {
  return (Number(value) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatAddressForReceipt(endereco, numero) {
  const end = (endereco || '').trim();
  const num = (numero || '').trim();
  if (!end && !num) return '-';
  if (!end) return `Nº ${num}`;
  if (!num) return end;
  return `${end}, Nº ${num}`;
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function abrirImpressaoCupom(conteudo) {
  const w = window.open('', '_blank', 'width=480,height=760');
  if (!w) return;

  const safe = escapeHtml(conteudo);
  w.document.write(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Cupom PedidoGo</title>
    <style>
      body { margin: 0; padding: 12px; background: #fff; }
      pre {
        margin: 0;
        white-space: pre;
        font-family: "Courier New", "Lucida Console", monospace;
        font-size: 16px;
        line-height: 1.34;
        font-weight: 700;
      }
      @media print {
        body { padding: 0; }
      }
    </style>
  </head>
  <body><pre>${safe}</pre></body>
</html>`);
  w.document.close();
  w.focus();
  w.print();
}

function parseCurrencyInputToNumber(value) {
  const cleaned = (value || '').replace(/\s/g, '').replace('R$', '').replace(/\./g, '').replace(',', '.');
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function formatNumberToCurrencyInput(value) {
  return (Number(value) || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function onlyDigits(str) {
  return (str || '').replace(/\D/g, '');
}

function formatPhoneForDisplay(digits) {
  const d = onlyDigits(digits);
  if (d.length === 11) return d.replace(/(\d{2})(\d{5})(\d{4})/, '($1) $2-$3');
  if (d.length === 10) return d.replace(/(\d{2})(\d{4})(\d{4})/, '($1) $2-$3');
  return digits || '';
}

function formatPhoneInputAdaptive(value) {
  const d = onlyDigits(value).slice(0, 11);
  if (!d) return '';
  if (d.length <= 2) return `(${d}`;

  const ddd = d.slice(0, 2);
  const local = d.slice(2);
  if (!local) return `(${ddd}) `;

  // Alterna automaticamente entre formato de 8 e 9 digitos locais.
  const splitAt = local.length >= 9 ? 5 : 4;
  if (local.length <= splitAt) return `(${ddd}) ${local}`;
  return `(${ddd}) ${local.slice(0, splitAt)}-${local.slice(splitAt)}`;
}

function getCarrinhoTipoEntregaPublico() {
  return state.carrinhoPublicoTipoEntrega || 'ENTREGA';
}

function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function refreshIcons() {
  if (window.lucide) lucide.createIcons();
}

function debounce(fn, delay) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  const colors = {
    success: 'bg-green-600',
    error: 'bg-red-600',
    info: 'bg-gray-800'
  };
  const toast = document.createElement('div');
  toast.className = `toast-enter pointer-events-auto ${colors[type] || colors.info} text-white text-sm font-medium px-4 py-3 rounded-xl shadow-lg flex items-center gap-2`;
  const iconName = type === 'success' ? 'check-circle-2' : type === 'error' ? 'alert-circle' : 'info';
  toast.innerHTML = `<i data-lucide="${iconName}" class="w-4 h-4 shrink-0"></i><span>${message}</span>`;
  container.appendChild(toast);
  refreshIcons();
  setTimeout(() => {
    toast.style.transition = 'opacity .25s ease';
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 250);
  }, 3000);
}

function setButtonLoading(button, labelEl, isLoading, loadingText, defaultText) {
  button.disabled = isLoading;
  if (isLoading) {
    labelEl.innerHTML = `<span class="spinner"></span> ${loadingText}`;
  } else {
    labelEl.textContent = defaultText;
  }
}

// ---------------------------------------------------------------------
// 3. NAVEGAÇÃO (ABAS PRINCIPAIS / SUB-ABAS)
// ---------------------------------------------------------------------
function switchTab(tab) {
  document.querySelectorAll('.view').forEach((el) => el.classList.add('hidden-view'));
  document.getElementById(`view-${tab}`).classList.remove('hidden-view');

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    const active = btn.dataset.tab === tab;
    btn.classList.toggle('active-nav', active);
    btn.classList.toggle('text-gray-400', !active);
  });

  if (tab === 'cardapio') loadCardapio();
  if (tab === 'carrinho') renderCarrinhoPublico();
  if (tab === 'login') {
    // tela de login acessada via menu superior
  }
  if (tab === 'painel') renderPainelAccess();
}

function switchSubTab(subtab) {
  document.querySelectorAll('.subview').forEach((el) => el.classList.add('hidden-view'));
  document.getElementById(`subview-${subtab}`).classList.remove('hidden-view');

  document.querySelectorAll('.sub-tab-btn').forEach((btn) => {
    const active = btn.dataset.subtab === subtab;
    btn.classList.toggle('bg-brand-600', active);
    btn.classList.toggle('text-white', active);
    btn.classList.toggle('text-gray-600', !active);
  });

  if (subtab === 'pdv') loadProdutosCache().then(renderPdvProdutos);
  if (subtab === 'cozinha') loadPedidosAtivos();
  if (subtab === 'config') switchConfigTab('produtos');
}

function switchConfigTab(configtab) {
  document.querySelectorAll('.config-subview').forEach((el) => el.classList.add('hidden-view'));
  document.getElementById(`config-${configtab}`).classList.remove('hidden-view');

  document.querySelectorAll('.config-tab-btn').forEach((btn) => {
    const active = btn.dataset.configtab === configtab;
    btn.classList.toggle('bg-brand-600', active);
    btn.classList.toggle('text-white', active);
    btn.classList.toggle('text-gray-600', !active);
  });

  if (configtab === 'produtos') loadConfigProdutos();
  if (configtab === 'adicionais') loadConfigAdicionais();
  if (configtab === 'taxas') loadConfigTaxas();
  if (configtab === 'usuarios') loadConfigUsuarios();
}

function switchAuthTab(tab) {
  const isLogin = tab === 'login';
  const loginForm = document.getElementById('form-login');
  const signupForm = document.getElementById('form-signup');
  loginForm.classList.toggle('hidden', !isLogin);
  signupForm.classList.toggle('hidden', isLogin);

  document.getElementById('auth-tab-login').classList.toggle('bg-brand-600', isLogin);
  document.getElementById('auth-tab-login').classList.toggle('text-white', isLogin);
  document.getElementById('auth-tab-login').classList.toggle('text-gray-600', !isLogin);

  document.getElementById('auth-tab-signup').classList.toggle('bg-brand-600', !isLogin);
  document.getElementById('auth-tab-signup').classList.toggle('text-white', !isLogin);
  document.getElementById('auth-tab-signup').classList.toggle('text-gray-600', isLogin);
}

function renderPainelAccess() {
  const isStaff = state.profile && ['admin', 'atendente', 'funcionario'].includes(state.profile.role);
  document.getElementById('painel-locked').classList.toggle('hidden', !!isStaff);
  document.getElementById('painel-content').classList.toggle('hidden', !isStaff);
  if (isStaff) switchSubTab('pdv');
}

// ---------------------------------------------------------------------
// 4. AUTENTICAÇÃO
// ---------------------------------------------------------------------
async function refreshProfile() {
  const { data: sessionData } = await sb.auth.getSession();
  state.session = sessionData.session;

  if (!state.session) {
    state.profile = null;
    return;
  }

  const { data, error } = await sb
    .from('profiles')
    .select('*')
    .eq('id', state.session.user.id)
    .maybeSingle();

  if (error) {
    console.error('Erro ao carregar perfil:', error.message);
    state.profile = null;
    return;
  }
  state.profile = data;
}

function updateAuthUI() {
  const loggedIn = !!state.session;
  const isStaff = state.profile && ['admin', 'atendente', 'funcionario'].includes(state.profile.role);
  const isAdmin = state.profile && state.profile.role === 'admin';

  const authTitle = document.getElementById('auth-title');
  const authSubtitle = document.getElementById('auth-subtitle');
  if (authTitle) authTitle.textContent = loggedIn ? 'Minha Conta' : 'Acesso';
  if (authSubtitle) authSubtitle.textContent = loggedIn ? 'Gerencie seus dados de perfil' : 'Entre ou crie sua conta';

  document.getElementById('form-login').classList.toggle('hidden', loggedIn);
  document.getElementById('form-signup').classList.add('hidden');
  document.getElementById('auth-tab-login').parentElement.classList.toggle('hidden', loggedIn);
  document.getElementById('btn-logout').classList.toggle('hidden', !loggedIn);
  document.getElementById('account-panel').classList.toggle('hidden', !loggedIn);
  document.getElementById('header-account-label').textContent = loggedIn ? 'Conta' : 'Entrar';
  document.getElementById('menu-go-login').classList.remove('hidden');
  document.getElementById('menu-go-login-label').textContent = loggedIn ? 'Minha Conta' : 'Entrar';
  document.getElementById('menu-go-painel').classList.toggle('hidden', !(loggedIn && isStaff));
  document.getElementById('menu-logout').classList.toggle('hidden', !loggedIn);

  const headerInfo = document.getElementById('header-user-info');
  if (loggedIn && state.profile) {
    headerInfo.classList.remove('hidden');
    let nomeCabecalho = state.profile.nome || '';
    if (nomeCabecalho && state.session?.user?.email && nomeCabecalho.toLowerCase() === state.session.user.email.toLowerCase()) {
      nomeCabecalho = state.session.user.email.split('@')[0];
    }
    document.getElementById('header-user-name').textContent = nomeCabecalho || state.session.user.email.split('@')[0];
    document.getElementById('header-user-role').textContent = state.profile.role;
    preencherFormularioConta();
  } else {
    headerInfo.classList.add('hidden');
  }

  const currentView = document.getElementById('view-painel');
  if (!currentView.classList.contains('hidden-view')) renderPainelAccess();

  if (!isStaff) {
    // garante que ninguém fique "preso" em uma sub-aba de staff sem permissão
  }

  const navCarrinho = document.getElementById('nav-carrinho-btn');
  const hidePublicCartNav = loggedIn && isStaff;
  navCarrinho.classList.toggle('hidden', hidePublicCartNav);
  if (hidePublicCartNav && !document.getElementById('view-cardapio').classList.contains('hidden-view') === false) {
    switchTab('cardapio');
  }

  const configTabUsuarios = document.getElementById('config-tab-usuarios');
  if (configTabUsuarios) configTabUsuarios.classList.toggle('hidden', !isAdmin);
}

async function handleLogin(e) {
  e.preventDefault();
  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-password').value;
  const btn = document.getElementById('btn-login-submit');
  const label = document.getElementById('btn-login-label');
  const errorEl = document.getElementById('login-error');
  errorEl.classList.add('hidden');

  setButtonLoading(btn, label, true, 'Entrando...', 'Entrar');
  const { error } = await sb.auth.signInWithPassword({ email, password });
  setButtonLoading(btn, label, false, 'Entrando...', 'Entrar');

  if (error) {
    errorEl.textContent = 'E-mail ou senha inválidos. Tente novamente.';
    errorEl.classList.remove('hidden');
    showToast('Falha ao entrar. Verifique suas credenciais.', 'error');
    return;
  }

  await refreshProfile();
  updateAuthUI();
  showToast('Login realizado com sucesso!', 'success');
  document.getElementById('form-login').reset();
  switchTab('painel');
  document.getElementById('header-dropdown').classList.add('hidden');
}

async function handleSignup(e) {
  e.preventDefault();
  const nome = document.getElementById('signup-nome').value.trim();
  const telefone = onlyDigits(document.getElementById('signup-telefone').value);
  const email = document.getElementById('signup-email').value.trim();
  const senha = document.getElementById('signup-password').value;
  const senhaConfirm = document.getElementById('signup-password-confirm').value;
  const btn = document.getElementById('btn-signup-submit');
  const label = document.getElementById('btn-signup-label');
  const errorEl = document.getElementById('signup-error');
  errorEl.classList.add('hidden');

  if (!nome) {
    errorEl.textContent = 'Informe seu nome.';
    errorEl.classList.remove('hidden');
    return;
  }
  if (senha.length < 6) {
    errorEl.textContent = 'A senha deve ter no mínimo 6 caracteres.';
    errorEl.classList.remove('hidden');
    return;
  }
  if (senha !== senhaConfirm) {
    errorEl.textContent = 'As senhas não conferem.';
    errorEl.classList.remove('hidden');
    return;
  }

  setButtonLoading(btn, label, true, 'Criando conta...', 'Criar Conta');
  const { data, error } = await sb.auth.signUp({
    email,
    password: senha,
    options: {
      data: {
        nome
      }
    }
  });
  setButtonLoading(btn, label, false, 'Criando conta...', 'Criar Conta');

  if (error) {
    errorEl.textContent = error.message || 'Não foi possível criar a conta.';
    errorEl.classList.remove('hidden');
    return;
  }

  if (telefone && data?.session?.user?.id) {
    await sb
      .from('profiles')
      .update({ telefone })
      .eq('id', data.session.user.id);
  }

  if (data?.session) {
    await refreshProfile();
    updateAuthUI();
    showToast('Conta criada e login realizado!', 'success');
    document.getElementById('form-signup').reset();
    switchTab('cardapio');
  } else {
    showToast('Conta criada. Verifique seu e-mail para confirmar o cadastro.', 'success');
    document.getElementById('form-signup').reset();
    switchAuthTab('login');
  }
}

async function handleLogout() {
  await sb.auth.signOut();
  state.profile = null;
  state.session = null;
  updateAuthUI();
  showToast('Sessão encerrada.', 'info');
  switchTab('cardapio');
}

function preencherFormularioConta() {
  if (!state.profile) return;
  let nomeExibido = state.profile.nome || '';
  if (nomeExibido && state.session?.user?.email && nomeExibido.toLowerCase() === state.session.user.email.toLowerCase()) {
    nomeExibido = '';
  }
  document.getElementById('account-nome').value = nomeExibido;
  document.getElementById('account-telefone').value = formatPhoneInputAdaptive(state.profile.telefone || '');
  document.getElementById('account-cep').value = state.profile.cep || '';
  document.getElementById('account-numero').value = state.profile.numero_endereco || '';
  document.getElementById('account-endereco').value = state.profile.endereco_padrao || '';
  document.getElementById('account-complemento').value = state.profile.complemento_endereco || '';
  document.getElementById('account-referencia').value = state.profile.referencia || '';
  document.getElementById('account-bairro').value = state.profile.bairro || '';
}

async function handleSalvarMinhaConta(e) {
  e.preventDefault();
  if (!state.session || !state.profile) return;

  const btn = document.getElementById('btn-account-save');
  const label = document.getElementById('btn-account-save-label');
  const telefone = onlyDigits(document.getElementById('account-telefone').value) || null;

  const payload = {
    nome: document.getElementById('account-nome').value.trim() || state.profile.nome,
    telefone,
    cep: onlyDigits(document.getElementById('account-cep').value) || null,
    numero_endereco: document.getElementById('account-numero').value.trim() || null,
    endereco_padrao: document.getElementById('account-endereco').value.trim() || null,
    complemento_endereco: document.getElementById('account-complemento').value.trim() || null,
    referencia: document.getElementById('account-referencia').value.trim() || null,
    bairro: document.getElementById('account-bairro').value.trim() || null
  };

  setButtonLoading(btn, label, true, 'Salvando...', 'Salvar meus dados');

  // Verifica se o telefone já está cadastrado em outro perfil
  if (telefone && telefone !== onlyDigits(state.profile.telefone)) {
    const { data: existente, error: errBusca } = await sb
      .from('profiles')
      .select('id, is_registrado')
      .eq('telefone', telefone)
      .neq('id', state.session.user.id)
      .maybeSingle();

    if (!errBusca && existente) {
      if (existente.is_registrado) {
        showToast('Este telefone já está cadastrado em outra conta.', 'error');
        setButtonLoading(btn, label, false, 'Salvando...', 'Salvar meus dados');
        return;
      } else {
        // Se for perfil avulso (is_registrado = false), reivindica o perfil e seus pedidos
        const { error: errClaim } = await sb.rpc('reivindicar_telefone_avulso', { p_telefone: telefone });
        if (errClaim) {
          showToast(`Erro ao migrar dados do telefone: ${errClaim.message}`, 'error');
          setButtonLoading(btn, label, false, 'Salvando...', 'Salvar meus dados');
          return;
        }
      }
    }
  }

  const { error } = await sb.from('profiles').update(payload).eq('id', state.session.user.id);
  setButtonLoading(btn, label, false, 'Salvando...', 'Salvar meus dados');

  if (error) {
    showToast(`Erro ao salvar seus dados: ${error.message}`, 'error');
    return;
  }

  await refreshProfile();
  updateAuthUI();
  showToast('Seus dados foram atualizados.', 'success');
}

// ---------------------------------------------------------------------
// 5. CARDÁPIO (PÚBLICO)
// ---------------------------------------------------------------------
async function loadProdutosCache() {
  const { data, error } = await sb
    .from('produtos')
    .select('*')
    .order('categoria', { ascending: true })
    .order('nome', { ascending: true });

  if (error) {
    console.error(error.message);
    return [];
  }
  state.produtos = ordenarPorCategoria(data || []);

  const { data: adicionaisData, error: adicionaisError } = await sb
    .from('adicionais')
    .select('*')
    .eq('ativo', true)
    .order('nome', { ascending: true });
  if (!adicionaisError) state.adicionais = adicionaisData || [];

  return state.produtos;
}

async function loadCardapio() {
  const container = document.getElementById('cardapio-lista');
  container.innerHTML = `<div class="text-center text-gray-400 text-sm py-10"><span class="spinner spinner-dark"></span> Carregando cardápio...</div>`;

  await loadProdutosCache();
  const ativos = state.produtos.filter((p) => p.ativo);

  const searchInput = document.getElementById('cardapio-search');
  if (searchInput) searchInput.value = state.cardapioBusca;

  renderCardapioCategorias(ativos);
  renderCardapioLista(ativos);
}

function renderCardapioCategorias(produtos) {
  const categorias = ['Todos', ...new Set(produtos.map((p) => p.categoria))];
  const container = document.getElementById('cardapio-categorias');
  container.innerHTML = categorias
    .map((cat) => {
      const active = state.cardapioCategoriaAtiva === cat;
      return `<button data-cat="${cat}" class="cat-chip btn-tap whitespace-nowrap px-3 py-1.5 rounded-full text-xs font-semibold border ${active ? 'bg-brand-600 text-white border-brand-600' : 'bg-white text-gray-600 border-gray-300'}">${cat}</button>`;
    })
    .join('');

  container.querySelectorAll('.cat-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.cardapioCategoriaAtiva = btn.dataset.cat;
      renderCardapioCategorias(produtos);
      renderCardapioLista(produtos);
    });
  });
}

function renderCardapioLista(produtos) {
  const container = document.getElementById('cardapio-lista');
  const termo = (state.cardapioBusca || '').trim().toLowerCase();
  const filtrados =
    state.cardapioCategoriaAtiva === 'Todos'
      ? produtos
      : produtos.filter((p) => p.categoria === state.cardapioCategoriaAtiva);

  const filtradosBusca = termo
    ? filtrados.filter((p) => {
        const nome = (p.nome || '').toLowerCase();
        const categoria = (p.categoria || '').toLowerCase();
        const ingredientes = (p.ingredientes || '').toLowerCase();
        return nome.includes(termo) || categoria.includes(termo) || ingredientes.includes(termo);
      })
    : filtrados;

  if (!filtradosBusca.length) {
    const msg = termo ? 'Nenhum item encontrado para esta busca.' : 'Nenhum produto disponível no momento.';
    container.innerHTML = `<p class="text-center text-gray-400 text-sm py-10">${msg}</p>`;
    return;
  }

  container.innerHTML = filtradosBusca
    .map(
      (p) => `
    <button data-cardapio-produto-id="${p.id}" class="btn-tap w-full text-left bg-white rounded-xl border border-gray-200 p-3">
      <div class="flex items-start justify-between gap-2">
        <div class="flex-1">
          <p class="font-semibold text-sm">${p.nome}</p>
          <p class="text-xs text-gray-400">${p.categoria}</p>
          ${p.ingredientes ? `<p class="text-xs text-gray-500 mt-1">${p.ingredientes}</p>` : ''}
        </div>
        <div class="text-right shrink-0">
          ${
            p.preco_junior != null
              ? `<p class="text-xs text-gray-400">${getSizeLabels(p).grande}</p><p class="font-bold text-brand-600 text-sm">${formatCurrency(p.preco_grande)}</p><p class="text-xs text-gray-400 mt-1">${getSizeLabels(p).junior}</p><p class="font-bold text-brand-600 text-sm">${formatCurrency(p.preco_junior)}</p>`
              : `<p class="font-bold text-brand-600 text-sm">${formatCurrency(p.preco_grande)}</p>`
          }
        </div>
      </div>
    </button>`
    )
    .join('');

  container.querySelectorAll('[data-cardapio-produto-id]').forEach((btn) => {
    btn.addEventListener('click', () => openModalAdicionais(Number(btn.dataset.cardapioProdutoId), 'publico'));
  });
}

// ---------------------------------------------------------------------
// 6. MÓDULO PDV
// ---------------------------------------------------------------------
function renderPdvProdutos() {
  const ativos = state.produtos.filter((p) => p.ativo);
  const categorias = ['Todos', ...new Set(ativos.map((p) => p.categoria))];

  const catContainer = document.getElementById('pdv-categorias');
  catContainer.innerHTML = categorias
    .map(
      (cat) =>
        `<button data-cat="${cat}" class="pdv-cat-chip btn-tap whitespace-nowrap px-3 py-1.5 rounded-full text-xs font-semibold border bg-white text-gray-600 border-gray-300">${cat}</button>`
    )
    .join('');

  const listContainer = document.getElementById('pdv-produtos-lista');

  function renderFiltered(cat) {
    const filtrados = cat === 'Todos' ? ativos : ativos.filter((p) => p.categoria === cat);
    listContainer.innerHTML = filtrados
      .map((p) => {
        const labels = getSizeLabels(p);
        const precoTxt =
          p.preco_junior != null
            ? `${labels.grande} ${formatCurrency(p.preco_grande)} · ${labels.junior} ${formatCurrency(p.preco_junior)}`
            : formatCurrency(p.preco_grande);
        return `
      <button data-produto-id="${p.id}" class="pdv-produto-item btn-tap w-full flex items-center justify-between bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 text-left">
        <span class="text-sm font-medium">${p.nome}</span>
        <span class="text-xs font-bold text-brand-600">${precoTxt}</span>
      </button>`;
      })
      .join('');

    listContainer.querySelectorAll('.pdv-produto-item').forEach((btn) => {
      btn.addEventListener('click', () => openModalAdicionais(Number(btn.dataset.produtoId), 'pdv'));
    });
  }

  renderFiltered('Todos');
  catContainer.querySelectorAll('.pdv-cat-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      catContainer.querySelectorAll('.pdv-cat-chip').forEach((b) => {
        b.classList.remove('bg-brand-600', 'text-white', 'border-brand-600');
        b.classList.add('bg-white', 'text-gray-600', 'border-gray-300');
      });
      btn.classList.remove('bg-white', 'text-gray-600', 'border-gray-300');
      btn.classList.add('bg-brand-600', 'text-white', 'border-brand-600');
      renderFiltered(btn.dataset.cat);
    });
  });
}

// ---- Busca de cliente por telefone ----
const buscarClientePorTelefone = debounce(async (telefoneDigits) => {
  const statusEl = document.getElementById('pdv-cliente-status');
  const spinner = document.getElementById('pdv-telefone-spinner');

  if (telefoneDigits.length < 8) {
    statusEl.textContent = 'Digite o telefone para buscar o cliente';
    statusEl.className = 'text-xs mt-1 text-gray-400';
    return;
  }

  spinner.classList.remove('hidden');
  const { data, error } = await sb.from('profiles').select('*').eq('telefone', telefoneDigits).maybeSingle();
  spinner.classList.add('hidden');

  if (error) {
    console.error(error.message);
    return;
  }

  if (data) {
    state.pdv.clienteId = data.id;
    state.pdv.clienteEncontrado = true;
    state.pdv.clienteTelefone = data.telefone || null;
    state.pdv.clienteCep = data.cep || null;
    document.getElementById('pdv-nome').value = data.nome || '';
    document.getElementById('pdv-endereco').value = data.endereco_padrao || '';
    document.getElementById('pdv-numero').value = data.numero_endereco || '';
    document.getElementById('pdv-complemento').value = data.complemento_endereco || '';
    document.getElementById('pdv-referencia').value = data.referencia || '';
    document.getElementById('pdv-cep').value = data.cep || '';
    document.getElementById('pdv-bairro').value = data.bairro || '';
    statusEl.textContent = `Cliente encontrado: ${data.nome}`;
    statusEl.className = 'text-xs mt-1 text-green-600 font-semibold';
    if (data.bairro) await verificarTaxaBairro(data.bairro);
  } else {
    state.pdv.clienteId = null;
    state.pdv.clienteEncontrado = false;
    state.pdv.clienteTelefone = null;
    state.pdv.clienteCep = null;
    statusEl.textContent = 'Cliente novo. Preencha nome e endereço.';
    statusEl.className = 'text-xs mt-1 text-blue-600 font-semibold';
  }
}, 450);

const buscarSugestoesTelefone = debounce(async (telefoneDigits) => {
  const datalist = document.getElementById('pdv-telefone-sugestoes');
  const dropdown = document.getElementById('pdv-telefone-dropdown');

  if (telefoneDigits.length < 3) {
    datalist.innerHTML = '';
    dropdown.classList.add('hidden');
    dropdown.innerHTML = '';
    return;
  }

  const { data, error } = await sb
    .from('profiles')
    .select('telefone,nome')
    .not('telefone', 'is', null)
    .ilike('telefone', `${telefoneDigits}%`)
    .order('telefone', { ascending: true })
    .limit(8);

  if (error) {
    console.error('Erro ao buscar sugestões de telefone:', error.message);
    datalist.innerHTML = '';
    dropdown.classList.add('hidden');
    dropdown.innerHTML = '';
    return;
  }

  datalist.innerHTML = (data || [])
    .map((p) => {
      const value = onlyDigits(p.telefone);
      const label = `${formatPhoneForDisplay(p.telefone)}${p.nome ? ` - ${p.nome}` : ''}`;
      return `<option value="${value}" label="${label}"></option>`;
    })
    .join('');

  if (!data || !data.length) {
    dropdown.classList.add('hidden');
    dropdown.innerHTML = '';
    return;
  }

  dropdown.innerHTML = data
    .map((p) => {
      const raw = onlyDigits(p.telefone);
      const label = `${formatPhoneForDisplay(p.telefone)}${p.nome ? ` - ${p.nome}` : ''}`;
      return `<button type="button" class="autocomplete-item w-full text-left" data-sugestao-telefone="${raw}">${label}</button>`;
    })
    .join('');
  dropdown.classList.remove('hidden');

  dropdown.querySelectorAll('[data-sugestao-telefone]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const valor = btn.dataset.sugestaoTelefone;
      const input = document.getElementById('pdv-telefone');
      input.value = formatPhoneInputAdaptive(valor);
      dropdown.classList.add('hidden');
      dropdown.innerHTML = '';
      buscarClientePorTelefone(valor);
    });
  });
}, 250);

// ---- Busca de CEP (ViaCEP) + verificação de taxa por bairro ----
async function buscarCep() {
  const cepInput = document.getElementById('pdv-cep');
  const cep = onlyDigits(cepInput.value);
  const btn = document.getElementById('btn-buscar-cep');
  const spinner = document.getElementById('cep-spinner');

  if (cep.length !== 8) {
    showToast('Digite um CEP válido com 8 dígitos.', 'error');
    return;
  }

  btn.disabled = true;
  spinner.classList.remove('hidden');

  try {
    const response = await fetch(`https://viacep.com.br/ws/${cep}/json/`);
    const data = await response.json();

    if (data.erro) {
      showToast('CEP não encontrado.', 'error');
      return;
    }

    document.getElementById('pdv-bairro').value = data.bairro || '';
    document.getElementById('pdv-endereco').value = data.logradouro || document.getElementById('pdv-endereco').value;

    if (data.bairro) await verificarTaxaBairro(data.bairro);
    showToast('Endereço preenchido a partir do CEP.', 'success');
  } catch (err) {
    console.error(err);
    showToast('Falha ao consultar o CEP. Verifique sua conexão.', 'error');
  } finally {
    btn.disabled = false;
    spinner.classList.add('hidden');
  }
}

async function consultarCepViaCep(cep) {
  const cepDigits = onlyDigits(cep);
  if (cepDigits.length !== 8) return null;

  const response = await fetch(`https://viacep.com.br/ws/${cepDigits}/json/`);
  const data = await response.json();
  if (data.erro) return null;
  return data;
}

const preencherEnderecoPublicoPorCep = debounce(async (cepDigits) => {
  if (cepDigits.length !== 8) return;

  const cepInput = document.getElementById('carrinho-cliente-cep');
  if (!cepInput) return;
  if (cepInput.dataset.lastResolvedCep === cepDigits) return;

  try {
    const data = await consultarCepViaCep(cepDigits);
    if (!data) return;

    const enderecoInput = document.getElementById('carrinho-cliente-endereco');
    const bairroInput = document.getElementById('carrinho-cliente-bairro');

    if (enderecoInput && !enderecoInput.value.trim() && data.logradouro) {
      enderecoInput.value = data.logradouro;
    }
    if (bairroInput && !bairroInput.value.trim() && data.bairro) {
      bairroInput.value = data.bairro;
    }

    cepInput.dataset.lastResolvedCep = cepDigits;
  } catch (err) {
    console.error('Falha ao consultar CEP no carrinho público:', err);
  }
}, 300);

async function verificarTaxaBairro(bairro) {
  state.pdv.bairroAtual = bairro;
  const infoEl = document.getElementById('pdv-taxa-info');
  const manualWrap = document.getElementById('pdv-taxa-manual-wrap');
  const manualInput = document.getElementById('pdv-taxa-manual');

  const { data, error } = await sb.from('taxas_entrega').select('*').eq('bairro', bairro).maybeSingle();

  if (error) {
    console.error(error.message);
    return;
  }

  if (data) {
    state.pdv.taxaEntrega = Number(data.valor_taxa);
    state.pdv.taxaJaExisteNoBanco = true;
    infoEl.textContent = `Taxa cadastrada para ${bairro}: ${formatCurrency(data.valor_taxa)}`;
    infoEl.classList.remove('hidden');
    manualWrap.classList.add('hidden');
    manualInput.value = '';
  } else {
    state.pdv.taxaEntrega = 0;
    state.pdv.taxaJaExisteNoBanco = false;
    infoEl.classList.add('hidden');
    manualWrap.classList.remove('hidden');
  }
  atualizarTotaisPdv();
}

// ---- Tipo de entrega / pagamento ----
function selecionarTipoEntrega(tipo) {
  state.pdv.tipoEntrega = tipo;
  document.querySelectorAll('.tipo-entrega-btn').forEach((btn) => {
    const active = btn.dataset.tipoEntrega === tipo;
    btn.classList.toggle('bg-brand-600', active);
    btn.classList.toggle('text-white', active);
    btn.classList.toggle('border-brand-600', active);
    btn.classList.toggle('border-gray-300', !active);
  });
  document.getElementById('pdv-endereco-bloco').classList.toggle('hidden', tipo === 'RETIRADA');
  atualizarTotaisPdv();
}

function selecionarPagamento(forma) {
  state.pdv.pagamento = forma;
  document.querySelectorAll('.pagamento-btn').forEach((btn) => {
    const active = btn.dataset.pagamento === forma;
    btn.classList.toggle('bg-brand-600', active);
    btn.classList.toggle('text-white', active);
    btn.classList.toggle('border-brand-600', active);
    btn.classList.toggle('border-gray-300', !active);
  });
}

// ---- Modal de adicionais / observações ----
function openModalAdicionais(produtoId, target = 'pdv') {
  const produto = state.produtos.find((p) => p.id === produtoId);
  if (!produto) return;

  const temTamanho = produto.preco_junior != null;
  const aceitaAdicionais = produto.categoria !== 'Bebidas';
  const labels = getSizeLabels(produto);

  state.modal.produtoAtual = produto;
  state.modal.quantidade = 1;
  state.modal.tamanho = temTamanho ? 'Grande' : null;
  state.modal.target = target;

  document.getElementById('modal-adicionais-titulo').textContent = produto.nome;
  document.getElementById('modal-ingredientes').textContent = produto.ingredientes || '';
  document.getElementById('modal-observacoes').value = '';
  document.getElementById('modal-qtd-valor').textContent = '1';

  const tamanhoWrap = document.getElementById('modal-tamanho-wrap');
  tamanhoWrap.classList.toggle('hidden', !temTamanho);
  document.querySelectorAll('.modal-tamanho-btn').forEach((btn) => {
    btn.textContent = btn.dataset.tamanho === 'Junior' ? labels.junior : labels.grande;
  });
  document.querySelectorAll('.modal-tamanho-btn').forEach((btn) => {
    const active = temTamanho && btn.dataset.tamanho === state.modal.tamanho;
    btn.classList.toggle('bg-brand-600', active);
    btn.classList.toggle('text-white', active);
    btn.classList.toggle('border-brand-600', active);
    btn.classList.toggle('border-gray-300', !active);
  });

  const listaEl = document.getElementById('modal-adicionais-lista');
  const adicionaisSection = document.getElementById('modal-adicionais-section');
  const adicionaisDetails = document.getElementById('modal-adicionais-details');
  adicionaisSection.classList.toggle('hidden', !aceitaAdicionais);
  adicionaisDetails.open = false;

  if (!aceitaAdicionais) {
    listaEl.innerHTML = '';
  } else if (!state.adicionais.length) {
    listaEl.innerHTML = `<p class="text-xs text-gray-400">Nenhum adicional cadastrado.</p>`;
  } else {
    listaEl.innerHTML = state.adicionais
      .map(
        (a) => `
      <label class="flex items-center justify-between bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 text-sm">
        <span class="flex items-center gap-2">
          <input type="checkbox" data-adicional-id="${a.id}" class="modal-adicional-checkbox w-4 h-4 accent-orange-600" />
          ${a.nome}
        </span>
        <span class="text-xs font-semibold text-gray-500">+ ${formatCurrency(a.preco)}</span>
      </label>`
      )
      .join('');
  }

  document.getElementById('modal-adicionais').classList.remove('hidden');
  refreshIcons();
}

function closeModals() {
  document.getElementById('modal-adicionais').classList.add('hidden');
  document.getElementById('modal-cupom').classList.add('hidden');
}

function confirmarAdicaoItem() {
  const produto = state.modal.produtoAtual;
  if (!produto) return;

  const checkboxes = document.querySelectorAll('.modal-adicional-checkbox:checked');
  const adicionaisSelecionados = Array.from(checkboxes).map((cb) => {
    const adicionalId = Number(cb.dataset.adicionalId);
    const adicional = state.adicionais.find((a) => a.id === adicionalId);
    return { id: adicional.id, nome: adicional.nome, preco: Number(adicional.preco) };
  });

  const observacoes = document.getElementById('modal-observacoes').value.trim();
  const tamanho = state.modal.tamanho;
  const precoUnitario = tamanho === 'Junior' ? Number(produto.preco_junior) : Number(produto.preco_grande);

  const novoItem = {
    uid: uid(),
    produtoId: produto.id,
    categoria: produto.categoria,
    nome: produto.nome,
    tamanho,
    tamanhoLabel: getSizeDisplayLabel(produto, tamanho),
    precoUnitario,
    quantidade: state.modal.quantidade,
    adicionais: adicionaisSelecionados,
    observacoes
  };

  if (state.modal.target === 'publico') {
    state.carrinhoPublico.push(novoItem);
    persistCarrinhoPublico();
    renderCarrinhoPublico();
  } else {
    state.pdv.carrinho.push(novoItem);
    renderCarrinho();
  }

  closeModals();
  showToast(`${produto.nome} adicionado ao carrinho.`, 'success');
}

function renderCarrinho() {
  const container = document.getElementById('pdv-carrinho-lista');
  if (!state.pdv.carrinho.length) {
    container.innerHTML = `<p class="text-xs text-gray-400">Nenhum item adicionado ainda.</p>`;
    atualizarTotaisPdv();
    return;
  }

  container.innerHTML = state.pdv.carrinho
    .map((item) => {
      const adicionaisTotal = item.adicionais.reduce((sum, a) => sum + a.preco, 0);
      const totalItem = (item.precoUnitario + adicionaisTotal) * item.quantidade;
      const adicionaisTxt = item.adicionais.length
        ? `<p class="text-xs text-gray-400">+ ${item.adicionais.map((a) => a.nome).join(', ')}</p>`
        : '';
      const obsTxt = item.observacoes ? `<p class="text-xs text-orange-600 italic">Obs: ${item.observacoes}</p>` : '';

      return `
      <div class="flex items-start justify-between bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
        <div>
          <p class="text-sm font-semibold">${item.quantidade}x ${item.nome}${item.tamanhoLabel ? ` (${item.tamanhoLabel})` : ''}</p>
          ${adicionaisTxt}
          ${obsTxt}
        </div>
        <div class="flex items-center gap-2">
          <span class="text-sm font-bold">${formatCurrency(totalItem)}</span>
          <button data-remove-item="${item.uid}" class="btn-tap text-red-500">
            <i data-lucide="trash-2" class="w-4 h-4"></i>
          </button>
        </div>
      </div>`;
    })
    .join('');

  container.querySelectorAll('[data-remove-item]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.pdv.carrinho = state.pdv.carrinho.filter((i) => i.uid !== btn.dataset.removeItem);
      renderCarrinho();
    });
  });

  refreshIcons();
  atualizarTotaisPdv();
}

function calcularTotalCarrinho(carrinho) {
  return carrinho.reduce((sum, item) => {
    const adicionaisTotal = item.adicionais.reduce((s, a) => s + a.preco, 0);
    return sum + (item.precoUnitario + adicionaisTotal) * item.quantidade;
  }, 0);
}

function updateCarrinhoBadge() {
  const badge = document.getElementById('nav-carrinho-count');
  const qtd = state.carrinhoPublico.reduce((acc, item) => acc + item.quantidade, 0);
  badge.textContent = String(qtd);
  badge.classList.toggle('hidden', qtd <= 0);
}

function persistCarrinhoPublico() {
  localStorage.setItem('pedidogo_public_cart', JSON.stringify(state.carrinhoPublico));
  updateCarrinhoBadge();
}

function loadCarrinhoPublico() {
  try {
    const raw = localStorage.getItem('pedidogo_public_cart');
    state.carrinhoPublico = raw ? JSON.parse(raw) : [];
  } catch {
    state.carrinhoPublico = [];
  }
  updateCarrinhoBadge();
}

function renderCarrinhoPublico() {
  const container = document.getElementById('carrinho-publico-lista');
  const tipoEntrega = getCarrinhoTipoEntregaPublico();
  const enderecoBloco = document.getElementById('carrinho-endereco-bloco');
  if (enderecoBloco) enderecoBloco.classList.toggle('hidden', tipoEntrega === 'RETIRADA');

  document.querySelectorAll('.carrinho-tipo-entrega-btn').forEach((btn) => {
    const active = btn.dataset.carrinhoTipoEntrega === tipoEntrega;
    btn.classList.toggle('bg-brand-600', active);
    btn.classList.toggle('text-white', active);
    btn.classList.toggle('border-brand-600', active);
    btn.classList.toggle('border-gray-300', !active);
    btn.classList.toggle('text-gray-600', !active);
  });

  if (!state.carrinhoPublico.length) {
    container.innerHTML = `<p class="text-sm text-gray-400 text-center py-10">Seu carrinho está vazio.</p>`;
    document.getElementById('carrinho-publico-total').textContent = formatCurrency(0);
    updateCarrinhoBadge();
    return;
  }

  container.innerHTML = state.carrinhoPublico
    .map((item) => {
      const adicionaisTotal = item.adicionais.reduce((sum, a) => sum + a.preco, 0);
      const totalItem = (item.precoUnitario + adicionaisTotal) * item.quantidade;
      return `
      <div class="bg-white rounded-xl border border-gray-200 p-3 flex items-start justify-between gap-3">
        <div class="flex-1">
          <p class="text-sm font-semibold">${item.quantidade}x ${item.nome}${item.tamanhoLabel ? ` (${item.tamanhoLabel})` : ''}</p>
          ${item.adicionais.length ? `<p class="text-xs text-gray-400">+ ${item.adicionais.map((a) => a.nome).join(', ')}</p>` : ''}
          ${item.observacoes ? `<p class="text-xs text-orange-600 italic">Obs: ${item.observacoes}</p>` : ''}
        </div>
        <div class="text-right">
          <p class="text-sm font-bold">${formatCurrency(totalItem)}</p>
          <button data-remove-public-item="${item.uid}" class="btn-tap text-red-500 text-xs mt-1">Remover</button>
        </div>
      </div>`;
    })
    .join('');

  container.querySelectorAll('[data-remove-public-item]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.carrinhoPublico = state.carrinhoPublico.filter((i) => i.uid !== btn.dataset.removePublicItem);
      persistCarrinhoPublico();
      renderCarrinhoPublico();
    });
  });

  document.getElementById('carrinho-publico-total').textContent = formatCurrency(calcularTotalCarrinho(state.carrinhoPublico));
  updateCarrinhoBadge();
}

async function enviarCarrinhoWhatsApp() {
  if (!state.carrinhoPublico.length) {
    showToast('Adicione itens ao carrinho antes de enviar.', 'error');
    return;
  }
  if (!WHATSAPP_DESTINO) {
    showToast('Configure WHATSAPP_DESTINO em config.js para enviar automaticamente.', 'error');
    return;
  }

  const btn = document.getElementById('btn-enviar-whatsapp');
  const nome = document.getElementById('carrinho-cliente-nome').value.trim();
  const telefone = onlyDigits(document.getElementById('carrinho-cliente-telefone').value);
  const tipoEntrega = getCarrinhoTipoEntregaPublico();
  const cep = onlyDigits(document.getElementById('carrinho-cliente-cep').value);
  const numeroEndereco = document.getElementById('carrinho-cliente-numero').value.trim();
  const endereco = document.getElementById('carrinho-cliente-endereco').value.trim();
  const complemento = document.getElementById('carrinho-cliente-complemento').value.trim();
  const referencia = document.getElementById('carrinho-cliente-referencia').value.trim();
  const bairro = document.getElementById('carrinho-cliente-bairro').value.trim();
  const formaPagamento = document.getElementById('carrinho-forma-pagamento').value;
  const observacaoPedido = document.getElementById('carrinho-observacao-pedido').value.trim();

  if (!nome) {
    showToast('Informe seu nome para enviar o pedido.', 'error');
    return;
  }
  if (telefone.length < 8) {
    showToast('Informe um telefone válido.', 'error');
    return;
  }
  if (tipoEntrega === 'ENTREGA' && (!endereco || !bairro)) {
    showToast('Para entrega, preencha endereço e bairro.', 'error');
    return;
  }

  btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span> Enviando...`;

  let pedidoCriado = null;
  try {
    const itensRpc = state.carrinhoPublico.map((item) => ({
      produto_id: item.produtoId,
      tamanho: item.tamanho || null,
      quantidade: item.quantidade,
      preco_unitario: item.precoUnitario,
      adicionais_selecionados: item.adicionais,
      observacoes: item.observacoes || null
    }));

    const { data, error } = await sb.rpc('create_public_order', {
      p_nome: nome,
      p_telefone: telefone,
      p_tipo_entrega: tipoEntrega,
      p_forma_pagamento: formaPagamento || null,
      p_observacao_pedido: observacaoPedido || null,
      p_cep: cep || null,
      p_endereco: endereco || null,
      p_numero_endereco: numeroEndereco || null,
      p_complemento_endereco: complemento || null,
      p_referencia: referencia || null,
      p_bairro: bairro || null,
      p_itens: itensRpc
    });

    if (error) throw error;
    pedidoCriado = Array.isArray(data) ? data[0] : data;
  } catch (err) {
    console.error(err);
    const msg = err?.message || '';
    if (/create_public_order|function/i.test(msg)) {
      showToast('Função de pedido público não encontrada no banco. Aplique o SQL atualizado.', 'error');
    } else {
      showToast(`Falha ao registrar pedido: ${msg}`, 'error');
    }
    btn.disabled = false;
    btn.innerHTML = `<i data-lucide="message-circle" class="w-4 h-4"></i> Enviar pedido`;
    refreshIcons();
    return;
  }

  const linhas = [];
  linhas.push('Olá! Quero fazer este pedido:');
  linhas.push('');
  if (pedidoCriado?.pedido_id) linhas.push(`Pedido #${pedidoCriado.pedido_id}`);
  linhas.push(`Tipo: ${tipoEntrega === 'ENTREGA' ? 'Entrega' : 'Retirada'}`);
  state.carrinhoPublico.forEach((item) => {
    const adicionaisTotal = item.adicionais.reduce((sum, a) => sum + a.preco, 0);
    const totalItem = (item.precoUnitario + adicionaisTotal) * item.quantidade;
    linhas.push(`- ${item.quantidade}x ${item.nome}${item.tamanhoLabel ? ` (${item.tamanhoLabel})` : ''} - ${formatCurrency(totalItem)}`);
    if (item.adicionais.length) linhas.push(`  + Adicionais: ${item.adicionais.map((a) => a.nome).join(', ')}`);
    if (item.observacoes) linhas.push(`  + Obs: ${item.observacoes}`);
  });
  linhas.push('');
  linhas.push(`Subtotal: ${formatCurrency(calcularTotalCarrinho(state.carrinhoPublico))}`);
  if (pedidoCriado?.taxa_entrega != null) linhas.push(`Taxa entrega: ${formatCurrency(pedidoCriado.taxa_entrega)}`);
  linhas.push(`Total: ${formatCurrency(pedidoCriado?.valor_total ?? calcularTotalCarrinho(state.carrinhoPublico))}`);
  if (nome) linhas.push(`Nome: ${nome}`);
  if (telefone) linhas.push(`Telefone: ${telefone}`);
  if (formaPagamento) linhas.push(`Pagamento: ${formaPagamento}`);
  if (tipoEntrega === 'ENTREGA') {
    const enderecoFmt = [endereco, numeroEndereco ? `Nº ${numeroEndereco}` : '', complemento ? `Compl: ${complemento}` : '']
      .filter(Boolean)
      .join(', ');
    if (enderecoFmt) linhas.push(`Endereço: ${enderecoFmt}`);
    if (referencia) linhas.push(`Referência: ${referencia}`);
    if (bairro) linhas.push(`Bairro: ${bairro}`);
    if (cep) linhas.push(`CEP: ${cep}`);
  }
  if (observacaoPedido) linhas.push(`Obs pedido: ${observacaoPedido}`);

  const texto = encodeURIComponent(linhas.join('\n'));
  window.open(`https://wa.me/${WHATSAPP_DESTINO}?text=${texto}`, '_blank');

  state.carrinhoPublico = [];
  persistCarrinhoPublico();
  renderCarrinhoPublico();
  document.getElementById('carrinho-observacao-pedido').value = '';
  showToast('Pedido enviado para WhatsApp e registrado com sucesso!', 'success');

  btn.disabled = false;
  btn.innerHTML = `<i data-lucide="message-circle" class="w-4 h-4"></i> Enviar pedido`;
  refreshIcons();
}

function calcularSubtotal() {
  return calcularTotalCarrinho(state.pdv.carrinho);
}

function atualizarTotaisPdv() {
  const subtotal = calcularSubtotal();
  const manualInput = document.getElementById('pdv-taxa-manual');
  let taxa = 0;

  if (state.pdv.tipoEntrega === 'ENTREGA') {
    taxa = state.pdv.taxaJaExisteNoBanco ? state.pdv.taxaEntrega : parseCurrencyInputToNumber(manualInput.value) || 0;
  }

  document.getElementById('pdv-subtotal').textContent = formatCurrency(subtotal);
  document.getElementById('pdv-taxa-total').textContent = formatCurrency(taxa);
  document.getElementById('pdv-total').textContent = formatCurrency(subtotal + taxa);
}

function resetPdvForm() {
  state.pdv = {
    clienteId: null,
    clienteEncontrado: false,
    clienteTelefone: null,
    clienteCep: null,
    tipoEntrega: null,
    bairroAtual: null,
    taxaEntrega: 0,
    taxaJaExisteNoBanco: false,
    pagamento: null,
    carrinho: []
  };
  document.getElementById('pdv-telefone').value = '';
  document.getElementById('pdv-nome').value = '';
  document.getElementById('pdv-cep').value = '';
  document.getElementById('pdv-numero').value = '';
  document.getElementById('pdv-endereco').value = '';
  document.getElementById('pdv-complemento').value = '';
  document.getElementById('pdv-referencia').value = '';
  document.getElementById('pdv-bairro').value = '';
  document.getElementById('pdv-observacao-pedido').value = '';
  document.getElementById('pdv-taxa-manual').value = '';
  document.getElementById('pdv-taxa-info').classList.add('hidden');
  document.getElementById('pdv-taxa-manual-wrap').classList.add('hidden');
  document.getElementById('pdv-cliente-status').textContent = 'Digite o telefone para buscar o cliente';
  document.getElementById('pdv-cliente-status').className = 'text-xs mt-1 text-gray-400';
  document.getElementById('pdv-endereco-bloco').classList.remove('hidden');
  document.querySelectorAll('.tipo-entrega-btn, .pagamento-btn').forEach((btn) => {
    btn.classList.remove('bg-brand-600', 'text-white', 'border-brand-600');
    btn.classList.add('border-gray-300');
  });
  renderCarrinho();
}

// ---- Finalização do pedido ----
async function finalizarPedido() {
  const btn = document.getElementById('btn-finalizar-pedido');
  const label = document.getElementById('btn-finalizar-label');

  const nome = document.getElementById('pdv-nome').value.trim();
  const telefoneDigits = onlyDigits(document.getElementById('pdv-telefone').value);
  const cep = onlyDigits(document.getElementById('pdv-cep').value);
  const numeroEndereco = document.getElementById('pdv-numero').value.trim();
  const endereco = document.getElementById('pdv-endereco').value.trim();
  const complemento = document.getElementById('pdv-complemento').value.trim();
  const referencia = document.getElementById('pdv-referencia').value.trim();
  const bairro = document.getElementById('pdv-bairro').value.trim();
  const observacaoPedido = document.getElementById('pdv-observacao-pedido').value.trim();

  if (!state.pdv.carrinho.length) return showToast('Adicione ao menos um item ao carrinho.', 'error');
  if (!state.pdv.tipoEntrega) return showToast('Selecione o tipo de entrega.', 'error');
  if (!state.pdv.pagamento) return showToast('Selecione a forma de pagamento.', 'error');
  if (!nome) return showToast('Informe o nome do cliente.', 'error');
  if (telefoneDigits.length < 8) return showToast('Informe um telefone válido do cliente.', 'error');
  if (state.pdv.tipoEntrega === 'ENTREGA' && (!endereco || !bairro)) {
    return showToast('Informe o endereço completo para entrega.', 'error');
  }

  let taxaFinal = 0;
  if (state.pdv.tipoEntrega === 'ENTREGA') {
    taxaFinal = state.pdv.taxaJaExisteNoBanco
      ? state.pdv.taxaEntrega
      : parseCurrencyInputToNumber(document.getElementById('pdv-taxa-manual').value);
    if (!(taxaFinal >= 0) || Number.isNaN(taxaFinal)) {
      return showToast('Informe um valor válido para a taxa de entrega do bairro.', 'error');
    }
  }

  setButtonLoading(btn, label, true, 'Enviando pedido...', 'Finalizar Pedido');

  try {
    // 1) Garante o cliente (existente ou novo avulso)
    let clienteId = state.pdv.clienteId;
    if (!clienteId) {
      const { data: clienteExistente, error: erroBuscaCliente } = await sb
        .from('profiles')
        .select('id')
        .eq('telefone', telefoneDigits)
        .maybeSingle();
      if (erroBuscaCliente) throw erroBuscaCliente;

      if (clienteExistente) {
        clienteId = clienteExistente.id;
        await sb
          .from('profiles')
          .update({
            nome,
            telefone: telefoneDigits,
            endereco_padrao: endereco || null,
            numero_endereco: numeroEndereco || null,
            complemento_endereco: complemento || null,
            referencia: referencia || null,
            cep: cep || null,
            bairro: bairro || null
          })
          .eq('id', clienteId);
      } else {
        const { data: novoCliente, error: erroCliente } = await sb
          .from('profiles')
          .insert({
            nome,
            telefone: telefoneDigits,
            endereco_padrao: endereco || null,
            numero_endereco: numeroEndereco || null,
            complemento_endereco: complemento || null,
            referencia: referencia || null,
            cep: cep || null,
            bairro: bairro || null,
            role: 'cliente',
            is_registrado: false
          })
          .select()
          .single();

        if (erroCliente && erroCliente.code === '23505') {
          // Corrida de concorrência: outro fluxo cadastrou o mesmo telefone.
          const { data: clienteAposConflito, error: erroRebusca } = await sb
            .from('profiles')
            .select('id')
            .eq('telefone', telefoneDigits)
            .single();
          if (erroRebusca) throw erroRebusca;
          clienteId = clienteAposConflito.id;
        } else if (erroCliente) {
          throw erroCliente;
        } else {
          clienteId = novoCliente.id;
        }
      }
    } else if (state.pdv.tipoEntrega === 'ENTREGA') {
      await sb
        .from('profiles')
        .update({
          nome,
          telefone: telefoneDigits,
          endereco_padrao: endereco,
          numero_endereco: numeroEndereco || null,
          complemento_endereco: complemento || null,
          referencia: referencia || null,
          cep: cep || null,
          bairro
        })
        .eq('id', clienteId);
    }

    // 2) Salva taxa nova de bairro permanentemente, se necessário
    if (state.pdv.tipoEntrega === 'ENTREGA' && !state.pdv.taxaJaExisteNoBanco) {
      const { error: erroTaxa } = await sb
        .from('taxas_entrega')
        .upsert({ bairro, valor_taxa: taxaFinal, atualizado_em: new Date().toISOString() });
      if (erroTaxa) throw erroTaxa;
    }

    // 3) Cria o pedido
    const subtotal = calcularSubtotal();
    const valorTotal = subtotal + taxaFinal;

    const { data: pedidoCriado, error: erroPedido } = await sb
      .from('pedidos')
      .insert({
        cliente_id: clienteId,
        tipo_origem: 'MANUAL',
        tipo_entrega: state.pdv.tipoEntrega,
        status: 'PENDENTE',
        taxa_entrega: taxaFinal,
        valor_total: valorTotal,
        forma_pagamento: state.pdv.pagamento,
        observacao_pedido: observacaoPedido || null
      })
      .select()
      .single();
    if (erroPedido) throw erroPedido;

    // 4) Cria os itens do pedido
    const itensParaInserir = state.pdv.carrinho.map((item) => ({
      pedido_id: pedidoCriado.id,
      produto_id: item.produtoId,
      tamanho: item.tamanho || null,
      quantidade: item.quantidade,
      preco_unitario: item.precoUnitario,
      adicionais_selecionados: item.adicionais,
      observacoes: item.observacoes || null
    }));

    const { error: erroItens } = await sb.from('itens_pedido').insert(itensParaInserir);
    if (erroItens) throw erroItens;

    // 5) Gera o cupom e exibe
    const cupomTexto = gerarCupomTexto({
      pedido: pedidoCriado,
      cliente: { nome, telefone: telefoneDigits, endereco, numeroEndereco, complemento, referencia, bairro },
      itens: state.pdv.carrinho
    });
    document.getElementById('cupom-conteudo').textContent = cupomTexto;
    document.getElementById('modal-cupom').classList.remove('hidden');

    showToast('Pedido finalizado com sucesso!', 'success');
    resetPdvForm();
  } catch (err) {
    console.error(err);
    showToast(`Erro ao finalizar pedido: ${err.message || err}`, 'error');
  } finally {
    setButtonLoading(btn, label, false, 'Enviando pedido...', 'Finalizar Pedido');
  }
}

// ---------------------------------------------------------------------
// 7. GERADOR DE CUPOM (TEXTO ESC/POS PARA IMPRESSORA TÉRMICA)
// ---------------------------------------------------------------------
// Width in characters for receipt generation. 42 approximates 80mm thermal paper.
const RECEIPT_WIDTH = 42;

function centerText(text) {
  const clean = text.slice(0, RECEIPT_WIDTH);
  const totalPad = RECEIPT_WIDTH - clean.length;
  const padStart = Math.floor(totalPad / 2);
  return ' '.repeat(Math.max(padStart, 0)) + clean;
}

function lineFill(char = '-') {
  return char.repeat(RECEIPT_WIDTH);
}

function twoColumns(left, right) {
  const leftTxt = String(left || '');
  const rightTxt = String(right || '');
  const maxLeft = Math.max(6, RECEIPT_WIDTH - rightTxt.length - 1);
  const trimmedLeft = leftTxt.length > maxLeft ? `${leftTxt.slice(0, Math.max(maxLeft - 1, 0))}…` : leftTxt;
  const espacos = RECEIPT_WIDTH - trimmedLeft.length - rightTxt.length;
  return trimmedLeft + ' '.repeat(Math.max(espacos, 1)) + rightTxt;
}

function wrapText(text, width = RECEIPT_WIDTH) {
  const src = String(text || '').replace(/\r/g, '');
  if (!src) return [''];

  const lines = [];
  src.split('\n').forEach((rawLine) => {
    let line = rawLine.trim();
    if (!line) {
      lines.push('');
      return;
    }

    while (line.length > width) {
      let breakAt = line.lastIndexOf(' ', width);
      if (breakAt < 1) breakAt = width;
      lines.push(line.slice(0, breakAt).trim());
      line = line.slice(breakAt).trim();
    }
    lines.push(line);
  });

  return lines;
}

function pushWrappedLabel(linhas, label, value) {
  const prefix = `${label}: `;
  const text = String(value || '').trim() || '-';
  const firstLineWidth = Math.max(6, RECEIPT_WIDTH - prefix.length);
  const wrapped = wrapText(text, firstLineWidth);

  linhas.push((prefix + (wrapped[0] || '')).slice(0, RECEIPT_WIDTH));
  for (let i = 1; i < wrapped.length; i += 1) {
    linhas.push(`${' '.repeat(prefix.length)}${wrapped[i]}`.slice(0, RECEIPT_WIDTH));
  }
}

function pushTwoColumnsWrapped(linhas, left, right) {
  const rightTxt = String(right || '');
  const leftWidth = Math.max(10, RECEIPT_WIDTH - rightTxt.length - 1);
  const wrappedLeft = wrapText(String(left || ''), leftWidth);
  const first = wrappedLeft.shift() || '';
  linhas.push(first.padEnd(leftWidth) + ' ' + rightTxt);
  wrappedLeft.forEach((part) => linhas.push(part));
}

function gerarCupomTexto({ pedido, cliente, itens }) {
  const linhas = [];
  const agora = new Date(pedido.criado_em || Date.now());
  const dataFmt = agora.toLocaleDateString('pt-BR');
  const horaFmt = agora.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

  linhas.push(centerText('PEDIDOGO'));
  linhas.push(centerText('Pedido Interno de Balcão'));
  linhas.push(lineFill('='));
  linhas.push(`Pedido #${pedido.id}`.padEnd(RECEIPT_WIDTH));
  linhas.push(`Data: ${dataFmt}  Hora: ${horaFmt}`);
  linhas.push(`Tipo: ${pedido.tipo_entrega === 'ENTREGA' ? 'ENTREGA' : 'RETIRADA'}`);
  linhas.push(lineFill('-'));
  pushWrappedLabel(linhas, 'Cliente', cliente.nome);
  pushWrappedLabel(linhas, 'Telefone', formatPhoneForDisplay(cliente.telefone));
  if (pedido.tipo_entrega === 'ENTREGA') {
    const enderecoCompleto = [
      formatAddressForReceipt(cliente.endereco, cliente.numeroEndereco),
      cliente.complemento ? `Compl: ${cliente.complemento}` : ''
    ]
      .filter(Boolean)
      .join(' | ');
    pushWrappedLabel(linhas, 'Endereco', enderecoCompleto);
    if (cliente.referencia) pushWrappedLabel(linhas, 'Referencia', cliente.referencia);
    pushWrappedLabel(linhas, 'Bairro', cliente.bairro || '-');
  }
  if (pedido.observacao_pedido) pushWrappedLabel(linhas, 'Obs Pedido', pedido.observacao_pedido);
  linhas.push(lineFill('='));
  linhas.push('ITENS');
  linhas.push(lineFill('-'));

  itens.forEach((item) => {
    const adicionaisTotal = item.adicionais.reduce((s, a) => s + a.preco, 0);
    const totalItem = (item.precoUnitario + adicionaisTotal) * item.quantidade;
    const tamanhoExibicao = item.tamanhoLabel || getSizeDisplayLabel(item, item.tamanho);
    pushTwoColumnsWrapped(
      linhas,
      `${item.quantidade}x ${item.nome}${tamanhoExibicao ? ` (${tamanhoExibicao})` : ''}`,
      formatCurrency(totalItem)
    );
    item.adicionais.forEach((a) => {
      pushWrappedLabel(linhas, '+', `${a.nome} (${formatCurrency(a.preco)})`);
    });
    if (item.observacoes) {
      pushWrappedLabel(linhas, '   Obs', item.observacoes);
    }
  });

  const subtotal = itens.reduce((sum, item) => {
    const adicionaisTotal = item.adicionais.reduce((s, a) => s + a.preco, 0);
    return sum + (item.precoUnitario + adicionaisTotal) * item.quantidade;
  }, 0);

  linhas.push(lineFill('-'));
  linhas.push(twoColumns('Subtotal:', formatCurrency(subtotal)));
  linhas.push(twoColumns('Taxa entrega:', formatCurrency(pedido.taxa_entrega)));
  linhas.push(lineFill('='));
  linhas.push(twoColumns('TOTAL:', formatCurrency(pedido.valor_total)));
  linhas.push(lineFill('='));
  pushWrappedLabel(linhas, 'Pagamento', pedido.forma_pagamento);
  linhas.push('\n\n\n'); // feed para corte da impressora térmica

  return linhas.join('\n');
}

// ---------------------------------------------------------------------
// 8. MÓDULO COZINHA (REALTIME)
// ---------------------------------------------------------------------
function renderCozinhaFiltros() {
  document.querySelectorAll('.cozinha-filtro-btn').forEach((btn) => {
    const active = btn.dataset.cozinhaFiltro === state.cozinhaFiltro;
    btn.classList.toggle('bg-brand-600', active);
    btn.classList.toggle('text-white', active);
    btn.classList.toggle('text-gray-600', !active);
  });
}

async function loadPedidosAtivos() {
  const container = document.getElementById('cozinha-lista');
  container.innerHTML = `<div class="text-center text-gray-400 text-sm py-10"><span class="spinner spinner-dark"></span> Carregando pedidos...</div>`;

  renderCozinhaFiltros();

  let query = sb
    .from('pedidos')
    .select('*, itens_pedido(*, produtos(nome)), profiles(nome, telefone)');

  if (state.cozinhaFiltro === 'fechados') {
    query = query.in('status', ['CONCLUIDO', 'CANCELADO']).order('criado_em', { ascending: false });
  } else {
    query = query.not('status', 'in', '(CONCLUIDO,CANCELADO)').order('criado_em', { ascending: true });
  }

  const { data, error } = await query;

  if (error) {
    console.error(error.message);
    container.innerHTML = `<p class="text-center text-red-500 text-sm py-10">Erro ao carregar pedidos.</p>`;
    return;
  }

  renderPedidosCozinha(data || []);
  ensureRealtimeSubscription();
}

function renderPedidosCozinha(pedidos) {
  const container = document.getElementById('cozinha-lista');
  if (!pedidos.length) {
    const emptyText = state.cozinhaFiltro === 'fechados'
      ? 'Nenhum pedido fechado encontrado.'
      : 'Nenhum pedido no momento.';
    container.innerHTML = `<p class="text-sm text-gray-400 text-center py-10">${emptyText}</p>`;
    return;
  }

  container.innerHTML = pedidos
    .map((pedido) => {
      const itensHtml = (pedido.itens_pedido || [])
        .map((item) => {
          const nomeProduto = item.produtos ? item.produtos.nome : 'Produto removido';
          const adicionais = (item.adicionais_selecionados || [])
            .map((a) => a.nome)
            .join(', ');
          return `<li class="text-xs text-gray-600">${item.quantidade}x ${nomeProduto}${adicionais ? ` <span class="text-gray-400">(+ ${adicionais})</span>` : ''}${item.observacoes ? ` <span class="text-orange-600 italic">- ${item.observacoes}</span>` : ''}</li>`;
        })
        .join('');

      const nextOptions = STATUS_ORDER.map(
        (s) => `<option value="${s}" ${s === pedido.status ? 'selected' : ''}>${STATUS_LABELS[s]}</option>`
      ).join('');

      return `
      <div class="bg-white rounded-xl border border-gray-200 p-3">
        <div class="flex items-center justify-between mb-1">
          <span class="font-bold text-sm">Pedido #${pedido.id}</span>
          <span class="text-[11px] px-2 py-0.5 rounded-full font-semibold ${STATUS_BADGE_CLASSES[pedido.status]}">${STATUS_LABELS[pedido.status]}</span>
        </div>
        <p class="text-xs text-gray-500 mb-1">${pedido.tipo_entrega} • ${pedido.profiles ? pedido.profiles.nome : 'Cliente'} • ${pedido.profiles ? pedido.profiles.telefone : ''}</p>
        ${pedido.observacao_pedido ? `<p class="text-xs text-amber-700 font-semibold mb-1">Obs pedido: ${pedido.observacao_pedido}</p>` : ''}
        <ul class="mb-2 space-y-0.5">${itensHtml}</ul>
        <div class="flex items-center justify-between text-sm font-semibold mb-2">
          <span>Total</span>
          <span>${formatCurrency(pedido.valor_total)}</span>
        </div>
        <div class="flex gap-2">
          <select data-pedido-id="${pedido.id}" class="status-select flex-1 text-xs px-2 py-2 rounded-lg border border-gray-300">
            ${nextOptions}
          </select>
          <button data-reimprimir-id="${pedido.id}" class="btn-tap px-3 rounded-lg border border-gray-300 text-gray-700 text-xs font-semibold">
            Reimprimir
          </button>
          <button data-cancelar-id="${pedido.id}" class="btn-tap px-3 rounded-lg border border-red-300 text-red-600 text-xs font-semibold">
            Cancelar
          </button>
        </div>
      </div>`;
    })
    .join('');

  container.querySelectorAll('.status-select').forEach((select) => {
    select.addEventListener('change', () => atualizarStatusPedido(Number(select.dataset.pedidoId), select.value));
  });
  container.querySelectorAll('[data-cancelar-id]').forEach((btn) => {
    btn.addEventListener('click', () => atualizarStatusPedido(Number(btn.dataset.cancelarId), 'CANCELADO'));
  });
  container.querySelectorAll('[data-reimprimir-id]').forEach((btn) => {
    btn.addEventListener('click', () => reimprimirPedido(Number(btn.dataset.reimprimirId)));
  });
}

async function reimprimirPedido(pedidoId) {
  const { data: pedido, error } = await sb
    .from('pedidos')
    .select('*, itens_pedido(*, produtos(nome,categoria)), profiles(nome,telefone,endereco_padrao,numero_endereco,complemento_endereco,bairro,referencia)')
    .eq('id', pedidoId)
    .single();

  if (error || !pedido) {
    showToast(`Erro ao carregar pedido #${pedidoId} para impressão.`, 'error');
    return;
  }

  const itens = (pedido.itens_pedido || []).map((item) => ({
    nome: item.produtos ? item.produtos.nome : 'Produto removido',
    tamanho: item.tamanho || null,
    tamanhoLabel: getSizeDisplayLabel(item.produtos || null, item.tamanho),
    quantidade: Number(item.quantidade) || 0,
    precoUnitario: Number(item.preco_unitario) || 0,
    adicionais: Array.isArray(item.adicionais_selecionados) ? item.adicionais_selecionados : [],
    observacoes: item.observacoes || ''
  }));

  const cliente = {
    nome: pedido.profiles?.nome || 'Cliente',
    telefone: pedido.profiles?.telefone || '',
    endereco: pedido.profiles?.endereco_padrao || '',
    numeroEndereco: pedido.profiles?.numero_endereco || '',
    complemento: pedido.profiles?.complemento_endereco || '',
    referencia: pedido.profiles?.referencia || '',
    bairro: pedido.profiles?.bairro || ''
  };

  const cupomTexto = gerarCupomTexto({ pedido, cliente, itens });
  document.getElementById('cupom-conteudo').textContent = cupomTexto;
  document.getElementById('modal-cupom').classList.remove('hidden');
  abrirImpressaoCupom(cupomTexto);
}

async function atualizarStatusPedido(pedidoId, novoStatus) {
  const { error } = await sb.from('pedidos').update({ status: novoStatus }).eq('id', pedidoId);
  if (error) {
    showToast(`Erro ao atualizar status: ${error.message}`, 'error');
    return;
  }
  showToast(`Pedido #${pedidoId} atualizado para ${STATUS_LABELS[novoStatus]}.`, 'success');
}

const refreshCozinhaDebounced = debounce(() => loadPedidosAtivos(), 300);

function ensureRealtimeSubscription() {
  if (state.cozinhaChannel) return;
  state.cozinhaChannel = sb
    .channel('pedidos-realtime')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'pedidos' }, () => {
      refreshCozinhaDebounced();
    })
    .subscribe();
}

// ---------------------------------------------------------------------
// 9. MÓDULO CONFIGURAÇÕES (ADMIN)
// ---------------------------------------------------------------------
async function loadConfigProdutos() {
  const container = document.getElementById('config-produtos-lista');
  container.innerHTML = `<p class="text-xs text-gray-400 text-center py-4">Carregando...</p>`;

  const { data, error } = await sb.from('produtos').select('*').order('categoria').order('nome');
  if (error) {
    container.innerHTML = `<p class="text-xs text-red-500 text-center py-4">Erro ao carregar produtos.</p>`;
    return;
  }

  const categoriasExistentes = [...new Set(data.map((p) => p.categoria))];
  document.getElementById('lista-categorias').innerHTML = categoriasExistentes
    .map((cat) => `<option value="${cat}"></option>`)
    .join('');

  container.innerHTML = data
    .map(
      (p) => `
    <div class="bg-white rounded-lg border border-gray-200 p-3 space-y-2">
      <div class="flex items-start justify-between gap-2">
        <div class="flex-1">
          <p class="text-sm font-semibold">${p.nome}</p>
          <p class="text-xs text-gray-400">${p.categoria}</p>
        </div>
        <label class="flex items-center gap-1 text-xs shrink-0">
          <input type="checkbox" data-produto-ativo="${p.id}" ${p.ativo ? 'checked' : ''} class="w-4 h-4 accent-orange-600" />
          Ativo
        </label>
        <button data-produto-excluir="${p.id}" class="btn-tap text-red-500 shrink-0"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
      </div>
      <textarea rows="2" placeholder="Ingredientes" data-produto-ingredientes="${p.id}"
        class="w-full px-2 py-1.5 rounded-lg border border-gray-300 text-xs">${p.ingredientes || ''}</textarea>
      <div class="flex items-center gap-2">
        <label class="text-xs text-gray-500 w-14">${p.categoria === 'Porções' ? 'Inteira' : 'Grande'}</label>
        <input type="number" step="0.01" min="0" value="${p.preco_grande}" data-produto-preco-grande="${p.id}"
          class="flex-1 px-2 py-1.5 rounded-lg border border-gray-300 text-sm text-right" />
      </div>
      <div class="flex items-center gap-2">
        <label class="text-xs text-gray-500 w-14">${p.categoria === 'Porções' ? 'Meia' : 'Junior'}</label>
        <input type="number" step="0.01" min="0" placeholder="—" value="${p.preco_junior != null ? p.preco_junior : ''}" data-produto-preco-junior="${p.id}"
          class="flex-1 px-2 py-1.5 rounded-lg border border-gray-300 text-sm text-right" />
      </div>
    </div>`
    )
    .join('');

  container.querySelectorAll('[data-produto-preco-grande]').forEach((input) => {
    input.addEventListener('change', async () => {
      const id = Number(input.dataset.produtoPrecoGrande);
      if (input.value.trim() === '') return;
      const valor = Number(input.value);
      if (!Number.isFinite(valor) || valor < 0) {
        showToast('Preço inválido. Use valor maior ou igual a 0.', 'error');
        return;
      }
      const { error: err } = await sb.from('produtos').update({ preco_grande: valor }).eq('id', id);
      if (err) showToast(`Erro ao atualizar preço: ${err.message}`, 'error');
      else showToast('Preço atualizado.', 'success');
    });
  });

  container.querySelectorAll('[data-produto-preco-junior]').forEach((input) => {
    input.addEventListener('change', async () => {
      const id = Number(input.dataset.produtoPrecoJunior);
      const valor = input.value.trim() === '' ? null : Number(input.value);
      if (valor !== null && (!Number.isFinite(valor) || valor < 0)) {
        showToast('Preço inválido. Use valor maior ou igual a 0.', 'error');
        return;
      }
      const { error: err } = await sb.from('produtos').update({ preco_junior: valor }).eq('id', id);
      if (err) showToast(`Erro ao atualizar preço: ${err.message}`, 'error');
      else showToast('Preço atualizado.', 'success');
    });
  });

  container.querySelectorAll('[data-produto-ingredientes]').forEach((textarea) => {
    textarea.addEventListener('change', async () => {
      const id = Number(textarea.dataset.produtoIngredientes);
      const { error: err } = await sb.from('produtos').update({ ingredientes: textarea.value.trim() || null }).eq('id', id);
      if (err) showToast(`Erro ao atualizar ingredientes: ${err.message}`, 'error');
      else showToast('Ingredientes atualizados.', 'success');
    });
  });

  container.querySelectorAll('[data-produto-ativo]').forEach((checkbox) => {
    checkbox.addEventListener('change', async () => {
      const id = Number(checkbox.dataset.produtoAtivo);
      const { error: err } = await sb.from('produtos').update({ ativo: checkbox.checked }).eq('id', id);
      if (err) showToast('Erro ao atualizar status.', 'error');
      else showToast('Produto atualizado.', 'success');
    });
  });

  container.querySelectorAll('[data-produto-excluir]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.produtoExcluir);
      const { error: err } = await sb.from('produtos').delete().eq('id', id);
      if (err) showToast('Erro ao excluir produto.', 'error');
      else {
        showToast('Produto excluído.', 'success');
        loadConfigProdutos();
      }
    });
  });

  refreshIcons();
}

async function handleNovoProduto(e) {
  e.preventDefault();
  const nome = document.getElementById('novo-produto-nome').value.trim();
  const categoria = document.getElementById('novo-produto-categoria').value.trim();
  const ingredientes = document.getElementById('novo-produto-ingredientes').value.trim();
  const precoGrande = Number(document.getElementById('novo-produto-preco-grande').value);
  const precoJuniorRaw = document.getElementById('novo-produto-preco-junior').value.trim();
  const precoJunior = precoJuniorRaw === '' ? null : Number(precoJuniorRaw);

  if (!nome || !categoria || !(precoGrande >= 0)) {
    return showToast('Preencha nome, categoria e preço Grande corretamente.', 'error');
  }

  const { error } = await sb.from('produtos').insert({
    nome,
    categoria,
    ingredientes: ingredientes || null,
    preco_grande: precoGrande,
    preco_junior: precoJunior,
    ativo: true
  });
  if (error) return showToast(`Erro ao criar produto: ${error.message}`, 'error');

  showToast('Produto criado com sucesso!', 'success');
  document.getElementById('form-novo-produto').reset();
  loadConfigProdutos();
}

async function loadConfigAdicionais() {
  const container = document.getElementById('config-adicionais-lista');
  container.innerHTML = `<p class="text-xs text-gray-400 text-center py-4">Carregando...</p>`;

  const { data, error } = await sb.from('adicionais').select('*').order('nome');
  if (error) {
    container.innerHTML = `<p class="text-xs text-red-500 text-center py-4">Erro ao carregar adicionais.</p>`;
    return;
  }

  container.innerHTML = data
    .map(
      (a) => `
    <div class="bg-white rounded-lg border border-gray-200 p-3 flex items-center gap-2">
      <p class="flex-1 text-sm font-semibold">${a.nome}</p>
      <input type="number" step="0.01" min="0" value="${a.preco}" data-adicional-preco="${a.id}"
        class="w-20 px-2 py-1.5 rounded-lg border border-gray-300 text-sm text-right" />
      <label class="flex items-center gap-1 text-xs">
        <input type="checkbox" data-adicional-ativo="${a.id}" ${a.ativo ? 'checked' : ''} class="w-4 h-4 accent-orange-600" />
        Ativo
      </label>
      <button data-adicional-excluir="${a.id}" class="btn-tap text-red-500"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
    </div>`
    )
    .join('');

  container.querySelectorAll('[data-adicional-preco]').forEach((input) => {
    input.addEventListener('change', async () => {
      const id = Number(input.dataset.adicionalPreco);
      const { error: err } = await sb.from('adicionais').update({ preco: Number(input.value) }).eq('id', id);
      if (err) showToast('Erro ao atualizar preço.', 'error');
      else showToast('Preço atualizado.', 'success');
    });
  });

  container.querySelectorAll('[data-adicional-ativo]').forEach((checkbox) => {
    checkbox.addEventListener('change', async () => {
      const id = Number(checkbox.dataset.adicionalAtivo);
      const { error: err } = await sb.from('adicionais').update({ ativo: checkbox.checked }).eq('id', id);
      if (err) showToast('Erro ao atualizar status.', 'error');
      else showToast('Adicional atualizado.', 'success');
    });
  });

  container.querySelectorAll('[data-adicional-excluir]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.adicionalExcluir);
      const { error: err } = await sb.from('adicionais').delete().eq('id', id);
      if (err) showToast('Erro ao excluir adicional.', 'error');
      else {
        showToast('Adicional excluído.', 'success');
        loadConfigAdicionais();
      }
    });
  });

  refreshIcons();
}

async function handleNovoAdicional(e) {
  e.preventDefault();
  const nome = document.getElementById('novo-adicional-nome').value.trim();
  const preco = Number(document.getElementById('novo-adicional-preco').value);

  if (!nome || !(preco >= 0)) return showToast('Preencha os dados do adicional corretamente.', 'error');

  const { error } = await sb.from('adicionais').insert({ nome, preco, ativo: true });
  if (error) return showToast(`Erro ao criar adicional: ${error.message}`, 'error');

  showToast('Adicional criado com sucesso!', 'success');
  document.getElementById('form-novo-adicional').reset();
  loadConfigAdicionais();
}

async function loadConfigTaxas() {
  const container = document.getElementById('config-taxas-lista');
  container.innerHTML = `<p class="text-xs text-gray-400 text-center py-4">Carregando...</p>`;

  const { data, error } = await sb.from('taxas_entrega').select('*').order('bairro');
  if (error) {
    container.innerHTML = `<p class="text-xs text-red-500 text-center py-4">Erro ao carregar taxas.</p>`;
    return;
  }

  if (!data.length) {
    container.innerHTML = `<p class="text-xs text-gray-400 text-center py-4">Nenhuma taxa cadastrada ainda.</p>`;
    return;
  }

  container.innerHTML = data
    .map(
      (t) => `
    <div class="bg-white rounded-lg border border-gray-200 p-3 flex items-center gap-2">
      <p class="flex-1 text-sm font-semibold">${t.bairro}</p>
      <input type="number" step="0.01" min="0" value="${t.valor_taxa}" data-taxa-bairro="${t.bairro}"
        class="w-24 px-2 py-1.5 rounded-lg border border-gray-300 text-sm text-right" />
    </div>`
    )
    .join('');

  container.querySelectorAll('[data-taxa-bairro]').forEach((input) => {
    input.addEventListener('change', async () => {
      const bairro = input.dataset.taxaBairro;
      const { error: err } = await sb
        .from('taxas_entrega')
        .update({ valor_taxa: Number(input.value), atualizado_em: new Date().toISOString() })
        .eq('bairro', bairro);
      if (err) showToast('Erro ao atualizar taxa.', 'error');
      else showToast('Taxa atualizada.', 'success');
    });
  });
}

async function promoverClienteParaFuncionario(profileId) {
  const { error } = await sb.rpc('promover_cliente_para_funcionario', {
    p_profile_id: profileId
  });
  if (error) {
    showToast(`Erro ao promover usuário: ${error.message}`, 'error');
    return;
  }
  showToast('Cliente promovido para funcionário.', 'success');
  loadConfigUsuarios();
}

async function mesclarPerfis() {
  const sourceId = document.getElementById('merge-source-profile').value;
  const targetId = document.getElementById('merge-target-profile').value;

  if (!sourceId || !targetId) {
    showToast('Selecione origem e destino para mesclar.', 'error');
    return;
  }
  if (sourceId === targetId) {
    showToast('Origem e destino precisam ser diferentes.', 'error');
    return;
  }

  const { error } = await sb.rpc('mesclar_perfis_cliente', {
    p_source_profile_id: sourceId,
    p_target_profile_id: targetId
  });

  if (error) {
    showToast(`Erro ao mesclar perfis: ${error.message}`, 'error');
    return;
  }

  showToast('Perfis mesclados com sucesso.', 'success');
  loadConfigUsuarios();
}

async function loadConfigUsuarios() {
  const container = document.getElementById('config-usuarios-lista');
  const termo = (document.getElementById('usuarios-busca').value || '').trim().toLowerCase();
  const sourceSelect = document.getElementById('merge-source-profile');
  const targetSelect = document.getElementById('merge-target-profile');
  container.innerHTML = `<p class="text-xs text-gray-400 text-center py-4">Carregando...</p>`;

  let query = sb.from('profiles').select('id,nome,telefone,role,criado_em,is_registrado').order('criado_em', { ascending: false }).limit(200);
  if (termo) query = query.or(`nome.ilike.%${termo}%,telefone.ilike.%${termo}%`);

  const { data, error } = await query;
  if (error) {
    container.innerHTML = `<p class="text-xs text-red-500 text-center py-4">Erro ao carregar usuários: ${error.message}</p>`;
    return;
  }

  if (!data || !data.length) {
    container.innerHTML = `<p class="text-xs text-gray-400 text-center py-4">Nenhum usuário encontrado.</p>`;
    return;
  }

  const optionRows = data.map((u) => {
    const telefone = u.telefone ? ` • ${formatPhoneForDisplay(u.telefone)}` : '';
    const tipo = u.is_registrado ? 'conta' : 'avulso';
    return `<option value="${u.id}">${u.nome || 'Sem nome'}${telefone} • ${u.role} • ${tipo}</option>`;
  }).join('');
  sourceSelect.innerHTML = `<option value="">Perfil de origem (será incorporado)</option>${optionRows}`;
  targetSelect.innerHTML = `<option value="">Perfil de destino (será mantido)</option>${optionRows}`;

  container.innerHTML = data
    .map((u) => {
      const roleBadge = u.role === 'admin'
        ? 'bg-purple-100 text-purple-700'
        : u.role === 'funcionario' || u.role === 'atendente'
          ? 'bg-blue-100 text-blue-700'
          : 'bg-gray-100 text-gray-700';
      const podePromover = u.role === 'cliente';
      const tipoConta = u.is_registrado ? 'Conta com login' : 'Perfil avulso';
      return `
      <div class="bg-white rounded-lg border border-gray-200 p-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <p class="text-sm font-semibold">${u.nome || 'Sem nome'}</p>
            <p class="text-xs text-gray-500">${u.telefone || 'Sem telefone'}</p>
            <p class="text-[11px] text-gray-400 mt-0.5">${tipoConta}</p>
          </div>
          <span class="text-[11px] px-2 py-1 rounded-full font-semibold ${roleBadge}">${u.role}</span>
        </div>
        ${podePromover ? `
          <button data-promover-id="${u.id}" class="btn-tap mt-2 w-full py-2 rounded-lg border border-brand-300 text-brand-700 text-xs font-semibold">
            Promover para funcionário
          </button>
        ` : ''}
      </div>`;
    })
    .join('');

  container.querySelectorAll('[data-promover-id]').forEach((btn) => {
    btn.addEventListener('click', () => promoverClienteParaFuncionario(btn.dataset.promoverId));
  });
}

// ---------------------------------------------------------------------
// 10. LIGAÇÃO DOS EVENTOS (INICIALIZAÇÃO)
// ---------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', async () => {
  refreshIcons();
  loadCarrinhoPublico();

  const pdvTelefoneInput = document.getElementById('pdv-telefone');
  if (pdvTelefoneInput && !pdvTelefoneInput.value) {
    pdvTelefoneInput.value = formatPhoneInputAdaptive(DEFAULT_PHONE_PREFIX);
  }

  const carrinhoTelefoneInput = document.getElementById('carrinho-cliente-telefone');
  if (carrinhoTelefoneInput && !carrinhoTelefoneInput.value) {
    carrinhoTelefoneInput.value = formatPhoneInputAdaptive(DEFAULT_PHONE_PREFIX);
  }

  if (carrinhoTelefoneInput) {
    carrinhoTelefoneInput.addEventListener('input', (e) => {
      e.target.value = formatPhoneInputAdaptive(e.target.value);
    });
  }

  const signupTelefoneInput = document.getElementById('signup-telefone');
  if (signupTelefoneInput) {
    signupTelefoneInput.addEventListener('input', (e) => {
      e.target.value = formatPhoneInputAdaptive(e.target.value);
    });
  }

  const carrinhoCepInput = document.getElementById('carrinho-cliente-cep');
  if (carrinhoCepInput) {
    carrinhoCepInput.addEventListener('input', (e) => {
      const digits = onlyDigits(e.target.value);
      e.target.value = digits;
      if (digits.length < 8) {
        delete e.target.dataset.lastResolvedCep;
        return;
      }
      preencherEnderecoPublicoPorCep(digits);
    });
    carrinhoCepInput.addEventListener('blur', (e) => {
      const digits = onlyDigits(e.target.value);
      if (digits.length === 8) preencherEnderecoPublicoPorCep(digits);
    });
  }

  const pdvCepInput = document.getElementById('pdv-cep');
  if (pdvCepInput) {
    pdvCepInput.addEventListener('input', (e) => {
      const digits = onlyDigits(e.target.value);
      e.target.value = digits;
      if (digits.length === 8) {
        buscarCep();
      }
    });
  }

  const accountCepInput = document.getElementById('account-cep');
  if (accountCepInput) {
    accountCepInput.addEventListener('input', async (e) => {
      const digits = onlyDigits(e.target.value);
      e.target.value = digits;
      if (digits.length === 8) {
        try {
          const data = await consultarCepViaCep(digits);
          if (data) {
            const endInput = document.getElementById('account-endereco');
            const bairroInput = document.getElementById('account-bairro');
            if (endInput && data.logradouro) endInput.value = data.logradouro;
            if (bairroInput && data.bairro) bairroInput.value = data.bairro;
            showToast('Endereço preenchido pelo CEP.', 'success');
          }
        } catch (err) {
          console.error(err);
        }
      }
    });
  }

  const pdvTaxaManualInput = document.getElementById('pdv-taxa-manual');
  pdvTaxaManualInput.addEventListener('blur', () => {
    const n = parseCurrencyInputToNumber(pdvTaxaManualInput.value);
    if (!Number.isNaN(n)) pdvTaxaManualInput.value = formatNumberToCurrencyInput(n);
    atualizarTotaisPdv();
  });

  const pdvTelefoneDropdown = document.getElementById('pdv-telefone-dropdown');
  document.addEventListener('click', (e) => {
    if (!pdvTelefoneDropdown.contains(e.target) && e.target.id !== 'pdv-telefone') {
      pdvTelefoneDropdown.classList.add('hidden');
    }
  });

  // Navegação principal
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  document.querySelectorAll('.sub-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchSubTab(btn.dataset.subtab));
  });
  document.querySelectorAll('.config-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchConfigTab(btn.dataset.configtab));
  });
  document.querySelectorAll('.cozinha-filtro-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.cozinhaFiltro = btn.dataset.cozinhaFiltro;
      loadPedidosAtivos();
    });
  });
  document.getElementById('btn-goto-login').addEventListener('click', () => {
    switchTab('login');
  });

  document.getElementById('auth-tab-login').addEventListener('click', () => switchAuthTab('login'));
  document.getElementById('auth-tab-signup').addEventListener('click', () => switchAuthTab('signup'));
  document.getElementById('btn-open-signup').addEventListener('click', () => switchAuthTab('signup'));
  document.getElementById('btn-back-login').addEventListener('click', () => switchAuthTab('login'));

  const cardapioSearch = document.getElementById('cardapio-search');
  const cardapioClear = document.getElementById('btn-cardapio-limpar-busca');
  if (cardapioSearch) {
    cardapioSearch.addEventListener('input', (e) => {
      state.cardapioBusca = e.target.value || '';
      renderCardapioLista(state.produtos.filter((p) => p.ativo));
    });
  }
  if (cardapioClear) {
    cardapioClear.addEventListener('click', () => {
      state.cardapioBusca = '';
      if (cardapioSearch) cardapioSearch.value = '';
      renderCardapioLista(state.produtos.filter((p) => p.ativo));
    });
  }

  // Header account menu
  const headerBtn = document.getElementById('header-account-btn');
  const headerDropdown = document.getElementById('header-dropdown');
  headerBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    headerDropdown.classList.toggle('hidden');
  });
  document.getElementById('menu-go-login').addEventListener('click', () => {
    switchTab('login');
    headerDropdown.classList.add('hidden');
  });
  document.getElementById('menu-go-painel').addEventListener('click', () => {
    switchTab('painel');
    headerDropdown.classList.add('hidden');
  });
  document.getElementById('menu-logout').addEventListener('click', () => {
    handleLogout();
    headerDropdown.classList.add('hidden');
  });
  document.addEventListener('click', (e) => {
    if (!headerDropdown.contains(e.target) && !headerBtn.contains(e.target)) {
      headerDropdown.classList.add('hidden');
    }
  });

  // Auth
  document.getElementById('form-login').addEventListener('submit', handleLogin);
  document.getElementById('form-signup').addEventListener('submit', handleSignup);
  document.getElementById('form-account').addEventListener('submit', handleSalvarMinhaConta);
  document.getElementById('btn-logout').addEventListener('click', handleLogout);
  sb.auth.onAuthStateChange(async () => {
    await refreshProfile();
    updateAuthUI();
  });

  // PDV
  document.getElementById('pdv-telefone').addEventListener('input', (e) => {
    e.target.value = formatPhoneInputAdaptive(e.target.value);
    const telefone = onlyDigits(e.target.value);
    buscarClientePorTelefone(telefone);
    buscarSugestoesTelefone(telefone);
  });
  document.getElementById('pdv-telefone').addEventListener('focus', (e) => {
    buscarSugestoesTelefone(onlyDigits(e.target.value));
  });
  document.getElementById('btn-buscar-cep').addEventListener('click', buscarCep);
  document.querySelectorAll('.tipo-entrega-btn').forEach((btn) => {
    btn.addEventListener('click', () => selecionarTipoEntrega(btn.dataset.tipoEntrega));
  });
  document.querySelectorAll('.pagamento-btn').forEach((btn) => {
    btn.addEventListener('click', () => selecionarPagamento(btn.dataset.pagamento));
  });
  document.getElementById('pdv-taxa-manual').addEventListener('input', atualizarTotaisPdv);
  document.getElementById('btn-finalizar-pedido').addEventListener('click', finalizarPedido);
  document.getElementById('btn-imprimir-cupom').addEventListener('click', () => {
    const conteudo = document.getElementById('cupom-conteudo').textContent || '';
    abrirImpressaoCupom(conteudo);
  });

  // Carrinho público
  document.querySelectorAll('.carrinho-tipo-entrega-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.carrinhoPublicoTipoEntrega = btn.dataset.carrinhoTipoEntrega;
      renderCarrinhoPublico();
    });
  });

  document.getElementById('btn-carrinho-limpar').addEventListener('click', () => {
    state.carrinhoPublico = [];
    persistCarrinhoPublico();
    renderCarrinhoPublico();
    showToast('Carrinho limpo.', 'info');
  });
  document.getElementById('btn-enviar-whatsapp').addEventListener('click', enviarCarrinhoWhatsApp);

  // Contato
  const modalContato = document.getElementById('modal-contato');
  const btnAbrirContato = document.getElementById('btn-abrir-contato');
  const btnContatoWhats = document.getElementById('btn-contato-whatsapp');
  btnAbrirContato.addEventListener('click', () => {
    modalContato.classList.remove('hidden');
  });
  document.querySelectorAll('[data-close-modal-contato]').forEach((el) => {
    el.addEventListener('click', () => modalContato.classList.add('hidden'));
  });
  btnContatoWhats.addEventListener('click', () => {
    if (!WHATSAPP_DESTINO) {
      showToast('Configure WHATSAPP_DESTINO em config.js.', 'error');
      return;
    }
    const nome = document.getElementById('contato-nome').value.trim();
    const mensagem = document.getElementById('contato-mensagem').value.trim();
    const linhas = ['Olá! Gostaria de falar com a loja.'];
    if (nome) linhas.push(`Nome: ${nome}`);
    if (mensagem) linhas.push(`Mensagem: ${mensagem}`);
    window.open(`https://wa.me/${WHATSAPP_DESTINO}?text=${encodeURIComponent(linhas.join('\n'))}`, '_blank');
    modalContato.classList.add('hidden');
  });

  // Modal adicionais
  document.querySelectorAll('.modal-tamanho-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.modal.tamanho = btn.dataset.tamanho;
      document.querySelectorAll('.modal-tamanho-btn').forEach((b) => {
        const active = b.dataset.tamanho === state.modal.tamanho;
        b.classList.toggle('bg-brand-600', active);
        b.classList.toggle('text-white', active);
        b.classList.toggle('border-brand-600', active);
        b.classList.toggle('border-gray-300', !active);
      });
    });
  });
  document.getElementById('modal-qtd-menos').addEventListener('click', () => {
    state.modal.quantidade = Math.max(1, state.modal.quantidade - 1);
    document.getElementById('modal-qtd-valor').textContent = state.modal.quantidade;
  });
  document.getElementById('modal-qtd-mais').addEventListener('click', () => {
    state.modal.quantidade += 1;
    document.getElementById('modal-qtd-valor').textContent = state.modal.quantidade;
  });
  document.getElementById('btn-confirmar-item').addEventListener('click', confirmarAdicaoItem);
  document.querySelectorAll('[data-close-modal]').forEach((el) => {
    el.addEventListener('click', closeModals);
  });

  // Config forms
  document.getElementById('form-novo-produto').addEventListener('submit', handleNovoProduto);
  document.getElementById('form-novo-adicional').addEventListener('submit', handleNovoAdicional);
  document.getElementById('usuarios-busca').addEventListener('input', debounce(loadConfigUsuarios, 250));
  document.getElementById('btn-merge-profiles').addEventListener('click', mesclarPerfis);

  document.getElementById('account-telefone').addEventListener('input', (e) => {
    e.target.value = formatPhoneInputAdaptive(e.target.value);
  });

  // Estado inicial
  await refreshProfile();
  updateAuthUI();
  switchAuthTab('login');
  switchTab('cardapio');
  renderCarrinhoPublico();
});
