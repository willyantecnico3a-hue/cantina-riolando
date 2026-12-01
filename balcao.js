/* =========================================================
   balcao.js
   Sistema de Balcão - Cantina Riolando

   Recursos:
   - Mostra pedidos em aberto
   - Atualização em tempo real
   - Botão para arquivar pedido da fila
   - Botão para arquivar todos os pedidos aguardando pagamento
   - Pedido arquivado não aparece mais no balcão
   - Pedido arquivado não é apagado do banco
========================================================= */

let canalPedidosBalcao = null;
let timerAtualizacaoBalcao = null;
let intervaloAtualizacaoBalcao = null;
let pedidosBalcaoCarregados = [];
let filtroPedidosBalcao = "todos";
let ordemPedidosBalcao = "recentes";

document.addEventListener("DOMContentLoaded", iniciarBalcao);

async function iniciarBalcao() {
  if (!(await window.exigirAdministrador())) return;
  const banco = obterBanco();

  if (!banco) {
    mostrarErroBalcao("Erro: conexão com o Supabase não encontrada. Verifique config.js e supabaseClient.js.");
    return;
  }

  const area = document.getElementById("pedidosBalcao");

  if (!area) {
    alert("Erro: não encontrei a área #pedidosBalcao no arquivo balcao.html.");
    return;
  }

  await cancelarPedidosExpirados();
  await carregarPedidos();
  iniciarAtualizacaoPeriodicaBalcao();
  ouvirPedidosTempoReal();
}

function obterBanco() {
  if (typeof window !== "undefined" && window.db) {
    return window.db;
  }

  if (typeof db !== "undefined") {
    return db;
  }

  return null;
}

async function cancelarPedidosExpirados() {
  try {
    await fetch("/api/cancelar-pedidos-expirados", {
      method: "POST"
    });
  } catch (erro) {
    console.warn("Não foi possível chamar cancelar-pedidos-expirados:", erro);
  }
}

async function carregarPedidos() {
  const banco = obterBanco();
  const area = document.getElementById("pedidosBalcao");

  if (!area) return;

  if (!banco) {
    mostrarErroBalcao("Erro: Supabase não conectado.");
    return;
  }

  const { data, error } = await banco
    .from("pedidos")
    .select("*, itens_pedido(*)")
    .in("status", ["aguardando_pagamento", "pago", "em_preparo", "pronto"])
    .or("arquivado.is.false,arquivado.is.null")
    .order("created_at", { ascending: true });

  if (error) {
    console.error("Erro ao carregar pedidos:", error);
    area.innerHTML = `
      <p class="erro">
        Erro ao carregar pedidos: ${htmlSeguro(error.message)}
      </p>
      <p>
        Se o erro mencionar a coluna <strong>arquivado</strong>, execute o SQL
        <strong>sql_arquivar_pedidos.sql</strong> no Supabase.
      </p>
    `;
    return;
  }

  const pedidos = data || [];
  await sincronizarPedidosComPixAprovado(banco, pedidos);
  pedidosBalcaoCarregados = pedidos;
  renderizarPedidos();
}

// Recupera pedidos aprovados pelo gateway caso uma notificação tenha atualizado
// somente o status do pagamento. Assim o estado operacional não fica preso em
// "Aguardando pagamento" no balcão.
async function sincronizarPedidosComPixAprovado(banco, pedidos) {
  const pendentesDeSincronizacao = pedidos.filter((pedido) =>
    pedido.status_pagamento === "approved" && pedido.status === "aguardando_pagamento"
  );

  await Promise.all(pendentesDeSincronizacao.map(async (pedido) => {
    const { error } = await banco
      .from("pedidos")
      .update({ status: "pago" })
      .eq("id", pedido.id);

    if (error) {
      console.error("Erro ao sincronizar pagamento aprovado:", error);
      return;
    }

    pedido.status = "pago";
  }));
}

