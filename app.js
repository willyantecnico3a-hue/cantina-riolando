/* =========================================================
   app.js COMPLETO E CORRIGIDO - Totem Cantina Riolando
   Corrige: "await is only valid in async functions"
========================================================= */

let produtos = [];
let carrinho = [];
let categoriaAtual = "Todos";
let buscaProdutos = "";
let paginaProdutos = 1;
let monitorPagamentoTotem = null;
let pedidoPagamentoTotemAtual = null;
let ultimaVerificacaoGateway = 0;
let pedidoGatewayEmAndamento = null;
let temporizadorInatividadeTotem = null;
let monitorInatividadeTotemIniciado = false;
let pagamentoPixPendenteTotem = false;
let monitorRecargaTotem = null;
let pagamentoCreditosEmAndamento = false;

const CATEGORIAS_PADRAO = ["Todos", "Bebidas", "Lanches", "Bolos", "Doces", "Salgados", "Combos", "Outros"];
// No totem, mostrar um catálogo maior evita áreas vazias em telas amplas.
const PRODUTOS_POR_PAGINA = window.location.pathname.toLowerCase().includes("totem") ? 24 : 10;

async function iniciarPaginaCantina() {
  inicializarTecladoTotem();
  inicializarCarteiraTotem();
  inicializarDominioEmail();
  iniciarMonitorInatividadeTotem();
  try { prepararPwa(); } catch (erro) { console.warn("PWA:", erro); }
  try {
    await preencherClienteAutenticado();
    await iniciarTotem();
  } catch (erro) {
    console.error("Falha ao iniciar cardápio:", erro);
    mostrarFalhaCardapio();
  }
}

function inicializarCarteiraTotem() {
  const form = document.getElementById("formPinTotem");
  if (!form) return;
  document.getElementById("dialogoPinTotem").addEventListener("close", function () {
    if (typeof window.fecharTecladoTotem === "function") window.fecharTecladoTotem();
  });
  form.addEventListener("submit", async function (event) {
    event.preventDefault();
    await confirmarPagamentoCreditosTotem();
  });
}

async function pagarComCreditosTotem() {
  const email = document.getElementById("clienteEmail")?.value.trim();
  const ra = document.getElementById("clienteRa")?.value.trim();
  const resultado = document.getElementById("resultadoPedido");
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !ra) {
    resultado.textContent = "Informe um e-mail válido e o RA do aluno.";
    return;
  }
  if (!carrinho.length) {
    resultado.textContent = "Adicione pelo menos um produto ao pedido.";
    return;
  }
  try {
    const conta = await chamarApiTotemCarteira({ action: "account_status", email, ra });
    if (!conta.found) {
      resultado.innerHTML = '<p>Não encontramos uma conta vinculada a esse e-mail e RA. Confira os dados com a equipe ou pague via Pix.</p><button class="btn principal" type="button" onclick="finalizarPedido()">Pagar pedido via Pix</button>';
      return;
    }
    const total = carrinho.reduce((soma, item) => soma + Number(item.preco || 0) * Number(item.quantidade || 0), 0);
    if (Number(conta.balance) < total) {
      resultado.innerHTML = `<p>Saldo disponível: <strong>${formatarMoedaLocal(conta.balance)}</strong>. O pedido custa <strong>${formatarMoedaLocal(total)}</strong>.</p><p>Você pode pagar este pedido via Pix ou carregar créditos.</p><button class="btn principal" type="button" onclick="finalizarPedido()">Pagar pedido via Pix</button><button class="btn" type="button" onclick="abrirRecargaTotem()">Recarregar créditos via Pix</button>`;
      return;
    }
    if (!conta.pin_configured) {
      resultado.innerHTML = '<p>Configure sua senha de pagamento na área Minha Conta antes de usar os créditos.</p><a class="btn" href="minha-conta.html">Abrir Minha Conta</a>';
      return;
    }
    document.getElementById("erroPinTotem").textContent = "";
    document.getElementById("pinPagamentoTotem").value = "";
    document.getElementById("dialogoPinTotem").showModal();
  } catch (error) {
    resultado.textContent = error.message;
  }
}

async function confirmarPagamentoCreditosTotem() {
  if (pagamentoCreditosEmAndamento) return;
  const form = document.getElementById("formPinTotem");
  const botao = form.querySelector('button[type="submit"]');
  const resultado = document.getElementById("resultadoPedido");
  const email = document.getElementById("clienteEmail").value.trim();
  const ra = document.getElementById("clienteRa").value.trim();
  const pin = document.getElementById("pinPagamentoTotem").value;
  pagamentoCreditosEmAndamento = true;
  botao.disabled = true;
  document.getElementById("erroPinTotem").textContent = "Processando pagamento...";
  try {
    const data = await chamarApiTotemCarteira({
      action: "purchase",
      email,
      ra,
      pin,
      idempotency_key: criarUuidCarteira(),
      turno: obterTurnoAtualLocal(),
      itens: carrinho.map((item) => ({ produto_id: item.id, quantidade: Number(item.quantidade) }))
    });
    if (!data.ok) {
      if (data.status === "insufficient_balance") {
        document.getElementById("dialogoPinTotem").close();
        resultado.innerHTML = `<p>Saldo insuficiente: ${formatarMoedaLocal(data.balance)} disponível; pedido de ${formatarMoedaLocal(data.required)}.</p><button class="btn principal" type="button" onclick="finalizarPedido()">Pagar pedido via Pix</button><button class="btn" type="button" onclick="abrirRecargaTotem()">Recarregar créditos via Pix</button>`;
      } else {
        document.getElementById("erroPinTotem").textContent = {
          invalid_pin: "Senha incorreta. Tente novamente.",
          pin_locked: "Senha bloqueada temporariamente. Tente novamente mais tarde.",
          pin_not_configured: "Cadastre sua senha na área Minha Conta.",
          wallet_account_not_found: "Conta não localizada. Confira o e-mail e o RA.",
          insufficient_stock: "O estoque mudou. Revise seu pedido."
        }[data.status] || "Não foi possível concluir o pagamento.";
      }
      return;
    }
    document.getElementById("dialogoPinTotem").close();
    carrinho = [];
    renderizarCarrinho();
    resultado.innerHTML = `<div class="resultado-pedido"><h3>Pagamento aprovado</h3><p>Pedido nº ${htmlSeguro(data.order_number)} pago com créditos.</p><p>Saldo disponível: <strong>${formatarMoedaLocal(data.balance)}</strong></p><p>O comprovante foi enviado para o e-mail cadastrado.</p></div>`;
  } catch (error) {
    document.getElementById("erroPinTotem").textContent = error.message;
  } finally {
    pagamentoCreditosEmAndamento = false;
    botao.disabled = false;
  }
}

