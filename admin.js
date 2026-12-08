let produtoEmEdicaoId = null;

document.addEventListener("DOMContentLoaded", async () => {
  if (!(await window.exigirAdministrador())) return;
  mostrarAbaAdmin("produtos");
  await carregarConfiguracao();
  await carregarProdutosAdmin();
  await carregarRelatorios();
  await carregarPedidosArquivados();
  await carregarCarteiraAdmin();
});

function moeda(valor) {
  return Number(valor || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL"
  });
}

function normalizarTexto(valor) {
  return String(valor || "").trim();
}

function escaparTextoAdmin(valor) {
  return String(valor ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function mostrarAbaAdmin(nomeAba) {
  document.querySelectorAll("[data-admin-section]").forEach((secao) => {
    secao.classList.toggle("ativa", secao.dataset.adminSection === nomeAba);
  });

  document.querySelectorAll(".admin-tab").forEach((botao) => {
    botao.classList.toggle("ativa", botao.dataset.adminTab === nomeAba);
  });
}

async function vincularAlunoCarteira() {
  const status = document.getElementById("statusCarteiraAdmin");
  status.textContent = "Vinculando conta...";
  const { data, error } = await db.rpc("wallet_admin_upsert_student", {
    p_student_name: document.getElementById("carteiraNomeAluno").value.trim(),
    p_email: document.getElementById("carteiraEmailAluno").value.trim(),
    p_ra: document.getElementById("carteiraRaAluno").value.trim()
  });
  if (error) {
    console.error("Erro ao vincular conta de créditos:", error);
    status.textContent = `Não foi possível vincular: ${error.message}`;
    return;
  }
  status.textContent = `Conta vinculada para ${data.student_name}.`;
  document.getElementById("carteiraNomeAluno").value = "";
  document.getElementById("carteiraEmailAluno").value = "";
  document.getElementById("carteiraRaAluno").value = "";
  await carregarCarteiraAdmin();
}

async function carregarCarteiraAdmin() {
  const contasEl = document.getElementById("listaContasCarteira");
  if (!contasEl) return;
  contasEl.innerHTML = "<p>Carregando contas...</p>";
  const [contas, movimentos, emails] = await Promise.all([
    db.rpc("wallet_admin_list_accounts"),
    db.rpc("wallet_admin_list_activity", { p_limit: 200 }),
    db.rpc("wallet_admin_list_email_queue", { p_limit: 200 })
  ]);
  const falha = [contas, movimentos, emails].find((item) => item.error);
  if (falha) {
    console.error("Erro ao carregar painel de carteira:", falha.error);
    contasEl.innerHTML = `<p class="erro">Não foi possível carregar: ${escaparTextoAdmin(falha.error.message)}</p>`;
    return;
  }
  contasEl.innerHTML = (contas.data || []).map((conta) => `
    <article class="pedido-arquivado">
      <div><h3>${escaparTextoAdmin(conta.student_name)}</h3>
        <p>${escaparTextoAdmin(conta.email)} · RA ${escaparTextoAdmin(conta.ra)}</p>
        <p><strong>Saldo:</strong> ${moeda(conta.balance)} · PIN ${conta.pin_configured ? "configurado" : "pendente"}</p>
        <p><strong>Status:</strong> ${conta.active ? "Ativa" : "Bloqueada"}</p></div>
      <button class="btn ${conta.active ? "alerta" : "principal"}" type="button"
        onclick="alternarContaCarteira('${conta.id}', ${!conta.active})">${conta.active ? "Bloquear" : "Ativar"}</button>
    </article>`).join("") || "<p>Nenhuma conta vinculada.</p>";
  document.getElementById("listaMovimentosCarteira").innerHTML = (movimentos.data || []).map((item) => {
    const compra = item.kind === "purchase";
    const estornavel = compra && Number(item.amount) < 0;
    return `<article class="pedido-arquivado"><div>
      <h3>${escaparTextoAdmin(item.student_name)} · ${escaparTextoAdmin(item.kind)}</h3>
      <p>${escaparTextoAdmin(item.email)} · RA ${escaparTextoAdmin(item.ra)}</p>
      <p>${escaparTextoAdmin(item.description || "")} · ${new Date(item.created_at).toLocaleString("pt-BR")}</p>
      <p><strong>${moeda(item.amount)}</strong> · saldo após: ${moeda(item.balance_after)}</p></div>
      ${estornavel ? `<button class="btn alerta" type="button" onclick="estornarCompraCarteira('${item.id}', ${Math.abs(Number(item.amount))})">Estornar</button>` : ""}
    </article>`;
  }).join("") || "<p>Nenhuma movimentação.</p>";
  document.getElementById("filaEmailsCarteira").innerHTML = (emails.data || []).map((job) => `
    <article class="pedido-arquivado"><div><h3>${escaparTextoAdmin(job.event_type)} · ${escaparTextoAdmin(job.status)}</h3>
      <p>${escaparTextoAdmin(job.student_name)} · ${escaparTextoAdmin(job.recipient)}</p>
      ${job.last_error ? `<p class="erro">${escaparTextoAdmin(job.last_error)}</p>` : ""}</div>
      ${job.status !== "sent" ? `<button class="btn" type="button" onclick="reenviarEmailCarteira('${job.id}')">Tentar novamente</button>` : ""}
    </article>`).join("") || "<p>Nenhuma notificação.</p>";
}

async function alternarContaCarteira(id, ativa) {
  const { error } = await db.rpc("wallet_admin_set_active", { p_account_id: id, p_active: ativa });
  if (error) {
    alert(`Não foi possível atualizar a conta: ${error.message}`);
    return;
  }
  await carregarCarteiraAdmin();
}

async function estornarCompraCarteira(id, amount) {
  const reason = prompt("Informe o motivo do estorno:");
  if (!reason?.trim()) return;
  if (!confirm(`Confirmar estorno de ${moeda(amount)}?`)) return;
  try {
    await chamarApiAdminCarteira({ action: "admin_refund", transaction_id: id, amount, reason: reason.trim() });
    await carregarCarteiraAdmin();
  } catch (error) {
    alert(error.message);
  }
}

async function reenviarEmailCarteira(id) {
  try {
    await chamarApiAdminCarteira({ action: "admin_retry_email", email_id: id });
    await carregarCarteiraAdmin();
  } catch (error) {
    alert(error.message);
  }
}

async function chamarApiAdminCarteira(payload) {
  const { data, error } = await db.auth.getSession();
  if (error || !data.session?.access_token) throw new Error("Sua sessão expirou. Entre novamente.");
  const response = await fetch("/api/wallet", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${data.session.access_token}`
    },
    body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.error || "A operação não foi concluída.");
  return result;
}

async function obterConfiguracaoAtual() {
  const { data, error } = await db
    .from("configuracoes")
    .select("*")
    .order("created_at", { ascending: true })
    .limit(1);

  if (error) throw error;
  return data && data.length > 0 ? data[0] : null;
}

async function carregarConfiguracao() {
  try {
    const config = await obterConfiguracaoAtual();
    if (!config) return;

    document.getElementById("pixChave").value = config.pix_chave || "";
    document.getElementById("pixNome").value = config.pix_nome || "";
    document.getElementById("pixCidade").value = config.pix_cidade || "";
    document.getElementById("statusTotem").textContent = config.totem_pausado
      ? "Totem pausado"
      : "Totem ativo";
  } catch (error) {
    alert("Erro ao carregar configurações: " + error.message);
  }
}

async function salvarConfig() {
  const pix_chave = normalizarTexto(document.getElementById("pixChave").value);
  const pix_nome = normalizarTexto(document.getElementById("pixNome").value);
  const pix_cidade = normalizarTexto(document.getElementById("pixCidade").value);

  try {
    const config = await obterConfiguracaoAtual();
    const payload = { pix_chave, pix_nome, pix_cidade };

    let error;
    if (config) {
      ({ error } = await db.from("configuracoes").update(payload).eq("id", config.id));
    } else {
      ({ error } = await db.from("configuracoes").insert([{ ...payload, totem_pausado: false }]));
    }

    if (error) throw error;

    await carregarConfiguracao();
    alert("Configurações salvas.");
  } catch (error) {
    alert("Erro ao salvar configurações: " + error.message);
  }
}

async function alternarTotem() {
  try {
    const config = await obterConfiguracaoAtual();
    if (!config) {
      alert("Configure o painel antes de alternar o totem.");
      return;
    }

    const { error } = await db
      .from("configuracoes")
      .update({ totem_pausado: !config.totem_pausado })
      .eq("id", config.id);

    if (error) throw error;

    await carregarConfiguracao();
  } catch (error) {
    alert("Erro ao alternar totem: " + error.message);
  }
}

async function salvarProduto() {
  const nome = normalizarTexto(document.getElementById("produtoNome").value);
  const categoria = normalizarTexto(document.getElementById("produtoCategoria").value);
  const preco = Number(document.getElementById("produtoPreco").value);
  const estoque = Number(document.getElementById("produtoEstoque").value);
  const imagem_url = normalizarTexto(document.getElementById("produtoImagem").value);

  if (!nome || Number.isNaN(preco) || Number.isNaN(estoque)) {
    alert("Preencha nome, preço e estoque corretamente.");
    return;
  }

  try {
    const payload = {
      nome,
      categoria,
      preco,
      estoque,
      imagem_url,
      ativo: true
    };

    let error;
    if (produtoEmEdicaoId) {
      ({ error } = await db.from("produtos").update(payload).eq("id", produtoEmEdicaoId));
    } else {
      ({ error } = await db.from("produtos").insert([payload]));
    }

    if (error) throw error;

    produtoEmEdicaoId = null;
    document.getElementById("produtoNome").value = "";
    document.getElementById("produtoCategoria").value = "";
    document.getElementById("produtoPreco").value = "";
    document.getElementById("produtoEstoque").value = "";
    document.getElementById("produtoImagem").value = "";

    await carregarProdutosAdmin();
    alert("Produto salvo.");
  } catch (error) {
    alert("Erro ao salvar produto: " + error.message);
  }
}

async function carregarProdutosAdmin() {
  try {
    const { data, error } = await db
      .from("produtos")
      .select("*")
      .order("ativo", { ascending: false })
      .order("categoria", { ascending: true })
      .order("nome", { ascending: true });

    if (error) throw error;

    const area = document.getElementById("listaProdutosAdmin");
    if (!data || data.length === 0) {
      area.innerHTML = "<p>Nenhum produto cadastrado.</p>";
      return;
    }

    area.innerHTML = data
      .map(
        produto => `
          <article class="item-admin">
            <div>
              <strong>${produto.nome}</strong>
              <p>${produto.categoria || "Geral"}</p>
              <p>${moeda(produto.preco)} • Estoque: ${produto.estoque}</p>
              <p>${produto.ativo ? "Ativo" : "Inativo"}</p>
            </div>
            <div class="acoes-admin">
              <button class="btn" onclick="editarProduto('${produto.id}')">Editar</button>
              <button class="btn" onclick="alternarAtivoProduto('${produto.id}', ${produto.ativo ? "false" : "true"})">${produto.ativo ? "Desativar" : "Ativar"}</button>
              <button class="btn alerta" onclick="excluirProduto('${produto.id}')">Excluir</button>
            </div>
          </article>
        `
      )
      .join("");
  } catch (error) {
    alert("Erro ao carregar produtos: " + error.message);
  }
}

async function editarProduto(id) {
  try {
    const { data, error } = await db.from("produtos").select("*").eq("id", id).single();
    if (error) throw error;

    produtoEmEdicaoId = id;
    document.getElementById("produtoNome").value = data.nome || "";
    document.getElementById("produtoCategoria").value = data.categoria || "";
    document.getElementById("produtoPreco").value = data.preco ?? "";
    document.getElementById("produtoEstoque").value = data.estoque ?? "";
    document.getElementById("produtoImagem").value = data.imagem_url || "";
  } catch (error) {
    alert("Erro ao abrir produto: " + error.message);
  }
}

async function alternarAtivoProduto(id, ativo) {
  try {
    const { error } = await db.from("produtos").update({ ativo }).eq("id", id);
    if (error) throw error;
    await carregarProdutosAdmin();
  } catch (error) {
    alert("Erro ao atualizar produto: " + error.message);
  }
}

async function excluirProduto(id) {
  if (!confirm("Tem certeza que deseja excluir este produto?")) return;

  try {
    const { error } = await db.from("produtos").delete().eq("id", id);
    if (error) throw error;
    if (produtoEmEdicaoId === id) produtoEmEdicaoId = null;
    await carregarProdutosAdmin();
  } catch (error) {
    alert("Erro ao excluir produto: " + error.message);
  }
}

function inicioPeriodo(periodo) {
  const agora = new Date();

  if (periodo === "dia") {
    agora.setHours(0, 0, 0, 0);
    return agora;
  }

  if (periodo === "semana") {
    agora.setDate(agora.getDate() - 7);
    return agora;
  }

  if (periodo === "mes") {
    agora.setDate(agora.getDate() - 30);
    return agora;
  }

  if (periodo === "ano") {
    agora.setDate(agora.getDate() - 365);
    return agora;
  }

  return agora;
}

async function carregarRelatorios() {
  const periodo = document.getElementById("periodoRelatorio").value;
  const turno = document.getElementById("turnoRelatorio").value;
  const dataInicial = inicioPeriodo(periodo).toISOString();

  try {
    let query = db
      .from("pedidos")
      .select("id, numero_pedido, cliente_nome, total, status, status_pagamento, turno, created_at")
      .gte("created_at", dataInicial)
      .order("created_at", { ascending: false });

    if (turno) {
      query = query.eq("turno", turno);
    }

    const { data, error } = await query;
    if (error) throw error;

    const pedidosConfirmados = (data || []).filter(pedidoFoiPago);
    const totalVendas = pedidosConfirmados.reduce((soma, pedido) => soma + Number(pedido.total || 0), 0);
    const statusResumo = pedidosConfirmados.reduce((resumo, pedido) => {
      resumo[pedido.status || "sem_status"] = (resumo[pedido.status || "sem_status"] || 0) + 1;
      return resumo;
    }, {});

    document.getElementById("relatorios").innerHTML = `
      <div class="resumo-relatorio">
        <p><strong>Pedidos pagos:</strong> ${pedidosConfirmados.length}</p>
        <p><strong>Lucro confirmado:</strong> ${moeda(totalVendas)}</p>
        <p><strong>Média por pedido pago:</strong> ${moeda(pedidosConfirmados.length ? totalVendas / pedidosConfirmados.length : 0)}</p>
        <p><strong>Status:</strong> ${Object.entries(statusResumo)
          .map(([status, quantidade]) => `${status}: ${quantidade}`)
          .join(" | ") || "Sem pedidos"}</p>
      </div>
      <div class="lista-relatorio">
        ${pedidosConfirmados
          .slice(0, 10)
          .map(
            pedido => `
              <article class="item-relatorio">
                <strong>Pedido ${escaparTextoAdmin(pedido.numero_pedido)}</strong>
                <p>${escaparTextoAdmin(pedido.cliente_nome)}</p>
                <p>${moeda(pedido.total)} • ${pedido.status || "sem status"} • ${pedido.turno || "sem turno"}</p>
              </article>
            `
          )
          .join("") || "<p>Nenhum pedido encontrado no período.</p>"}
      </div>
    `;
  } catch (error) {
    alert("Erro ao carregar relatórios: " + error.message);
  }
}

function pedidoFoiPago(pedido) {
  if (pedido?.status_pagamento === "approved") return true;
  return ["pago", "em_preparo", "pronto", "entregue"].includes(pedido?.status);
}

async function carregarPedidosArquivados() {
  const area = document.getElementById("listaPedidosArquivados");
  if (!area) return;

  area.innerHTML = "<p>Carregando vendas arquivadas...</p>";

  try {
    const { data, error } = await db
      .from("pedidos")
      .select("*, itens_pedido(*)")
      .eq("arquivado", true)
      .order("arquivado_em", { ascending: false })
      .order("created_at", { ascending: false });

    if (error) throw error;

    if (!data || data.length === 0) {
      area.innerHTML = '<p class="fila-vazia-admin">Nenhuma venda arquivada.</p>';
      return;
    }

    area.innerHTML = data.map((pedido) => {
      const itens = (pedido.itens_pedido || [])
        .map((item) => `${Number(item.quantidade || 0)}x ${escaparTextoAdmin(item.produto_nome || "Produto")}`)
        .join(" · ");
      const dataArquivamento = pedido.arquivado_em
        ? new Date(pedido.arquivado_em).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })
        : "Não informado";
      const numeroPedidoSeguro = escaparTextoAdmin(pedido.numero_pedido);

      return `
        <article class="pedido-arquivado">
          <div>
            <h3>Pedido nº ${numeroPedidoSeguro}</h3>
            <p><strong>Cliente:</strong> ${escaparTextoAdmin(pedido.cliente_nome || "Não informado")}</p>
            <p><strong>E-mail:</strong> ${escaparTextoAdmin(pedido.cliente_email || "Não informado")}</p>
            <p><strong>Pagamento:</strong> ${pedidoFoiPago(pedido) ? "Pagamento efetuado" : "Aguardando pagamento"}</p>
            <p><strong>Total:</strong> ${moeda(pedido.total)}</p>
            <p><strong>Arquivado em:</strong> ${dataArquivamento}</p>
            <p><strong>Itens:</strong> ${itens || "Nenhum item encontrado"}</p>
          </div>
          <div class="acoes-pedido-arquivado">
            <button class="btn principal" type="button" onclick="desarquivarPedido('${pedido.id}')">Desarquivar</button>
            <button class="btn alerta" type="button" onclick="excluirPedidoArquivado('${pedido.id}')">Excluir definitivamente</button>
          </div>
        </article>
      `;
    }).join("");
  } catch (error) {
    console.error("Erro ao carregar pedidos arquivados:", error);
    area.innerHTML = `<p class="erro">Não foi possível carregar as vendas arquivadas: ${error.message}</p>`;
  }
}

async function desarquivarPedido(id) {
  if (!confirm("Desarquivar este pedido e devolvê-lo à fila operacional?")) return;

  try {
    const { error } = await db
      .from("pedidos")
      .update({ arquivado: false, arquivado_em: null })
      .eq("id", id);

    if (error) throw error;
    await carregarPedidosArquivados();
    alert("Pedido desarquivado.");
  } catch (error) {
    console.error("Erro ao desarquivar pedido:", error);
    alert("Não foi possível desarquivar o pedido: " + error.message);
  }
}

async function excluirPedidoArquivado(id) {
  if (!confirm("Excluir definitivamente este pedido arquivado?\n\nEsta ação não pode ser desfeita e remove também os itens do pedido.")) return;

  try {
    const { error: erroItens } = await db
      .from("itens_pedido")
      .delete()
      .eq("pedido_id", id);
    if (erroItens) throw erroItens;

    const { error } = await db
      .from("pedidos")
      .delete()
      .eq("id", id);
    if (error) throw error;

    await carregarPedidosArquivados();
    await carregarRelatorios();
  } catch (error) {
    console.error("Erro ao excluir pedido arquivado:", error);
    alert("Não foi possível excluir o pedido: " + error.message);
  }
}

window.mostrarAbaAdmin = mostrarAbaAdmin;
window.carregarPedidosArquivados = carregarPedidosArquivados;
window.desarquivarPedido = desarquivarPedido;
window.excluirPedidoArquivado = excluirPedidoArquivado;
window.pedidoFoiPago = pedidoFoiPago;
window.carregarCarteiraAdmin = carregarCarteiraAdmin;
window.vincularAlunoCarteira = vincularAlunoCarteira;
window.alternarContaCarteira = alternarContaCarteira;
window.estornarCompraCarteira = estornarCompraCarteira;
window.reenviarEmailCarteira = reenviarEmailCarteira;