function renderizarPedidos() {
  const area = document.getElementById("pedidosBalcao");
  if (!area) return;

  const pedidos = pedidosBalcaoCarregados || [];
  const pedidosVisiveis = obterPedidosVisiveis(pedidos);
  const aguardandoPagamento = contarPedidosAguardandoPagamento(pedidos);

  area.innerHTML = "";

  const painel = document.createElement("div");
  painel.className = "painel-acoes-balcao";
  painel.innerHTML = `
    <div class="resumo-fila-balcao">
      <strong>Fila do balcão</strong>
      <p>Pedidos arquivados somem da fila, mas continuam salvos no banco.</p>
      <div class="contador-aguardando" role="status" aria-live="polite" aria-atomic="true">
        <span>Pedidos aguardando pagamento</span>
        <strong>${aguardandoPagamento}</strong>
      </div>
    </div>

    <div class="acoes-painel-balcao">
      <div class="filtros-pedidos-balcao" role="group" aria-label="Filtrar pedidos">
        <button class="btn filtro-pedido ${filtroPedidosBalcao === "todos" ? "ativo" : ""}" aria-pressed="${filtroPedidosBalcao === "todos"}" onclick="filtrarPedidosBalcao('todos')">Todos</button>
        <button class="btn filtro-pedido ${filtroPedidosBalcao === "aguardando" ? "ativo" : ""}" aria-pressed="${filtroPedidosBalcao === "aguardando"}" onclick="filtrarPedidosBalcao('aguardando')">Aguardando pagamento</button>
        <button class="btn filtro-pedido ${filtroPedidosBalcao === "pagos" ? "ativo" : ""}" aria-pressed="${filtroPedidosBalcao === "pagos"}" onclick="filtrarPedidosBalcao('pagos')">Pagamentos efetuados</button>
      </div>
      <button class="btn ordenar-pedidos" onclick="alternarOrdemPedidosBalcao()" aria-label="Alternar ordem dos pedidos">
        ${ordemPedidosBalcao === "recentes" ? "Mais recentes primeiro" : "Mais antigos primeiro"}
      </button>
      <button class="btn" onclick="carregarPedidos()">Atualizar fila</button>
      <button class="btn alerta-secundario" onclick="arquivarPedidosAguardandoPagamento()">
        Arquivar aguardando Pix
      </button>
    </div>
  `;
  area.appendChild(painel);

  if (pedidosVisiveis.length === 0) {
    const vazio = document.createElement("p");
    vazio.className = "fila-vazia";
    vazio.textContent = filtroPedidosBalcao === "aguardando"
      ? "Nenhum pedido aguardando pagamento."
      : filtroPedidosBalcao === "pagos"
        ? "Nenhum pedido com pagamento efetuado."
        : "Nenhum pedido aberto no momento.";
    area.appendChild(vazio);
    return;
  }

  pedidosVisiveis.forEach((pedido) => {
    const itens = montarListaItens(pedido);
    const statusEfetivo = obterStatusEfetivo(pedido);
    const statusTexto = formatarStatus(statusEfetivo);
    const pagamentoTexto = formatarStatusPagamento(pedido);
    const criadoEm = formatarDataHora(pedido.created_at);

    const div = document.createElement("div");
    div.className = `pedido status-${htmlSeguro(statusEfetivo)}`;

    div.innerHTML = `
      <h2>Pedido nº ${htmlSeguro(pedido.numero_pedido)}</h2>

      <p><strong>Cliente:</strong> ${htmlSeguro(pedido.cliente_nome)}</p>
      <p><strong>E-mail:</strong> ${htmlSeguro(pedido.cliente_email || "")}</p>
      <p><strong>Horário:</strong> ${criadoEm}</p>
      <p><strong>Status:</strong> <span class="status">${statusTexto}</span></p>
      <p><strong>Pagamento:</strong> <span class="status-pagamento">${pagamentoTexto}</span></p>
      <p><strong>Total:</strong> ${formatarMoeda(pedido.total)}</p>
      <p><strong>Itens:</strong><br>${itens}</p>

      <div class="acoes-pedido">
        ${montarBotoesPedido(pedido, statusEfetivo)}
        <button class="btn arquivar" onclick="arquivarPedido('${pedido.id}')">
          Arquivar da fila
        </button>
      </div>
    `;

    area.appendChild(div);
  });
}

