let usuarioConta = null;
let atualizadorPedidos = null;
let atualizadorRecarga = null;

document.addEventListener("DOMContentLoaded", async function () {
  document.getElementById("botaoGoogle")?.addEventListener("click", entrarComGoogle);
  document.getElementById("botaoSair")?.addEventListener("click", sairDaConta);
  document.getElementById("botaoAtualizarPedidos")?.addEventListener("click", carregarMeusPedidos);
  document.getElementById("botaoAtualizarCarteira")?.addEventListener("click", carregarCarteira);
  document.getElementById("botaoRecargaCarteira")?.addEventListener("click", criarRecargaCarteira);
  document.getElementById("botaoSolicitarCodigoPin")?.addEventListener("click", solicitarCodigoPin);
  document.getElementById("formAlterarPin")?.addEventListener("submit", confirmarTrocaPin);

  const { data, error } = await db.auth.getSession();
  if (error) {
    console.error("Erro ao recuperar sessão do cliente:", error);
    return;
  }
  if (data?.session?.user) mostrarConta(data.session.user);

  db.auth.onAuthStateChange(function (_event, session) {
    if (session?.user) {
      mostrarConta(session.user);
    } else if (usuarioConta) {
      usuarioConta = null;
      pararAtualizacaoPedidos();
      document.getElementById("areaPedidos").hidden = true;
      document.getElementById("areaAutenticacao").hidden = false;
    }
  });
});

async function entrarComGoogle() {
  const mensagem = document.getElementById("mensagemConta");
  const botao = document.getElementById("botaoGoogle");
  botao.disabled = true;
  botao.textContent = "Abrindo Google...";
  mensagem.hidden = true;

  const { error } = await db.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: `${window.location.origin}${window.location.pathname}` }
  });

  if (error) {
    mensagem.textContent = "Não foi possível iniciar o acesso com Google. Tente novamente.";
    mensagem.hidden = false;
    botao.disabled = false;
    botao.innerHTML = "<span>G</span> Continuar com Google";
  }
}

function mostrarConta(usuario) {
  usuarioConta = usuario;
  const nome = usuario.user_metadata?.full_name || usuario.user_metadata?.name || usuario.email?.split("@")[0] || "Cliente";
  document.getElementById("areaAutenticacao").hidden = true;
  document.getElementById("areaPedidos").hidden = false;
  document.getElementById("nomeUsuario").textContent = nome;
  document.getElementById("emailUsuario").textContent = usuario.email || "";
  document.getElementById("avatarUsuario").textContent = nome.charAt(0).toUpperCase();
  carregarMeusPedidos();
  carregarCarteira();
  pararAtualizacaoPedidos();
  atualizadorPedidos = window.setInterval(carregarMeusPedidos, 15000);
}