function abrirRecargaTotem() {
  const area = document.getElementById("areaRecargaTotem");
  if (!area) return;
  area.hidden = false;
  area.scrollIntoView({ behavior: "smooth", block: "center" });
}

async function gerarRecargaTotem() {
  const email = document.getElementById("clienteEmail")?.value.trim();
  const ra = document.getElementById("clienteRa")?.value.trim();
  const amount = Number(document.getElementById("valorRecargaTotem")?.value);
  const area = document.getElementById("pixRecargaTotem");
  if (!email || !ra || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !Number.isFinite(amount) || amount <= 0) {
    area.textContent = "Informe um e-mail válido, o RA do aluno e um valor maior que zero.";
    return;
  }
  area.textContent = "Gerando Pix da recarga...";
  definirPixPendenteTotem(true);
  try {
    const data = await chamarApiTotemCarteira({
      action: "create_topup",
      email,
      ra,
      amount,
      idempotency_key: criarUuidCarteira()
    });
    if (data.paid) {
      area.textContent = "Essa recarga já foi paga.";
      return;
    }
    const image = data.qr_code_base64
      ? `<img alt="QR Code Pix da recarga" src="data:image/png;base64,${htmlSeguro(data.qr_code_base64)}" style="display:block;width:min(220px,100%);margin:10px auto">`
      : "";
    area.innerHTML = `<div class="pix-recarga"><strong>Recarga de ${formatarMoedaLocal(data.amount)}</strong>${image}<label for="pixRecargaTextoTotem">Pix copia e cola</label><textarea id="pixRecargaTextoTotem" readonly>${htmlSeguro(data.qr_code || "")}</textarea><button class="btn" type="button" onclick="copiarPixRecargaTotem()">Copiar Pix</button><p id="statusRecargaTotem">Aguardando confirmação do pagamento...</p>${data.ticket_url ? `<a href="${htmlSeguro(data.ticket_url)}" target="_blank" rel="noopener noreferrer">Abrir pagamento</a>` : ""}</div>`;
    verificarRecargaTotem(data.topup_id, email, ra);
  } catch (error) {
    definirPixPendenteTotem(false);
    area.textContent = error.message;
  }
}

async function copiarPixRecargaTotem() {
  const codigo = document.getElementById("pixRecargaTextoTotem")?.value;
  if (!codigo) return;
  try {
    await navigator.clipboard.writeText(codigo);
    document.getElementById("statusRecargaTotem").textContent = "Código Pix copiado. Aguardando pagamento...";
  } catch (error) {
    console.error("Falha ao copiar Pix da recarga:", error);
    document.getElementById("pixRecargaTextoTotem").select();
  }
}

function verificarRecargaTotem(topupId, email, ra) {
  if (monitorRecargaTotem) window.clearInterval(monitorRecargaTotem);
  let tentativas = 0;
  monitorRecargaTotem = window.setInterval(async function () {
    tentativas += 1;
    if (tentativas > 120) {
      window.clearInterval(monitorRecargaTotem);
      definirPixPendenteTotem(false);
      return;
    }
    try {
      const data = await chamarApiTotemCarteira({ action: "topup_status", topup_id: topupId, email, ra });
      if (data.status === "approved") {
        window.clearInterval(monitorRecargaTotem);
        document.getElementById("statusRecargaTotem").textContent = `Pagamento confirmado. Saldo atualizado: ${formatarMoedaLocal(data.balance)}.`;
        definirPixPendenteTotem(false);
      } else if (data.status === "rejected" || data.status === "expired") {
        window.clearInterval(monitorRecargaTotem);
        document.getElementById("statusRecargaTotem").textContent = "Esta cobrança não está mais ativa. Gere uma nova recarga.";
        definirPixPendenteTotem(false);
      }
    } catch (error) {
      console.error("Erro ao consultar recarga:", error);
    }
  }, 5000);
}

async function chamarApiTotemCarteira(payload) {
  const response = await fetch("/api/wallet", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const data = await response.json();
  if (!response.ok && response.status !== 409) {
    throw new Error(data.error || "Não foi possível concluir a operação.");
  }
  return data;
}

function criarUuidCarteira() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
    const r = Math.random() * 16 | 0;
    return (c === "x" ? r : (r & 3 | 8)).toString(16);
  });
}

function inicializarDominioEmail() {
  const campoEmail = document.getElementById("clienteEmail");
  const dominioEmail = document.getElementById("clienteEmailDominio");
  if (!campoEmail || !dominioEmail) return;

  dominioEmail.addEventListener("change", function () {
    const email = campoEmail.value.trim();
    if (!dominioEmail.value || !email.includes("@")) return;
    campoEmail.value = email.slice(0, email.indexOf("@")) + dominioEmail.value;
  });
}

function iniciarMonitorInatividadeTotem() {
  if (!window.location.pathname.toLowerCase().includes("totem.html") || monitorInatividadeTotemIniciado) return;

  monitorInatividadeTotemIniciado = true;
  const registrarAtividade = function () {
    reiniciarTemporizadorInatividadeTotem();
  };

  ["pointerdown", "click", "keydown", "input", "touchstart"].forEach(function (evento) {
    document.addEventListener(evento, registrarAtividade, { passive: true });
  });
  window.addEventListener("scroll", registrarAtividade, { passive: true });
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) registrarAtividade();
  });

  reiniciarTemporizadorInatividadeTotem();
}

function reiniciarTemporizadorInatividadeTotem() {
  if (!monitorInatividadeTotemIniciado) return;
  if (temporizadorInatividadeTotem) {
    window.clearTimeout(temporizadorInatividadeTotem);
    temporizadorInatividadeTotem = null;
  }
  if (pagamentoPixPendenteTotem) return;

  temporizadorInatividadeTotem = window.setTimeout(function () {
    window.location.replace("/index.html");
  }, 45000);
}

function definirPixPendenteTotem(pendente) {
  if (pagamentoPixPendenteTotem === pendente) return;
  pagamentoPixPendenteTotem = pendente;
  reiniciarTemporizadorInatividadeTotem();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", iniciarPaginaCantina, {once:true});
} else { iniciarPaginaCantina(); }

function mostrarFalhaCardapio() {
  const area = document.getElementById("produtos");
  if (area) area.innerHTML = '<div class="erro-box"><h3>Não foi possível carregar o cardápio</h3><p>Confira a conexão com o Supabase e tente novamente.</p><button class="btn" onclick="location.reload()">Tentar novamente</button></div>';
}