function obterPedidosVisiveis(pedidos) {
  const pedidosFiltrados = pedidos.filter((pedido) => {
    if (filtroPedidosBalcao === "aguardando") {
      return obterStatusEfetivo(pedido) === "aguardando_pagamento";
    }

    if (filtroPedidosBalcao === "pagos") {
      return pedido.status_pagamento === "approved" ||
        ["pago", "em_preparo", "pronto", "entregue"].includes(pedido.status);
    }

    return true;
  });

  return pedidosFiltrados.sort((pedidoA, pedidoB) => {
    const dataA = Date.parse(pedidoA.created_at);
    const dataB = Date.parse(pedidoB.created_at);
    const timestampA = Number.isNaN(dataA) ? 0 : dataA;
    const timestampB = Number.isNaN(dataB) ? 0 : dataB;

    return ordemPedidosBalcao === "recentes"
      ? timestampB - timestampA
      : timestampA - timestampB;
  });
}

function contarPedidosAguardandoPagamento(pedidos) {
  return pedidos.filter((pedido) =>
    obterStatusEfetivo(pedido) === "aguardando_pagamento"
  ).length;
}

function filtrarPedidosBalcao(filtro) {
  if (!["todos", "aguardando", "pagos"].includes(filtro)) {
    console.error("Filtro de pedidos inválido:", filtro);
    return;
  }

  filtroPedidosBalcao = filtro;
  renderizarPedidos();
}

function alternarOrdemPedidosBalcao() {
  ordemPedidosBalcao = ordemPedidosBalcao === "recentes" ? "antigos" : "recentes";
  renderizarPedidos();
}

function montarListaItens(pedido) {
  if (!pedido.itens_pedido || pedido.itens_pedido.length === 0) {
    return "Nenhum item encontrado.";
  }

  return pedido.itens_pedido
    .map((item) => {
      const quantidade = Number(item.quantidade || 0);
      const nome = htmlSeguro(item.produto_nome || "Produto");
      return `${quantidade}x ${nome}`;
    })
    .join("<br>");
}

function montarBotoesPedido(pedido, statusEfetivo) {
  const id = htmlSeguro(pedido.id);
  const status = statusEfetivo || obterStatusEfetivo(pedido);

  if (status === "aguardando_pagamento") {
    return `
      <button class="btn" disabled>Aguardando Pix</button>
    `;
  }

  if (status === "pago") {
    return `
      <button class="btn principal" onclick="alterarStatus('${id}', 'em_preparo')">
        Iniciar preparo
      </button>
    `;
  }

  if (status === "em_preparo") {
    return `
      <button class="btn principal" onclick="alterarStatus('${id}', 'pronto')">
        Marcar como pronto
      </button>
    `;
  }

  if (status === "pronto") {
    return `
      <button class="btn alerta" onclick="entregarPedido('${id}')">
        Entregue / Baixar estoque
      </button>
    `;
  }

  return "";
}

async function alterarStatus(id, status) {
  const banco = obterBanco();

  if (!banco) {
    alert("Erro: Supabase não conectado.");
    return;
  }

  const statusPermitidos = [
    "aguardando_pagamento",
    "pago",
    "em_preparo",
    "pronto",
    "entregue"
  ];

  if (!statusPermitidos.includes(status)) {
    alert("Status inválido.");
    return;
  }

  const { error } = await banco
    .from("pedidos")
    .update({ status })
    .eq("id", id);

  if (error) {
    console.error("Erro ao atualizar status:", error);
    alert("Erro ao atualizar pedido: " + error.message);
    return;
  }

  await carregarPedidos();
}

async function arquivarPedido(id) {
  const banco = obterBanco();

  if (!banco) {
    alert("Erro: Supabase não conectado.");
    return;
  }

  const confirmar = confirm(
    "Arquivar este pedido da fila?\n\n" +
    "Ele não será apagado. Apenas deixará de aparecer no balcão."
  );

  if (!confirmar) return;

  const { error } = await banco
    .from("pedidos")
    .update({
      arquivado: true,
      arquivado_em: new Date().toISOString()
    })
    .eq("id", id);

  if (error) {
    console.error("Erro ao arquivar pedido:", error);
    alert("Erro ao arquivar pedido: " + error.message);
    return;
  }

  await carregarPedidos();
}

