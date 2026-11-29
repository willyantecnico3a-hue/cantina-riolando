const assert = require("node:assert/strict");
const test = require("node:test");

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
process.env.MP_ACCESS_TOKEN = "test-access-token";

const { handler } = require("../netlify/functions/verificar-pagamento");

const pedido = {
  id: "6e53327f-01d8-401d-b41c-48954da569f1",
  numero_pedido: 2040,
  total: 0.01,
  status: "aguardando_pagamento",
  status_pagamento: "pending",
  mercado_pago_payment_id: "191170323083"
};

test("confirms an approved payment and updates the matching order", async function () {
  const fetchOriginal = global.fetch;
  let updatePayload;

  global.fetch = async function (url, options) {
    if (url.startsWith("https://example.supabase.co/rest/v1/pedidos?id=eq.") && options.method === "GET") {
      return new Response(JSON.stringify([pedido]), { status: 200 });
    }

    if (url === "https://api.mercadopago.com/v1/payments/191170323083") {
      return new Response(JSON.stringify({
        id: "191170323083",
        status: "approved",
        status_detail: "accredited",
        external_reference: pedido.id,
        transaction_amount: 0.01,
        date_approved: "2026-11-29T05:20:00.000Z"
      }), { status: 200 });
    }

    if (url.includes("/rest/v1/pedidos?id=eq.") && options.method === "PATCH") {
      updatePayload = JSON.parse(options.body);
      return new Response(JSON.stringify([{ id: pedido.id }]), { status: 200 });
    }

    throw new Error(`Unexpected request: ${url}`);
  };

  try {
    const response = await handler({
      httpMethod: "POST",
      body: JSON.stringify({ pedido_id: pedido.id })
    });

    assert.equal(response.statusCode, 200);
    assert.equal(JSON.parse(response.body).status_pagamento, "approved");
    assert.equal(JSON.parse(response.body).numero_pedido, pedido.numero_pedido);
    assert.equal(updatePayload.status, "pago");
    assert.equal(updatePayload.status_pagamento, "approved");
  } finally {
    global.fetch = fetchOriginal;
  }
});

test("does not mark an order paid when Mercado Pago references another order", async function () {
  const fetchOriginal = global.fetch;
  let updateAttempted = false;

  global.fetch = async function (url, options) {
    if (url.startsWith("https://example.supabase.co/rest/v1/pedidos?id=eq.") && options.method === "GET") {
      return new Response(JSON.stringify([pedido]), { status: 200 });
    }

    if (url === "https://api.mercadopago.com/v1/payments/191170323083") {
      return new Response(JSON.stringify({
        id: "191170323083",
        status: "approved",
        external_reference: "different-order",
        transaction_amount: 0.01
      }), { status: 200 });
    }

    if (options.method === "PATCH") updateAttempted = true;
    throw new Error(`Unexpected request: ${url}`);
  };

  try {
    const response = await handler({
      httpMethod: "POST",
      body: JSON.stringify({ pedido_id: pedido.id })
    });

    assert.equal(response.statusCode, 409);
    assert.equal(updateAttempted, false);
  } finally {
    global.fetch = fetchOriginal;
  }
});