function inicializarTecladoTotem() {
  if (!window.location.pathname.toLowerCase().includes("totem.html")) return;
  if (document.getElementById("tecladoTotem")) return;

  const teclado = document.createElement("section");
  teclado.id = "tecladoTotem";
  teclado.className = "teclado-totem";
  teclado.setAttribute("aria-label", "Teclado na tela");
  teclado.setAttribute("aria-hidden", "true");
  teclado.innerHTML = `
    <div class="teclado-totem-cabecalho">
      <span id="tecladoTotemTitulo">Digite aqui</span>
      <button type="button" class="teclado-totem-fechar" data-tecla="fechar" aria-label="Fechar teclado">Concluir</button>
    </div>
    <div class="teclado-totem-teclas" id="tecladoTotemTeclas"></div>
  `;
  document.body.appendChild(teclado);

  let campoAtivo = null;
  let modoNumerico = false;
  let campoEmail = false;
  let maiusculas = false;

  const layouts = {
    letras: [
      ["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"],
      ["A", "S", "D", "F", "G", "H", "J", "K", "L"],
      ["Z", "X", "C", "V", "B", "N", "M"]
    ],
    numeros: [
      ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
      ["@", ".", "-", "_", "/", ":", ";", "?", "!", "#"],
      ["+", "*", "=", "(", ")", "$", "&", "%"]
    ]
  };

  function definirCampoAtivo(campo) {
    campoAtivo = campo;
    document.querySelectorAll(".teclado-totem-campo-ativo").forEach(function (elemento) {
      elemento.classList.remove("teclado-totem-campo-ativo");
    });
    campo.classList.add("teclado-totem-campo-ativo");
    campo.inputMode = "none";
    campo.setAttribute("inputmode", "none");
    document.getElementById("tecladoTotemTitulo").textContent =
      campo.id === "clienteEmail" ? "Digite o e-mail" :
      campo.id === "clienteNome" ? "Digite o nome" :
      campo.id === "clienteRa" ? "Digite o RA" :
      campo.id === "pinPagamentoTotem" ? "Digite a senha" :
      campo.id === "valorRecargaTotem" ? "Digite o valor" :
      "Buscar produto";
    campoEmail = campo.id === "clienteEmail";
    modoNumerico = campo.matches("#clienteRa, #pinPagamentoTotem, #valorRecargaTotem");
    renderizarTeclas();
    teclado.classList.add("aberto");
    teclado.setAttribute("aria-hidden", "false");
  }

  function fecharTeclado() {
    teclado.classList.remove("aberto");
    teclado.setAttribute("aria-hidden", "true");
    if (campoAtivo) campoAtivo.blur();
    campoAtivo = null;
  }

  function inserirTexto(texto) {
    if (!campoAtivo) return;
    if (campoAtivo.type === "email") {
      campoAtivo.value += texto;
      campoAtivo.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    const inicio = typeof campoAtivo.selectionStart === "number" ? campoAtivo.selectionStart : campoAtivo.value.length;
    const fim = typeof campoAtivo.selectionEnd === "number" ? campoAtivo.selectionEnd : inicio;
    campoAtivo.setRangeText(texto, inicio, fim, "end");
    campoAtivo.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function apagarTexto() {
    if (!campoAtivo) return;
    if (campoAtivo.type === "email") {
      campoAtivo.value = campoAtivo.value.slice(0, -1);
      campoAtivo.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    let inicio = typeof campoAtivo.selectionStart === "number" ? campoAtivo.selectionStart : campoAtivo.value.length;
    let fim = typeof campoAtivo.selectionEnd === "number" ? campoAtivo.selectionEnd : inicio;
    if (inicio === fim && inicio > 0) inicio--;
    campoAtivo.setRangeText("", inicio, fim, "end");
    campoAtivo.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function renderizarTeclas() {
    const area = document.getElementById("tecladoTotemTeclas");
    area.innerHTML = "";
    const linhas = modoNumerico ? layouts.numeros : layouts.letras;

    linhas.forEach(function (linha, indiceLinha) {
      const linhaElemento = document.createElement("div");
      linhaElemento.className = "teclado-totem-linha";
      if (indiceLinha === 1) linhaElemento.classList.add("teclado-totem-linha-centro");

      linha.forEach(function (caractere) {
        const botao = document.createElement("button");
        botao.type = "button";
        botao.className = "teclado-totem-tecla";
        const valorTecla = modoNumerico
          ? caractere
          : (maiusculas ? caractere.toLocaleUpperCase("pt-BR") : caractere.toLocaleLowerCase("pt-BR"));
        botao.dataset.tecla = valorTecla;
        botao.textContent = valorTecla;
        linhaElemento.appendChild(botao);
      });

      if (indiceLinha === 2) {
        const botaoShift = document.createElement("button");
        botaoShift.type = "button";
        botaoShift.className = "teclado-totem-tecla teclado-totem-especial";
        botaoShift.dataset.tecla = "shift";
        botaoShift.textContent = maiusculas ? "ABC" : "abc";
        linhaElemento.insertBefore(botaoShift, linhaElemento.firstChild);

        const botaoApagar = document.createElement("button");
        botaoApagar.type = "button";
        botaoApagar.className = "teclado-totem-tecla teclado-totem-especial";
        botaoApagar.dataset.tecla = "apagar";
        botaoApagar.textContent = "Apagar";
        linhaElemento.appendChild(botaoApagar);
      }
      area.appendChild(linhaElemento);
    });

    const linhaFinal = document.createElement("div");
    linhaFinal.className = "teclado-totem-linha teclado-totem-linha-final";

    const botaoNumeros = document.createElement("button");
    botaoNumeros.type = "button";
    botaoNumeros.className = "teclado-totem-tecla teclado-totem-especial";
    botaoNumeros.dataset.tecla = "numeros";
    botaoNumeros.textContent = modoNumerico ? "ABC" : "?123";
    linhaFinal.appendChild(botaoNumeros);

    if (campoEmail && !modoNumerico) {
      ["@", ".", "-", "_"].forEach(function (caractere) {
        const botao = document.createElement("button");
        botao.type = "button";
        botao.className = "teclado-totem-tecla teclado-totem-especial teclado-totem-email";
        botao.dataset.tecla = caractere;
        botao.textContent = caractere;
        linhaFinal.appendChild(botao);
      });
    }

    const botaoEspaco = document.createElement("button");
    botaoEspaco.type = "button";
    botaoEspaco.className = "teclado-totem-tecla teclado-totem-espaco";
    botaoEspaco.dataset.tecla = " ";
    botaoEspaco.textContent = "Espaço";
    linhaFinal.appendChild(botaoEspaco);

    const botaoConcluir = document.createElement("button");
    botaoConcluir.type = "button";
    botaoConcluir.className = "teclado-totem-tecla teclado-totem-concluir";
    botaoConcluir.dataset.tecla = "fechar";
    botaoConcluir.textContent = "Concluir";
    linhaFinal.appendChild(botaoConcluir);
    area.appendChild(linhaFinal);
  }

  teclado.addEventListener("pointerdown", function (evento) {
    const tecla = evento.target.closest("[data-tecla]");
    if (!tecla) return;
    evento.preventDefault();

    const valor = tecla.dataset.tecla;
    if (valor === "fechar") fecharTeclado();
    else if (valor === "apagar") apagarTexto();
    else if (valor === "shift") {
      maiusculas = !maiusculas;
      renderizarTeclas();
    } else if (valor === "numeros") {
      modoNumerico = !modoNumerico;
      renderizarTeclas();
    } else inserirTexto(valor);
  });

  document.addEventListener("focusin", function (evento) {
    const campo = evento.target;
    if (campo.matches("#clienteNome, #clienteEmail, #clienteRa, #pinPagamentoTotem, #valorRecargaTotem, #buscaProdutos")) {
      definirCampoAtivo(campo);
    }
  });

  document.addEventListener("pointerdown", function (evento) {
    const campo = evento.target.closest("#clienteNome, #clienteEmail, #clienteRa, #pinPagamentoTotem, #valorRecargaTotem, #buscaProdutos");
    if (!campo) return;
    evento.preventDefault();
    campo.focus();
  });

  window.fecharTecladoTotem = fecharTeclado;

  ["clienteNome", "clienteEmail", "clienteRa", "pinPagamentoTotem", "valorRecargaTotem"].forEach(function (id) {
    const campo = document.getElementById(id);
    if (campo) {
      campo.inputMode = "none";
      campo.setAttribute("inputmode", "none");
    }
  });
}

async function preencherClienteAutenticado() {
  const banco = obterBanco();
  if (!banco) return;

  const { data } = await banco.auth.getUser();
  const usuario = data?.user;
  if (!usuario) return;

  const campoNome = document.getElementById("clienteNome");
  const nome = usuario.user_metadata?.full_name || usuario.user_metadata?.name || "";

  if (campoNome && nome) campoNome.value = nome;
}

async function iniciarTotem() {
  renderizarCarrinho();
  const banco = obterBanco();
  if (!banco) { mostrarFalhaCardapio(); return; }
  await verificarTotemPausado();
  if (!document.getElementById("produtos")) return;
  await carregarProdutos();
}

function obterBanco() {
  if (typeof window !== "undefined" && window.db) return window.db;
  if (typeof db !== "undefined") return db;
  return null;
}

async function verificarTotemPausado() {
  if (typeof window.buscarConfig !== "function") return;

  const config = await window.buscarConfig();

  if (config && config.totem_pausado) {
    const main = document.querySelector("main");
    if (main) {
      main.innerHTML = `
        <section class="card">
          <h2>Totem pausado</h2>
          <p>As vendas estão temporariamente pausadas pela administração.</p>
        </section>
      `;
    }
  }
}

async function carregarProdutos() {
  const banco = obterBanco();
  const area = document.getElementById("produtos");

  if (!area) {
    alert("Erro: não encontrei a área #produtos no index.html.");
    return;
  }

  if (!banco) {
    area.innerHTML = `<p class="erro">Erro: Supabase não conectado.</p>`;
    return;
  }

  area.innerHTML = `
    <div class="loading-produtos">
      <strong>Carregando produtos...</strong>
      <p>Aguarde um instante.</p>
    </div>
  `;

  let data = [];
  let error = null;

  const respostaAtivos = await banco
    .from("produtos")
    .select("*")
    .eq("ativo", true)
    .order("categoria", { ascending: true })
    .order("nome", { ascending: true });

  data = respostaAtivos.data;
  error = respostaAtivos.error;

  if (error) {
    console.warn("Erro ao buscar produtos ativos. Tentando buscar todos:", error);

    const respostaTodos = await banco
      .from("produtos")
      .select("*")
      .order("categoria", { ascending: true })
      .order("nome", { ascending: true });

    data = respostaTodos.data;
    error = respostaTodos.error;
  }

  if (error) {
    console.error("Erro ao carregar produtos:", error);
    area.innerHTML = `
      <div class="erro-box">
        <h3>Erro ao carregar produtos</h3>
        <p>${htmlSeguro(error.message)}</p>
        <p>Confira se a tabela se chama <strong>produtos</strong> e se existe permissão de leitura no Supabase.</p>
      </div>
    `;
    return;
  }

  produtos = data || [];
  console.log("Produtos carregados:", produtos);

  if (produtos.length === 0) {
    area.innerHTML = `
      <div class="aviso-produtos">
        <h3>Nenhum produto encontrado</h3>
        <p>Confira no painel Admin se os produtos estão cadastrados.</p>
        <p>Se existir a coluna <strong>ativo</strong>, os produtos precisam estar com <strong>ativo = true</strong>.</p>
      </div>
    `;
    return;
  }

  montarEstruturaProdutos();
  renderizarCategorias();
  renderizarProdutos();
}

function montarEstruturaProdutos() {
  const area = document.getElementById("produtos");
  if (!area) return;

  const tituloCardapio = detectarCanalVenda() === "app" ? "" : "<h3>Cardápio</h3>";
  area.innerHTML = `
    <div class="topo-produtos-totem">
      <div>
        ${tituloCardapio}
        <p>Escolha uma categoria e toque em adicionar</p>
      </div>
      <button class="btn-atualizar" onclick="carregarProdutos()">Atualizar</button>
    </div>

    <label class="busca-produtos-label" for="buscaProdutos">Buscar produto</label>
    <input
      id="buscaProdutos"
      class="busca-produtos"
      type="search"
      placeholder="Digite as primeiras letras. Ex: suc"
      autocomplete="off"
      oninput="buscarProdutosPorNome(this.value)"
    />

    <div id="categoriasProdutos" class="categorias-scroll"></div>
    <div id="ancoraCarrinhoApp"></div>
    <div id="listaProdutos" class="produtos-grid"></div>
    <div id="paginacaoProdutos" class="paginacao-produtos"></div>
  `;

  posicionarCarrinhoApp();
}

function obterCategorias() {
  const categoriasBanco = produtos
    .map(function (produto) { return normalizarCategoria(produto.categoria); })
    .filter(Boolean);

  return [...new Set(CATEGORIAS_PADRAO.concat(categoriasBanco))];
}

function normalizarCategoria(categoria) {
  const valor = String(categoria || "").trim();
  if (!valor) return "Outros";

  const lower = valor.toLowerCase();
  if (lower.includes("bebida")) return "Bebidas";
  if (lower.includes("lanche")) return "Lanches";
  if (lower.includes("bolo")) return "Bolos";
  if (lower.includes("doce")) return "Doces";
  if (lower.includes("salgado")) return "Salgados";
  if (lower.includes("combo")) return "Combos";

  return valor.charAt(0).toUpperCase() + valor.slice(1);
}

function renderizarCategorias() {
  const area = document.getElementById("categoriasProdutos");
  if (!area) return;

  const categorias = obterCategorias();
  area.innerHTML = "";

  categorias.forEach(function (categoria) {
    const totalCategoria = categoria === "Todos"
      ? produtos.length
      : produtos.filter(function (produto) { return normalizarCategoria(produto.categoria) === categoria; }).length;

    if (categoria !== "Todos" && totalCategoria === 0) return;

    const btn = document.createElement("button");
    btn.className = categoria === categoriaAtual ? "categoria-chip ativa" : "categoria-chip";
    btn.innerHTML = `<span>${htmlSeguro(categoria)}</span><small>${totalCategoria}</small>`;
    btn.onclick = function () { filtrarCategoria(categoria); };
    area.appendChild(btn);
  });
}

function filtrarCategoria(categoria) {
  categoriaAtual = categoria;
  paginaProdutos = 1;
  renderizarCategorias();
  renderizarProdutos();
}

function buscarProdutosPorNome(valor) {
  buscaProdutos = normalizarBusca(valor);
  paginaProdutos = 1;
  renderizarProdutos();
}

function renderizarProdutos() {
  let lista = document.getElementById("listaProdutos");

  if (!lista) {
    montarEstruturaProdutos();
    renderizarCategorias();
    lista = document.getElementById("listaProdutos");
    if (!lista) return;
  }

  const produtosFiltrados = obterProdutosFiltrados();
  const totalPaginas = Math.max(1, Math.ceil(produtosFiltrados.length / PRODUTOS_POR_PAGINA));
  if (paginaProdutos > totalPaginas) paginaProdutos = totalPaginas;

  const inicio = (paginaProdutos - 1) * PRODUTOS_POR_PAGINA;
  const produtosPagina = produtosFiltrados.slice(inicio, inicio + PRODUTOS_POR_PAGINA);

  lista.innerHTML = "";

  if (produtosFiltrados.length === 0) {
    lista.innerHTML = `<div class="aviso-produtos"><h3>Nenhum produto encontrado</h3><p>Tente outra categoria ou limpe a busca.</p></div>`;
    renderizarPaginacaoProdutos(0, 0, 0);
    return;
  }

  produtosPagina.forEach(function (produto) {
    const estoque = Number(produto.estoque || 0);
    const semEstoque = estoque <= 0;
    const descricaoProduto = String(produto.descricao || "Produto da Pizza Run")
      .replace(/Cantina Riolando/gi, "Pizza Run");
    const botaoAdicionar = detectarCanalVenda() === "app"
      ? `<button class="btn-produto" aria-label="Adicionar ${htmlSeguro(produto.nome || "produto")} ao pedido" onclick="adicionarCarrinho('${produto.id}')">+</button>`
      : `<button class="btn-produto" onclick="adicionarCarrinho('${produto.id}')">Adicionar</button>`;

    const div = document.createElement("div");
    div.className = semEstoque ? "produto-card produto-esgotado" : "produto-card";

    div.innerHTML = `
      <div class="produto-imagem-box">
        <img src="${htmlSeguro(produto.imagem_url || "https://placehold.co/500x350?text=Pizza+Run")}" alt="${htmlSeguro(produto.nome || "Produto")}" loading="lazy">
        ${semEstoque ? `<span class="selo-esgotado">Acabou</span>` : `<span class="selo-disponivel">Disponível</span>`}
      </div>

      <div class="produto-info">
        <span class="produto-categoria">${htmlSeguro(normalizarCategoria(produto.categoria))}</span>
        <h3>${htmlSeguro(produto.nome || "Produto")}</h3>
        <p class="produto-descricao">${htmlSeguro(descricaoProduto)}</p>

        <div class="produto-rodape">
          <div>
            <p class="preco">${formatarMoedaLocal(produto.preco)}</p>
            <p class="estoque-info">Estoque: ${estoque}</p>
          </div>

          ${semEstoque
            ? `<button class="btn-produto esgotado" disabled>Indisponível</button>`
            : botaoAdicionar}
        </div>
      </div>
    `;

    lista.appendChild(div);
  });

  renderizarPaginacaoProdutos(produtosFiltrados.length, inicio + 1, inicio + produtosPagina.length);
}

function obterProdutosFiltrados() {
  return produtos.filter(function (produto) {
    const categoriaOk = categoriaAtual === "Todos" || normalizarCategoria(produto.categoria) === categoriaAtual;
    const nomeProduto = normalizarBusca(produto.nome || "");
    const buscaOk = !buscaProdutos || nomeProduto.startsWith(buscaProdutos);
    return categoriaOk && buscaOk;
  });
}

function renderizarPaginacaoProdutos(totalProdutos, inicio, fim) {
  const area = document.getElementById("paginacaoProdutos");
  if (!area) return;

  if (totalProdutos <= PRODUTOS_POR_PAGINA) {
    area.innerHTML = totalProdutos > 0
      ? `<span class="paginacao-info">Mostrando ${inicio} ate ${fim} de ${totalProdutos}</span>`
      : "";
    return;
  }

  const totalPaginas = Math.ceil(totalProdutos / PRODUTOS_POR_PAGINA);
  const botoes = [];

  for (let pagina = 1; pagina <= totalPaginas; pagina++) {
    const faixaInicio = (pagina - 1) * PRODUTOS_POR_PAGINA + 1;
    const faixaFim = Math.min(pagina * PRODUTOS_POR_PAGINA, totalProdutos);
    const ativo = pagina === paginaProdutos ? " ativa" : "";
    botoes.push(
      `<button class="pagina-produtos-btn${ativo}" onclick="irParaPaginaProdutos(${pagina})">${faixaInicio}-${faixaFim}</button>`
    );
  }

  area.innerHTML = `
    <span class="paginacao-info">Mostrando ${inicio} ate ${fim} de ${totalProdutos}</span>
    <div class="paginacao-botoes">${botoes.join("")}</div>
  `;
}

function irParaPaginaProdutos(pagina) {
  paginaProdutos = Number(pagina) || 1;
  renderizarProdutos();
  document.getElementById("listaProdutos")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function normalizarBusca(valor) {
  return String(valor || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

function posicionarCarrinhoApp() {
  // O carrinho permanece no HTML, fora da área substituída ao atualizar produtos.
}

function adicionarCarrinho(id) {
  const produto = produtos.find(function (p) { return String(p.id) === String(id); });

  if (!produto) {
    alert("Produto não encontrado.");
    return;
  }

  if (Number(produto.estoque || 0) <= 0) {
    alert("Esse produto acabou.");
    return;
  }

  const item = carrinho.find(function (i) { return String(i.id) === String(id); });
  const quantidadeAtual = item ? Number(item.quantidade || 0) : 0;

  if (quantidadeAtual + 1 > Number(produto.estoque || 0)) {
    alert("Quantidade maior que o estoque disponível.");
    return;
  }

  if (item) item.quantidade++;
  else carrinho.push({ ...produto, quantidade: 1 });

  renderizarCarrinho();
}

function aumentarQuantidade(id) {
  adicionarCarrinho(id);
}

function diminuirQuantidade(id) {
  const item = carrinho.find(function (i) { return String(i.id) === String(id); });
  if (!item) return;

  item.quantidade--;

  if (item.quantidade <= 0) {
    carrinho = carrinho.filter(function (i) { return String(i.id) !== String(id); });
  }

  renderizarCarrinho();
}

function removerCarrinho(id) {
  carrinho = carrinho.filter(function (item) { return String(item.id) !== String(id); });
  renderizarCarrinho();
}

function renderizarCarrinho() {
  const area = document.getElementById("itensCarrinho");
  const totalEl = document.getElementById("total");
  if (!area || !totalEl) return;

  area.innerHTML = "";

  if (carrinho.length === 0) {
    area.innerHTML = `<div class="carrinho-vazio"><p>Nenhum item no carrinho.</p></div>`;
  }

  carrinho.forEach(function (item) {
    const subtotal = Number(item.preco || 0) * Number(item.quantidade || 0);
    const div = document.createElement("div");
    div.className = "item-carrinho";

    div.innerHTML = `
      <div>
        <strong>${htmlSeguro(item.nome)}</strong>
        <p>${formatarMoedaLocal(item.preco)} cada</p>
        <p>Subtotal: ${formatarMoedaLocal(subtotal)}</p>
      </div>

      <div class="controle-qtd">
        <button onclick="diminuirQuantidade('${item.id}')">−</button>
        <span>${Number(item.quantidade)}</span>
        <button onclick="aumentarQuantidade('${item.id}')">+</button>
      </div>

      <button class="btn-remover" onclick="removerCarrinho('${item.id}')">Remover</button>
    `;

    area.appendChild(div);
  });

  const total = carrinho.reduce(function (soma, item) {
    return soma + Number(item.preco || 0) * Number(item.quantidade || 0);
  }, 0);

  totalEl.textContent = formatarMoedaLocal(total);
  atualizarContadorCarrinhoTotem();
  atualizarResumoCarrinhoApp(total);
}

function atualizarContadorCarrinhoTotem() {
  const contador = document.getElementById("contadorCarrinhoTotem");
  if (!contador) return;

  const quantidade = carrinho.reduce(function (soma, item) {
    return soma + Number(item.quantidade || 0);
  }, 0);

  contador.textContent = quantidade === 1 ? "1 item" : `${quantidade} itens`;
}

function atualizarResumoCarrinhoApp(total) {
  const resumo = document.getElementById("resumoCarrinhoApp");
  const qtdEl = document.getElementById("resumoCarrinhoQtd");
  const totalResumoEl = document.getElementById("resumoCarrinhoTotal");

  if (!resumo || !qtdEl || !totalResumoEl) return;

  const quantidade = carrinho.reduce(function (soma, item) {
    return soma + Number(item.quantidade || 0);
  }, 0);

  qtdEl.textContent = quantidade === 1 ? "1 item" : `${quantidade} itens`;
  totalResumoEl.textContent = formatarMoedaLocal(total);
  resumo.classList.toggle("tem-itens", quantidade > 0);
}

function abrirCarrinhoApp() {
  const carrinhoEl = document.querySelector(".app-carrinho");
  if (!carrinhoEl) return;

  carrinhoEl.scrollIntoView({ behavior: "smooth", block: "start" });
  carrinhoEl.classList.add("destacar-carrinho");
  setTimeout(function () {
    carrinhoEl.classList.remove("destacar-carrinho");
  }, 900);
}

function limparCarrinho() {
  carrinho = [];
  renderizarCarrinho();

  const resultado = document.getElementById("resultadoPedido");
  if (resultado) resultado.innerHTML = "";
}

async function finalizarPedido() {
  const banco = obterBanco();

  if (!banco) {
    alert("Erro: Supabase não conectado.");
    return;
  }

  const clienteNome = document.getElementById("clienteNome")?.value.trim();
  const emailDigitado = document.getElementById("clienteEmail")?.value.trim();
  const dominioEmail = document.getElementById("clienteEmailDominio")?.value;
  const clienteEmail = emailDigitado && !emailDigitado.includes("@") && dominioEmail
    ? emailDigitado + dominioEmail
    : emailDigitado;
  const resultado = document.getElementById("resultadoPedido");

  if (!resultado) {
    alert("Erro: área #resultadoPedido não encontrada.");
    return;
  }

  if (!clienteNome) {
    alert("Informe o nome do aluno.");
    return;
  }

  if (!clienteEmail) {
    alert("Informe o e-mail do comprador.");
    return;
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clienteEmail)) {
    alert("Informe um e-mail válido.");
    return;
  }

  if (carrinho.length === 0) {
    alert("Adicione pelo menos um produto.");
    return;
  }

  const isTotem = detectarCanalVenda() === "totem";
  if (isTotem) definirPixPendenteTotem(true);

  resultado.innerHTML = `<div class="resultado-pedido pix-box"><h3>Gerando Pix...</h3><p>Aguarde enquanto o QR Code é criado.</p></div>`;

  const total = carrinho.reduce(function (soma, item) {
    return soma + Number(item.preco || 0) * Number(item.quantidade || 0);
  }, 0);

  const numero = gerarNumeroPedidoLocal();
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();

  const itens = carrinho.map(function (item) {
    return {
      produto_id: item.id,
      produto_nome: item.nome,
      quantidade: Number(item.quantidade),
      preco_unitario: Number(item.preco),
      subtotal: Number(item.preco) * Number(item.quantidade)
    };
  });

  let respostaPix;
  let dadosPix;

  try {
    respostaPix = await fetch("/api/criar-pix", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        numero_pedido: numero,
        total: total,
        valor: total,
        expires_at: expiresAt,
        description: `Pedido ${numero} - Cantina Riolando`,
        descricao: `Pedido ${numero} - Cantina Riolando`,
        cliente_nome: clienteNome,
        cliente_email: clienteEmail,
        canal_venda: detectarCanalVenda(),
        turno: obterTurnoAtualLocal(),
        itens: itens
      })
    });

    dadosPix = await respostaPix.json();
  } catch (erroFetch) {
    if (isTotem) definirPixPendenteTotem(false);
    console.error("Erro ao chamar criar-pix:", erroFetch);
    resultado.innerHTML = `<div class="resultado-pedido erro"><h3>Erro ao gerar Pix</h3><p>Não foi possível chamar a função criar-pix.</p></div>`;
    return;
  }

  if (!respostaPix.ok) {
    if (isTotem) definirPixPendenteTotem(false);
    console.error("Erro retornado por criar-pix:", dadosPix);
    const detalheMercadoPago = dadosPix?.status_detail
      ? `<p><strong>Detalhe Mercado Pago:</strong> ${htmlSeguro(dadosPix.status_detail)}</p>`
      : "";
    resultado.innerHTML = `
      <div class="resultado-pedido erro">
        <h3>Erro ao gerar Pix</h3>
        <p>${htmlSeguro(dadosPix?.error || dadosPix?.message || "A funcao criar-pix retornou erro.")}</p>
        ${detalheMercadoPago}
      </div>
    `;
    return;
  }

  const pedido = dadosPix?.pedido || null;

  const qrCodeBase64 =
    dadosPix?.qr_code_base64 ||
    dadosPix?.qrCodeBase64 ||
    dadosPix?.point_of_interaction?.transaction_data?.qr_code_base64 ||
    dadosPix?.payment?.point_of_interaction?.transaction_data?.qr_code_base64;

  const qrCodeTexto =
    dadosPix?.qr_code ||
    dadosPix?.qrCode ||
    dadosPix?.copia_e_cola ||
    dadosPix?.copiaECola ||
    dadosPix?.point_of_interaction?.transaction_data?.qr_code ||
    dadosPix?.payment?.point_of_interaction?.transaction_data?.qr_code;

  const ticketUrl =
    dadosPix?.ticket_url ||
    dadosPix?.ticketUrl ||
    dadosPix?.point_of_interaction?.transaction_data?.ticket_url ||
    dadosPix?.payment?.point_of_interaction?.transaction_data?.ticket_url;

  const qrCodeUrl =
    dadosPix?.pix_qr_url ||
    dadosPix?.qr_code_url ||
    dadosPix?.pix_ticket_url ||
    ticketUrl;

  const numeroPedidoExibicao = pedido?.numero_pedido || numero;

  if (!qrCodeBase64 && !qrCodeTexto && !ticketUrl) {
    if (isTotem) definirPixPendenteTotem(false);
    resultado.innerHTML = `<div class="resultado-pedido erro"><h3>Pix criado, mas QR Code não foi encontrado</h3><p>A função respondeu, mas não enviou QR Code ou copia e cola.</p></div>`;
    return;
  }

  resultado.innerHTML = `
    <div class="resultado-pedido pix-box">
      <h3>Pedido nº ${htmlSeguro(numeroPedidoExibicao)}</h3>
      <p>Total: <strong>${formatarMoedaLocal(total)}</strong></p>

      <h3>Pagamento via Pix</h3>
      <p>Escaneie o QR Code abaixo para pagar:</p>

      ${qrCodeBase64 ? `<img class="pix-qrcode" src="data:image/png;base64,${qrCodeBase64}" alt="QR Code Pix">` : ""}
      ${!qrCodeBase64 && qrCodeUrl ? `<img class="pix-qrcode" src="${htmlSeguro(qrCodeUrl)}" alt="QR Code Pix">` : ""}

      ${qrCodeTexto ? `
        <p><strong>Pix copia e cola:</strong></p>
        <textarea class="pix-copia-cola" readonly>${htmlSeguro(qrCodeTexto)}</textarea>
        <button class="btn principal" onclick="copiarPix()">Copiar código Pix</button>
      ` : ""}

      ${ticketUrl ? `<p><a class="btn" href="${htmlSeguro(ticketUrl)}" target="_blank" rel="noopener noreferrer">Abrir pagamento</a></p>` : ""}

      <p class="aviso-pix">Este Pix expira em 30 minutos. Após a confirmação, o pedido aparece no balcão.</p>
    </div>
  `;

  carrinho = [];
  renderizarCarrinho();

  if (isTotem) {
    mostrarPagamentoTotem({
      pedidoId: pedido?.id,
      numeroPedido: numeroPedidoExibicao,
      total,
      qrCodeBase64,
      qrCodeUrl,
      qrCodeTexto
    });
  }
}

function mostrarPagamentoTotem({ pedidoId, numeroPedido, total, qrCodeBase64, qrCodeUrl, qrCodeTexto }) {
  document.getElementById("pagamentoTotem")?.remove();
  if (monitorPagamentoTotem) window.clearInterval(monitorPagamentoTotem);
  definirPixPendenteTotem(true);
  pedidoPagamentoTotemAtual = pedidoId || null;
  ultimaVerificacaoGateway = 0;

  const qrCode = qrCodeBase64
    ? `<img class="pagamento-totem-qr" src="data:image/png;base64,${qrCodeBase64}" alt="QR Code Pix para pagamento">`
    : qrCodeUrl
      ? `<img class="pagamento-totem-qr" src="${htmlSeguro(qrCodeUrl)}" alt="QR Code Pix para pagamento">`
      : "";

  const copiaECola = qrCodeTexto
    ? `<button class="pagamento-totem-copiar" type="button" onclick="copiarPix()">Copiar código Pix</button>`
    : "";

  const tela = document.createElement("section");
  tela.id = "pagamentoTotem";
  tela.className = "pagamento-totem";
  tela.setAttribute("role", "dialog");
  tela.setAttribute("aria-modal", "true");
  tela.innerHTML = `
    <div class="pagamento-totem-painel">
      <div class="pagamento-totem-progresso"><span>2</span> Pagamento</div>
      <p class="pagamento-totem-pedido">PEDIDO Nº ${htmlSeguro(numeroPedido)}</p>
      <h2>Escaneie para pagar</h2>
      <p class="pagamento-totem-total">Total <strong>${formatarMoedaLocal(total)}</strong></p>
      <div class="pagamento-totem-qr-box">${qrCode}</div>
      ${copiaECola}
      <div class="pagamento-totem-aguardando">
        <i aria-hidden="true"></i>
        <div><strong>Aguardando pagamento</strong><span>Assim que o Pix for confirmado, seu pedido será enviado para preparo.</span></div>
      </div>
      <button class="pagamento-totem-voltar" type="button" onclick="fecharPagamentoTotem()">Voltar ao cardápio</button>
    </div>
  `;
  document.body.appendChild(tela);

  if (pedidoId) {
    consultarPagamentoTotem(pedidoId);
    monitorPagamentoTotem = window.setInterval(function () {
      consultarPagamentoTotem(pedidoId);
    }, 3000);
  }
}

async function consultarPagamentoTotem(pedidoId) {
  if (!pedidoId || pedidoPagamentoTotemAtual !== pedidoId) return;

  const banco = obterBanco();
  if (banco) {
    try {
      const { data, error } = await banco
        .from("pedidos")
        .select("numero_pedido, status, status_pagamento")
        .eq("id", pedidoId)
        .maybeSingle();

      if (error) {
        console.error("Erro ao consultar o pedido no Supabase:", error);
      } else if (data && (data.status === "pago" || data.status_pagamento === "approved")) {
        confirmarPagamentoTotem(data.numero_pedido);
        return;
      } else if (data?.status_pagamento && !["pending", "in_process"].includes(data.status_pagamento)) {
        definirPixPendenteTotem(false);
      }
    } catch (erro) {
      console.error("Falha ao consultar o pedido no Supabase:", erro);
    }
  }

  const agora = Date.now();
  if (pedidoGatewayEmAndamento === pedidoId || agora - ultimaVerificacaoGateway < 10000) return;

  ultimaVerificacaoGateway = agora;
  pedidoGatewayEmAndamento = pedidoId;

  try {
    const resposta = await fetch("/api/verificar-pagamento", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pedido_id: pedidoId })
    });
    const resultado = await resposta.json();

    if (!resposta.ok) {
      console.error("Erro ao verificar pagamento no Mercado Pago:", resultado);
      return;
    }

    if (
      pedidoPagamentoTotemAtual === pedidoId &&
      (resultado.status === "pago" || resultado.status_pagamento === "approved")
    ) {
      confirmarPagamentoTotem(resultado.numero_pedido);
    } else if (resultado.status_pagamento && !["pending", "in_process"].includes(resultado.status_pagamento)) {
      definirPixPendenteTotem(false);
    }
  } catch (erro) {
    console.error("Falha ao verificar pagamento no Mercado Pago:", erro);
  } finally {
    if (pedidoGatewayEmAndamento === pedidoId) pedidoGatewayEmAndamento = null;
  }
}