async function arquivarPedidosAguardandoPagamento() {
  const banco = obterBanco();

  if (!banco) {
    alert("Erro: Supabase não conectado.");
    return;
  }

  const confirmar = confirm(
    "Arquivar todos os pedidos que ainda estão aguardando Pix?\n\n" +
    "Use esta opção para limpar pedidos abandonados da fila."
  );

  if (!confirmar) return;

  const { error } = await banco
    .from("pedidos")
    .update({
      arquivado: true,
      arquivado_em: new Date().toISOString()
    })
    .eq("status", "aguardando_pagamento")
    .or("arquivado.is.false,arquivado.is.null");

  if (error) {
    console.error("Erro ao arquivar pedidos:", error);
    alert("Erro ao arquivar pedidos: " + error.message);
    return;
  }

  await carregarPedidos();
}

async function entregarPedido(id) {
  const banco = obterBanco();

  if (!banco) {
    alert("Erro: Supabase não conectado.");
    return;
  }

  const confirmar = confirm("Confirmar que este pedido foi entregue e baixar o estoque?");
  if (!confirmar) return;

  const { data: pedido, error: erroPedido } = await banco
    .from("pedidos")
    .select("id, status, numero_pedido")
    .eq("id", id)
    .single();

  if (erroPedido || !pedido) {
    console.error("Erro ao buscar pedido:", erroPedido);
    alert("Erro ao buscar pedido.");
    return;
  }

  if (pedido.status === "entregue") {
    alert("Este pedido já foi entregue.");
    await carregarPedidos();
    return;
  }

  if (pedido.status !== "pronto") {
    alert("O pedido precisa estar com status PRONTO antes de ser entregue.");
    await carregarPedidos();
    return;
  }

  const { data: itens, error: erroItens } = await banco
    .from("itens_pedido")
    .select("*")
    .eq("pedido_id", id);

  if (erroItens) {
    console.error("Erro ao buscar itens:", erroItens);
    alert("Erro ao buscar itens do pedido: " + erroItens.message);
    return;
  }

  if (!itens || itens.length === 0) {
    alert("Este pedido não possui itens cadastrados.");
    return;
  }

  const produtosParaAtualizar = [];

  for (const item of itens) {
    const { data: produto, error: erroProduto } = await banco
      .from("produtos")
      .select("id, nome, estoque")
      .eq("id", item.produto_id)
      .single();

    if (erroProduto || !produto) {
      console.error("Erro ao buscar produto:", erroProduto);
      alert(`Erro ao buscar produto do item: ${item.produto_nome}`);
      return;
    }

    const estoqueAtual = Number(produto.estoque || 0);
    const quantidadeVendida = Number(item.quantidade || 0);
    const novoEstoque = estoqueAtual - quantidadeVendida;

    if (novoEstoque < 0) {
      alert(
        `Estoque insuficiente para "${produto.nome}".\n` +
        `Estoque atual: ${estoqueAtual}\n` +
        `Quantidade do pedido: ${quantidadeVendida}`
      );
      return;
    }

    produtosParaAtualizar.push({
      id: produto.id,
      nome: produto.nome,
      novoEstoque
    });
  }

  for (const produto of produtosParaAtualizar) {
    const { error: erroAtualizarEstoque } = await banco
      .from("produtos")
      .update({ estoque: produto.novoEstoque })
      .eq("id", produto.id);

    if (erroAtualizarEstoque) {
      console.error("Erro ao atualizar estoque:", erroAtualizarEstoque);
      alert(`Erro ao atualizar estoque do produto "${produto.nome}".`);
      return;
    }
  }

  const { error: erroBaixarPedido } = await banco
    .from("pedidos")
    .update({
      status: "entregue",
      entregue_em: new Date().toISOString(),
      arquivado: true,
      arquivado_em: new Date().toISOString()
    })
    .eq("id", id);

  if (erroBaixarPedido) {
    console.error("Erro ao baixar pedido:", erroBaixarPedido);
    alert(
      "Estoque baixado, mas houve erro ao marcar pedido como entregue: " +
      erroBaixarPedido.message
    );
    return;
  }

  alert(`Pedido nº ${pedido.numero_pedido} entregue com sucesso!`);
  await carregarPedidos();
}