async function carregarCarteira() {
  const status = document.getElementById("statusCarteira");
  const historico = document.getElementById("historicoCarteira");
  if (!usuarioConta?.email || !status || !historico) return;
  status.textContent = "Consultando sua conta...";
  historico.innerHTML = '<div class="conta-carregando">Carregando movimentações...</div>';

  const { data: conta, error: erroConta } = await db.rpc("wallet_my_account");
  if (erroConta) {
    console.error("Erro ao consultar carteira:", erroConta);
    status.textContent = "Não foi possível consultar a carteira.";
    historico.innerHTML = '<div class="conta-vazio">Tente atualizar novamente mais tarde.</div>';
    return;
  }
  if (!conta?.linked) {
    status.textContent = "Sua conta ainda não foi vinculada pela equipe da cantina.";
    document.getElementById("saldoCarteira").textContent = formatarMoedaCliente(0);
    historico.innerHTML = '<div class="conta-vazio">Procure a equipe da cantina para validar seu e-mail e RA.</div>';
    return;
  }

  document.getElementById("saldoCarteira").textContent = formatarMoedaCliente(conta.balance);
  status.textContent = `Conta vinculada para ${conta.student_name}.`;
  const { data, error } = await db.rpc("wallet_my_history", { p_limit: 100 });
  if (error) {
    console.error("Erro ao carregar histórico da carteira:", error);
    historico.innerHTML = '<div class="conta-vazio">Não foi possível carregar o histórico agora.</div>';
    return;
  }
  if (!data?.length) {
    historico.innerHTML = '<div class="conta-vazio">Ainda não há movimentações na carteira.</div>';
    return;
  }
  historico.innerHTML = data.map((item) => {
    const positivo = Number(item.amount) > 0;
    const descricao = escaparHtml(item.description || (positivo ? "Crédito" : "Compra"));
    const itens = (item.items || []).map((produto) =>
      `${Number(produto.quantity || 0)}x ${escaparHtml(produto.name || "Produto")}`
    ).join(" · ");
    return `<article class="movimento-carteira">
      <div class="movimento-carteira-topo"><span>${descricao}</span>
      <strong class="${positivo ? "movimento-positivo" : "movimento-negativo"}">${positivo ? "+" : ""}${formatarMoedaCliente(item.amount)}</strong></div>
      ${itens ? `<p>${itens}</p>` : ""}
      <small>${formatarData(item.created_at)} · Saldo: ${formatarMoedaCliente(item.balance_after)}</small>
    </article>`;
  }).join("");
}

async function criarRecargaCarteira() {
  const botao = document.getElementById("botaoRecargaCarteira");
  const resultado = document.getElementById("pixRecargaCarteira");
  const ra = document.getElementById("raCarteira").value.trim();
  const amount = Number(document.getElementById("valorRecarga").value);
  if (!ra || !Number.isFinite(amount) || amount <= 0) {
    resultado.textContent = "Informe um RA válido e um valor de recarga maior que zero.";
    return;
  }
  botao.disabled = true;
  resultado.textContent = "Gerando Pix da recarga...";
  try {
    const data = await chamarApiCarteira({
      action: "create_topup",
      email: usuarioConta.email,
      ra,
      amount,
      idempotency_key: criarUuid()
    });
    mostrarPixRecarga(resultado, data);
    if (data.topup_id && !data.paid) acompanharRecarga(data.topup_id, usuarioConta.email, ra);
  } catch (error) {
    resultado.textContent = error.message;
  } finally {
    botao.disabled = false;
  }
}

function mostrarPixRecarga(area, data) {
  if (data.paid) {
    area.innerHTML = '<div class="pix-recarga"><strong>Recarga já confirmada.</strong></div>';
    carregarCarteira();
    return;
  }
  const imagem = data.qr_code_base64
    ? `<img alt="QR Code Pix da recarga" src="data:image/png;base64,${escaparHtml(data.qr_code_base64)}">`
    : "";
  const codigo = data.qr_code || "";
  area.innerHTML = `<div class="pix-recarga"><strong>Pix de ${formatarMoedaCliente(data.amount)}</strong>
    ${imagem}<label for="codigoPixRecarga">Pix copia e cola</label>
    <textarea id="codigoPixRecarga" readonly>${escaparHtml(codigo)}</textarea>
    <button class="btn" type="button" id="copiarPixRecarga">Copiar código Pix</button>
    ${data.ticket_url ? `<p><a href="${escaparHtml(data.ticket_url)}" target="_blank" rel="noopener noreferrer">Abrir pagamento</a></p>` : ""}
    <p id="statusRecarga" role="status">Aguardando confirmação do pagamento...</p></div>`;
  document.getElementById("copiarPixRecarga")?.addEventListener("click", async function () {
    try {
      await navigator.clipboard.writeText(codigo);
      this.textContent = "Código copiado";
    } catch (error) {
      console.error("Falha ao copiar Pix:", error);
      document.getElementById("codigoPixRecarga").select();
    }
  });
}