function confirmarPagamentoTotem(numeroPedido) {
  if (monitorPagamentoTotem) {
    window.clearInterval(monitorPagamentoTotem);
    monitorPagamentoTotem = null;
  }
  pedidoPagamentoTotemAtual = null;
  definirPixPendenteTotem(false);

  const tela = document.getElementById("pagamentoTotem");
  if (!tela || tela.classList.contains("confirmado")) return;

  tela.classList.add("confirmado");
  tela.querySelector(".pagamento-totem-painel").innerHTML = `
    <div class="pagamento-totem-sucesso-icone" aria-hidden="true">✓</div>
    <p class="pagamento-totem-pedido">PEDIDO Nº ${htmlSeguro(numeroPedido || "")}</p>
    <h2>Pagamento efetuado!</h2>
    <p class="pagamento-totem-sucesso-texto">Seu pedido foi enviado para a cantina. Aguarde o chamado no balcão.</p>
    <button class="pagamento-totem-novo" type="button" onclick="fazerNovoPedidoTotem()">Fazer novo pedido</button>
  `;
}

function fazerNovoPedidoTotem() {
  fecharPagamentoTotem();
  limparCarrinho();

  const nome = document.getElementById("clienteNome");
  const email = document.getElementById("clienteEmail");
  const dominioEmail = document.getElementById("clienteEmailDominio");
  const busca = document.getElementById("buscaProdutos");

  if (nome) nome.value = "";
  if (email) email.value = "";
  if (dominioEmail) dominioEmail.value = "";
  if (busca) busca.value = "";

  paginaProdutos = 1;
  categoriaAtual = "Todos";
  buscaProdutos = "";
  renderizarCategorias();
  renderizarProdutos();

  document.querySelector(".painel-produtos-totem")?.scrollIntoView({
    behavior: "smooth",
    block: "start"
  });
}

