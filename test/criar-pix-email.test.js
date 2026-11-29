const assert = require("node:assert/strict");
const test = require("node:test");

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
process.env.MP_ACCESS_TOKEN = "test-access-token";
process.env.MP_FALLBACK_EMAIL = "fallback@example.com";

const { handler } = require("../netlify/functions/criar-pix");

test("rejects Pix without the buyer email even when a fallback is configured", async function () {
  const fetchOriginal = global.fetch;
  let fetchCalls = 0;
  global.fetch = async function () {
    fetchCalls += 1;
    throw new Error("Unexpected network request");
  };

  try {
    const response = await handler({
      httpMethod: "POST",
      body: JSON.stringify({
        cliente_nome: "Comprador",
        total: 10,
        itens: [{ produto_nome: "Suco", quantidade: 1, preco_unitario: 10 }]
      })
    });

    assert.equal(response.statusCode, 400);
    assert.match(JSON.parse(response.body).error, /E-mail do comprador/);
    assert.equal(fetchCalls, 0);
  } finally {
    global.fetch = fetchOriginal;
  }
});

test("rejects an invalid buyer email before creating an order", async function () {
  const fetchOriginal = global.fetch;
  let fetchCalls = 0;
  global.fetch = async function () {
    fetchCalls += 1;
    throw new Error("Unexpected network request");
  };

  try {
    const response = await handler({
      httpMethod: "POST",
      body: JSON.stringify({
        cliente_nome: "Comprador",
        cliente_email: "nao-e-email",
        total: 10,
        itens: [{ produto_nome: "Suco", quantidade: 1, preco_unitario: 10 }]
      })
    });

    assert.equal(response.statusCode, 400);
    assert.equal(JSON.parse(response.body).error, "E-mail invalido.");
    assert.equal(fetchCalls, 0);
  } finally {
    global.fetch = fetchOriginal;
  }
});