function acompanharRecarga(topupId, email, ra) {
  if (atualizadorRecarga) window.clearTimeout(atualizadorRecarga);
  let tentativas = 0;
  const verificar = async function () {
    if (tentativas++ >= 120) return;
    try {
      const data = await chamarApiCarteira({ action: "topup_status", topup_id: topupId, email, ra });
      if (data.status === "approved") {
        const status = document.getElementById("statusRecarga");
        if (status) status.textContent = "Pagamento confirmado. Seus créditos estão disponíveis.";
        await carregarCarteira();
        return;
      }
      if (data.status === "rejected" || data.status === "expired") {
        const status = document.getElementById("statusRecarga");
        if (status) status.textContent = "Esta cobrança não está mais ativa. Gere uma nova recarga.";
        return;
      }
    } catch (error) {
      console.error("Falha ao atualizar status da recarga:", error);
    }
    atualizadorRecarga = window.setTimeout(verificar, 5000);
  };
  verificar();
}

async function solicitarCodigoPin() {
  const mensagem = document.getElementById("mensagemPin");
  const botao = document.getElementById("botaoSolicitarCodigoPin");
  botao.disabled = true;
  mensagem.hidden = false;
  mensagem.textContent = "Enviando código...";
  try {
    await chamarApiCarteira({ action: "request_pin_change" }, true);
    document.getElementById("formAlterarPin").hidden = false;
    mensagem.textContent = "Código enviado para o e-mail da sua conta.";
  } catch (error) {
    mensagem.textContent = error.message;
  } finally {
    botao.disabled = false;
  }
}

async function confirmarTrocaPin(event) {
  event.preventDefault();
  const mensagem = document.getElementById("mensagemPin");
  const code = document.getElementById("codigoPin").value.trim();
  const pin = document.getElementById("novoPin").value;
  mensagem.hidden = false;
  mensagem.textContent = "Validando código...";
  try {
    await chamarApiCarteira({ action: "change_pin", code, pin }, true);
    mensagem.textContent = "Senha de pagamento alterada com sucesso.";
    event.target.reset();
    event.target.hidden = true;
    carregarCarteira();
  } catch (error) {
    mensagem.textContent = error.message;
  }
}

async function chamarApiCarteira(payload, autenticado) {
  const headers = { "Content-Type": "application/json" };
  if (autenticado) {
    const { data, error } = await db.auth.getSession();
    if (error || !data.session?.access_token) throw new Error("Entre novamente para validar sua conta.");
    headers.Authorization = `Bearer ${data.session.access_token}`;
  }
  const response = await fetch("/api/wallet", {
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.error || "Não foi possível concluir a operação.");
  return data;
}

function criarUuid() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0;
    return (c === "x" ? r : (r & 3 | 8)).toString(16);
  });
}

async function carregarMeusPedidos() {
  const area = document.getElementById("listaMeusPedidos");
  if (!usuarioConta?.email || !area) return;
  area.innerHTML = '<div class="conta-carregando">Atualizando seus pedidos...</div>';

  const { data, error } = await db
    .from("pedidos")
    .select("id, numero_pedido, cliente_nome, total, status, status_pagamento, canal_venda, forma_pagamento, created_at, pago_em, horario_pagamento_confirmado, itens_pedido(produto_nome, quantidade, subtotal)")
    .eq("cliente_email", usuarioConta.email.trim().toLowerCase())
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Erro ao carregar pedidos do cliente:", error);
    area.innerHTML = '<div class="conta-vazio">Não foi possível carregar seus pedidos agora.</div>';
    return;
  }

  if (!data?.length) {
    area.innerHTML = `
      <div class="conta-vazio">
        <div>🧾</div>
        <strong>Nenhum pedido encontrado</strong>
        <p>Pedidos feitos com o e-mail ${escaparHtml(usuarioConta.email)} aparecerão aqui.</p>
        <a href="app.html">Ir para o cardápio</a>
      </div>`;
    return;
  }

  area.innerHTML = data.map(renderizarPedidoCliente).join("");
}