function fecharPagamentoTotem() {
  if (monitorPagamentoTotem) {
    window.clearInterval(monitorPagamentoTotem);
    monitorPagamentoTotem = null;
  }
  pedidoPagamentoTotemAtual = null;
  definirPixPendenteTotem(false);
  document.getElementById("pagamentoTotem")?.remove();
}

function copiarPix() {
  const campo = document.querySelector(".pix-copia-cola");

  if (!campo) {
    alert("Código Pix não encontrado.");
    return;
  }

  campo.select();
  campo.setSelectionRange(0, 99999);

  navigator.clipboard.writeText(campo.value)
    .then(function () { alert("Código Pix copiado!"); })
    .catch(function () {
      document.execCommand("copy");
      alert("Código Pix copiado!");
    });
}

function detectarCanalVenda() {
  const pagina = window.location.pathname.toLowerCase();
  if (pagina.includes("totem")) return "totem";
  if (pagina.includes("app")) return "app";
  return "site";
}

function prepararPwa() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/service-worker.js").catch(function (erro) {
      console.warn("Nao foi possivel registrar o service worker:", erro);
    });
  }

  let promptInstalacao = null;
  const botaoInstalar = document.getElementById("installPwaButton");

  window.addEventListener("beforeinstallprompt", function (event) {
    event.preventDefault();
    promptInstalacao = event;

    if (botaoInstalar) {
      botaoInstalar.hidden = false;
    }
  });

  window.addEventListener("resize", posicionarCarrinhoApp);

  if (botaoInstalar) {
    botaoInstalar.addEventListener("click", async function () {
      if (!promptInstalacao) return;

      promptInstalacao.prompt();
      await promptInstalacao.userChoice;
      promptInstalacao = null;
      botaoInstalar.hidden = true;
    });
  }
}