function ouvirPedidosTempoReal() {
  const banco = obterBanco();

  if (!banco || !banco.channel) {
    console.warn("Realtime não disponível nesta conexão do Supabase.");
    return;
  }

  if (canalPedidosBalcao) {
    try {
      banco.removeChannel(canalPedidosBalcao);
    } catch (e) {
      console.warn("Não foi possível remover canal anterior:", e);
    }
  }

  canalPedidosBalcao = banco
    .channel("pedidos-balcao")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "pedidos" },
      atualizarPedidosComDelay
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "itens_pedido" },
      atualizarPedidosComDelay
    )
    .subscribe((status) => {
      console.log("Realtime balcão:", status);
    });
}

function iniciarAtualizacaoPeriodicaBalcao() {
  if (intervaloAtualizacaoBalcao) return;

  intervaloAtualizacaoBalcao = window.setInterval(function () {
    if (document.visibilityState !== "visible") return;
    carregarPedidos().catch(function (erro) {
      console.error("Erro na atualização periódica da fila:", erro);
    });
  }, 30000);
}

function atualizarPedidosComDelay() {
  clearTimeout(timerAtualizacaoBalcao);

  timerAtualizacaoBalcao = setTimeout(async () => {
    await cancelarPedidosExpirados();
    await carregarPedidos();
  }, 400);
}

function formatarStatus(status) {
  const nomes = {
    aguardando_pagamento: "Aguardando pagamento",
    pago: "Pagamento efetuado",
    em_preparo: "Em preparo",
    pronto: "Pronto para retirada",
    entregue: "Entregue",
    expirado: "Expirado"
  };

  return nomes[status] || htmlSeguro(status);
}

// A aprovação do Pix é a fonte de verdade para liberar o pedido. Isso também
// protege a tela caso uma notificação do Mercado Pago atualize primeiro
// `status_pagamento` e o campo operacional `status` chegue logo depois.
function obterStatusEfetivo(pedido) {
  if (pedido?.status_pagamento === "approved") return "pago";
  return pedido?.status || "aguardando_pagamento";
}

function formatarStatusPagamento(pedido) {
  if (pedido.status === "pago" || pedido.status_pagamento === "approved") {
    return "Pagamento efetuado";
  }

  if (pedido.status_pagamento === "pending" || pedido.status === "aguardando_pagamento") {
    return "Aguardando Pix";
  }

  if (pedido.status_pagamento === "expired" || pedido.status === "expirado") {
    return "Pix expirado";
  }

  if (pedido.status_pagamento === "rejected") {
    return "Pagamento rejeitado";
  }

  return htmlSeguro(pedido.status_pagamento || "Nao informado");
}

function formatarMoeda(valor) {
  if (typeof window !== "undefined" && typeof window.moeda === "function") {
    return window.moeda(valor);
  }

  return Number(valor || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL"
  });
}

function formatarDataHora(valor) {
  if (!valor) return "Não informado";

  const data = new Date(valor);

  if (Number.isNaN(data.getTime())) {
    return "Data inválida";
  }

  return data.toLocaleString("pt-BR", {
    dateStyle: "short",
    timeStyle: "medium"
  });
}

function htmlSeguro(valor) {
  return String(valor ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function mostrarErroBalcao(mensagem) {
  const area = document.getElementById("pedidosBalcao");

  if (area) {
    area.innerHTML = `<p class="erro">${htmlSeguro(mensagem)}</p>`;
  } else {
    alert(mensagem);
  }
}

window.carregarPedidos = carregarPedidos;
window.filtrarPedidosBalcao = filtrarPedidosBalcao;
window.alternarOrdemPedidosBalcao = alternarOrdemPedidosBalcao;
window.alterarStatus = alterarStatus;
window.entregarPedido = entregarPedido;
window.arquivarPedido = arquivarPedido;
window.arquivarPedidosAguardandoPagamento = arquivarPedidosAguardandoPagamento;