function renderizarPedidoCliente(pedido) {
  const status = statusDoPedido(pedido);
  const itens = (pedido.itens_pedido || [])
    .map((item) => `${Number(item.quantidade || 0)}x ${escaparHtml(item.produto_nome || "Produto")}`)
    .join(" · ");
  const etapas = etapasDoPedido(pedido);

  return `
    <article class="pedido-cliente">
      <div class="pedido-cliente-topo">
        <div><span>Pedido nº ${escaparHtml(pedido.numero_pedido)}</span><small>${formatarData(pedido.created_at)}</small></div>
        <strong>${formatarMoedaCliente(pedido.total)}</strong>
      </div>
      <p class="pedido-cliente-itens">${itens || "Itens do pedido"}</p>
      <div class="pedido-progresso" aria-label="Status do pedido">
        ${etapas.map((etapa) => `
          <div class="etapa-pedido ${etapa.estado}">
            <span class="etapa-ponto"></span>
            <small>${etapa.texto}</small>
          </div>`).join("")}
      </div>
      <div class="pedido-cliente-rodape">
        <span class="status-cliente status-${status.chave}"><i></i>${status.texto}</span>
        <span class="pedido-canal">${pedido.canal_venda === "totem" ? "Totem" : "Aplicativo"} · ${pedido.forma_pagamento === "saldo" ? "Créditos" : "Pix"}</span>
      </div>
    </article>`;
}

function statusDoPedido(pedido) {
  if (pedido.status === "em_preparo") return { chave: "preparo", texto: "Em preparo" };
  if (pedido.status === "pronto") return { chave: "pronto", texto: "Pronto para retirar" };
  if (pedido.status === "entregue") return { chave: "entregue", texto: "Pedido entregue" };
  if (pedido.status === "expirado") return { chave: "expirado", texto: "Pagamento expirado" };
  if (pedido.status_pagamento === "approved" || pedido.status === "pago") return { chave: "pago", texto: "Pagamento efetuado" };
  return { chave: "aguardando", texto: "Aguardando pagamento" };
}

function etapasDoPedido(pedido) {
  if (pedido.status === "expirado") {
    return [
      { texto: "Pedido criado", estado: "concluida" },
      { texto: "Pagamento expirado", estado: "cancelada" },
      { texto: "Retirada", estado: "futura" }
    ];
  }

  const pagamentoConfirmado = pedido.status_pagamento === "approved" || pedido.status === "pago" || ["em_preparo", "pronto", "entregue"].includes(pedido.status);
  const preparoIniciado = ["em_preparo", "pronto", "entregue"].includes(pedido.status);
  const pronto = ["pronto", "entregue"].includes(pedido.status);
  const entregue = pedido.status === "entregue";
  return [
    { texto: pagamentoConfirmado ? "Pagamento confirmado" : "Aguardando pagamento", estado: pagamentoConfirmado ? "concluida" : "atual" },
    { texto: "Em preparo", estado: preparoIniciado ? (pronto ? "concluida" : "atual") : "futura" },
    { texto: entregue ? "Pedido retirado" : "Pronto para retirar", estado: entregue ? "concluida" : (pronto ? "atual" : "futura") }
  ];
}

async function sairDaConta() {
  await db.auth.signOut();
  pararAtualizacaoPedidos();
  usuarioConta = null;
  document.getElementById("areaPedidos").hidden = true;
  document.getElementById("areaAutenticacao").hidden = false;
}

function pararAtualizacaoPedidos() {
  if (atualizadorPedidos) {
    window.clearInterval(atualizadorPedidos);
    atualizadorPedidos = null;
  }
}

function formatarMoedaCliente(valor) {
  return Number(valor || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatarData(valor) {
  return new Date(valor).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

function escaparHtml(valor) {
  const div = document.createElement("div");
  div.textContent = String(valor ?? "");
  return div.innerHTML;
}