function formatarMoedaLocal(valor) {
  if (typeof window !== "undefined" && typeof window.moeda === "function" && window.moeda !== formatarMoedaLocal) {
    return window.moeda(valor);
  }

  return Number(valor || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL"
  });
}

function gerarNumeroPedidoLocal() {
  if (typeof window !== "undefined" && typeof window.numeroPedido === "function" && window.numeroPedido !== gerarNumeroPedidoLocal) {
    return window.numeroPedido();
  }

  return Math.floor(1000 + Math.random() * 9000).toString();
}

function obterTurnoAtualLocal() {
  if (typeof window !== "undefined" && typeof window.turnoAtual === "function" && window.turnoAtual !== obterTurnoAtualLocal) {
    return window.turnoAtual();
  }

  const hora = new Date().getHours();
  if (hora >= 6 && hora < 12) return "manha";
  if (hora >= 12 && hora < 18) return "tarde";
  return "noite";
}

function htmlSeguro(valor) {
  return String(valor ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function mostrarErroProdutos(mensagem) {
  const area = document.getElementById("produtos");
  if (area) area.innerHTML = `<p class="erro">${htmlSeguro(mensagem)}</p>`;
  else alert(mensagem);
}

window.carregarProdutos = carregarProdutos;
window.filtrarCategoria = filtrarCategoria;
window.buscarProdutosPorNome = buscarProdutosPorNome;
window.irParaPaginaProdutos = irParaPaginaProdutos;
window.abrirCarrinhoApp = abrirCarrinhoApp;
window.adicionarCarrinho = adicionarCarrinho;
window.aumentarQuantidade = aumentarQuantidade;
window.diminuirQuantidade = diminuirQuantidade;
window.removerCarrinho = removerCarrinho;
window.limparCarrinho = limparCarrinho;
window.finalizarPedido = finalizarPedido;
window.copiarPix = copiarPix;
