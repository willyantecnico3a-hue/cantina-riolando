const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const MP_ACCESS_TOKEN = process.env.MP_ACCESS_TOKEN;
const STATUS_OPERACIONAIS = new Set(["em_preparo", "pronto", "entregue"]);

exports.handler = async function (event) {
  if (event.httpMethod === "OPTIONS") {
    return resposta(200, { ok: true });
  }

  if (event.httpMethod !== "POST") {
    return resposta(405, { ok: false, error: "Metodo nao permitido. Use POST." });
  }

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !MP_ACCESS_TOKEN) {
    return resposta(500, {
      ok: false,
      error: "As credenciais do Supabase ou do Mercado Pago nao estao configuradas no servidor."
    });
  }

  const body = parseBody(event.body);
  const pedidoId = String(body.pedido_id || "").trim();

  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(pedidoId)) {
    return resposta(400, { ok: false, error: "Identificador do pedido invalido." });
  }

  try {
    const pedidoUrl =
      `${SUPABASE_URL}/rest/v1/pedidos?id=eq.${encodeURIComponent(pedidoId)}` +
      "&select=id,numero_pedido,total,status,status_pagamento,mercado_pago_payment_id";
    const pedidoResp = await fetch(pedidoUrl, {
      method: "GET",
      headers: headersSupabase(SUPABASE_SERVICE_ROLE_KEY)
    });
    const pedidos = await lerJson(pedidoResp);

    if (!pedidoResp.ok) {
      console.error("Erro ao consultar pedido para verificar pagamento:", pedidos);
      return resposta(500, { ok: false, error: "Nao foi possivel consultar o pedido." });
    }

    const pedido = Array.isArray(pedidos) ? pedidos[0] : null;
    if (!pedido) {
      return resposta(404, { ok: false, error: "Pedido nao encontrado." });
    }

    if (pedido.status_pagamento === "approved" || pedido.status === "pago" || STATUS_OPERACIONAIS.has(pedido.status)) {
      return resposta(200, {
        ok: true,
        status: "pago",
        status_pagamento: "approved",
        numero_pedido: pedido.numero_pedido
      });
    }

    if (!pedido.mercado_pago_payment_id) {
      return resposta(200, {
        ok: true,
        status_pagamento: pedido.status_pagamento || "pending",
        numero_pedido: pedido.numero_pedido
      });
    }

    const pagamentoResp = await fetch(
      `https://api.mercadopago.com/v1/payments/${encodeURIComponent(pedido.mercado_pago_payment_id)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${MP_ACCESS_TOKEN}`,
          "Content-Type": "application/json"
        }
      }
    );
    const pagamento = await lerJson(pagamentoResp);

    if (!pagamentoResp.ok) {
      console.error("Erro ao consultar pagamento no Mercado Pago:", pagamento);
      return resposta(502, { ok: false, error: "Nao foi possivel consultar o Mercado Pago." });
    }

    if (String(pagamento.external_reference || "") !== String(pedido.id)) {
      console.error("A referencia externa do pagamento nao corresponde ao pedido:", pedido.id);
      return resposta(409, { ok: false, error: "O pagamento nao corresponde a este pedido." });
    }

    if (Math.round(Number(pagamento.transaction_amount) * 100) !== Math.round(Number(pedido.total) * 100)) {
      console.error("O valor do pagamento nao corresponde ao pedido:", pedido.id);
      return resposta(409, { ok: false, error: "O valor do pagamento nao corresponde ao pedido." });
    }

    if (pagamento.status !== "approved") {
      return resposta(200, {
        ok: true,
        status_pagamento: pagamento.status || "pending",
        numero_pedido: pedido.numero_pedido
      });
    }

    const pagoEm = pagamento.date_approved || new Date().toISOString();
    const dadosAtualizacao = {
      mercado_pago_payment_id: String(pagamento.id),
      status_pagamento: "approved",
      mp_status_detail: pagamento.status_detail || null,
      pago_em: pagoEm,
      horario_pagamento_confirmado: pagoEm
    };

    if (!STATUS_OPERACIONAIS.has(pedido.status)) {
      dadosAtualizacao.status = "pago";
    }

    const updateUrl =
      `${SUPABASE_URL}/rest/v1/pedidos?id=eq.${encodeURIComponent(pedidoId)}` +
      `&status=eq.${encodeURIComponent(pedido.status)}`;
    const updateResp = await fetch(updateUrl, {
      method: "PATCH",
      headers: {
        ...headersSupabase(SUPABASE_SERVICE_ROLE_KEY),
        Prefer: "return=representation"
      },
      body: JSON.stringify(dadosAtualizacao)
    });
    const pedidosAtualizados = await lerJson(updateResp);

    if (!updateResp.ok) {
      console.error("Erro ao marcar pedido como pago:", pedidosAtualizados);
      return resposta(500, { ok: false, error: "Nao foi possivel atualizar o status do pedido." });
    }

    if (!Array.isArray(pedidosAtualizados) || pedidosAtualizados.length === 0) {
      return resposta(409, { ok: false, error: "O pedido mudou durante a verificacao. Tente novamente." });
    }

    return resposta(200, {
      ok: true,
      status: "pago",
      status_pagamento: "approved",
      numero_pedido: pedido.numero_pedido
    });
  } catch (erro) {
    console.error("Erro ao verificar pagamento:", erro);
    return resposta(500, {
      ok: false,
      error: "Erro interno ao verificar pagamento."
    });
  }
};

function headersSupabase(serviceRoleKey) {
  return {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    "Content-Type": "application/json"
  };
}

function parseBody(body) {
  try {
    return body ? JSON.parse(body) : {};
  } catch {
    return {};
  }
}

async function lerJson(response) {
  const texto = await response.text();
  if (!texto) return null;

  try {
    return JSON.parse(texto);
  } catch {
    return texto;
  }
}

function resposta(statusCode, body) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Methods": "POST, OPTIONS"
    },
    body: JSON.stringify(body)
  };
}
