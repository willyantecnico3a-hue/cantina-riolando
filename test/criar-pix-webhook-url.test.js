const assert = require("node:assert/strict");
const test = require("node:test");

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
process.env.MP_ACCESS_TOKEN = "test-access-token";
process.env.VERCEL_PROJECT_PRODUCTION_URL = "cantina-riolando.vercel.app";
process.env.VERCEL_URL = "cantina-riolando-preview.vercel.app";
delete process.env.MP_NOTIFICATION_URL;
delete process.env.MP_WEBHOOK_URL;

const { handler } = require("../netlify/functions/criar-pix");

test("uses the stable Vercel production URL for Mercado Pago notifications", async function () {
  const fetchOriginal = global.fetch;
  let paymentPayload;

  global.fetch = async function (url, options) {
    if (url === "https://example.supabase.co/rest/v1/pedidos" && options.method === "POST") {
      return new Response(JSON.stringify([{ id: "order-uuid", numero_pedido: 1234 }]), {
        status: 201,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (url === "https://example.supabase.co/rest/v1/itens_pedido") {
      return new Response("[]", { status: 201 });
    }

    if (url === "https://api.mercadopago.com/v1/payments") {
      paymentPayload = JSON.parse(options.body);
      return new Response(JSON.stringify({
        id: 123,
        status: "pending",
        point_of_interaction: {
          transaction_data: { qr_code: "pix-code" }
        }
      }), {
        status: 201,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (url.startsWith("https://example.supabase.co/rest/v1/pedidos?id=eq.")) {
      return new Response("[]", { status: 200 });
    }

    throw new Error(`Unexpected request: ${url}`);
  };

  try {
    const response = await handler({
      httpMethod: "POST",
      body: JSON.stringify({
        cliente_nome: "Comprador",
        cliente_email: "comprador@example.com",
        total: 1,
        itens: [{ produto_nome: "Suco", quantidade: 1, preco_unitario: 1 }]
      })
    });

    assert.equal(response.statusCode, 200);
    assert.equal(
      paymentPayload.notification_url,
      "https://cantina-riolando.vercel.app/api/webhook-mercadopago"
    );
  } finally {
    global.fetch = fetchOriginal;
  }
});
