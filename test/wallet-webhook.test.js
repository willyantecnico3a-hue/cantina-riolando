const assert = require("node:assert/strict");
const test = require("node:test");

process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
process.env.SUPABASE_ANON_KEY = "test-anon-key";
process.env.MP_ACCESS_TOKEN = "test-access-token";
process.env.GOOGLE_APPS_SCRIPT_URL = "https://script.google.com/macros/s/test-script/exec";
process.env.GOOGLE_APPS_SCRIPT_TOKEN = "test-mailer-token";

const { handler } = require("../netlify/functions/webhook-mercadopago");
const { handler: walletHandler, processEmailKey } = require("../netlify/functions/wallet");

const topupId = "11111111-1111-4111-8111-111111111111";

test("credits a wallet top-up only through the confirmation RPC after approved status", async function () {
  const fetchOriginal = global.fetch;
  let confirmationPayload;
  global.fetch = async function (url, options) {
    if (url === "https://api.mercadopago.com/v1/payments/12345") {
      return Response.json({
        id: 12345,
        status: "approved",
        transaction_amount: 12.5,
        external_reference: `wallet_topup:${topupId}`
      });
    }
    if (url === "https://example.supabase.co/rest/v1/rpc/wallet_confirm_topup") {
      confirmationPayload = JSON.parse(options.body);
      return Response.json({ ok: true, credited: true, balance: 12.5 });
    }
    if (url.startsWith("https://example.supabase.co/rest/v1/wallet_email_queue?")) {
      return Response.json([]);
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  try {
    const response = await handler({
      httpMethod: "POST",
      body: JSON.stringify({ type: "payment", data: { id: 12345 } })
    });

    assert.equal(response.statusCode, 200);
    assert.deepEqual(confirmationPayload, {
      p_topup_id: topupId,
      p_payment_id: "12345",
      p_amount: 12.5
    });
    assert.equal(JSON.parse(response.body).credited, true);
  } finally {
    global.fetch = fetchOriginal;
  }
});

test("does not credit pending wallet top-ups", async function () {
  const fetchOriginal = global.fetch;
  let rpcCalled = false;
  let updatedStatus;
  global.fetch = async function (url, options) {
    if (url === "https://api.mercadopago.com/v1/payments/12345") {
      return Response.json({
        id: 12345,
        status: "pending",
        transaction_amount: 12.5,
        external_reference: `wallet_topup:${topupId}`
      });
    }
    if (url.includes("/rest/v1/rpc/wallet_confirm_topup")) rpcCalled = true;
    if (url.startsWith("https://example.supabase.co/rest/v1/wallet_topups?")) {
      updatedStatus = JSON.parse(options.body).status;
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  try {
    const response = await handler({
      httpMethod: "POST",
      body: JSON.stringify({ type: "payment", data: { id: 12345 } })
    });

    assert.equal(response.statusCode, 200);
    assert.equal(updatedStatus, "pending");
    assert.equal(rpcCalled, false);
  } finally {
    global.fetch = fetchOriginal;
  }
});

test("keeps a successful wallet purchase successful if receipt delivery is temporarily unavailable", async function () {
  const fetchOriginal = global.fetch;
  global.fetch = async function (url) {
    if (url === "https://example.supabase.co/rest/v1/rpc/wallet_purchase") {
      return Response.json({
        ok: true,
        status: "paid",
        order_id: topupId,
        order_number: 4321,
        balance: 7.5
      });
    }
    if (url.startsWith("https://example.supabase.co/rest/v1/wallet_email_queue?")) {
      throw new Error("Temporary database outage");
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  try {
    const response = await walletHandler({
      httpMethod: "POST",
      headers: {},
      body: JSON.stringify({
        action: "purchase",
        email: "student@example.com",
        ra: "123456789",
        pin: "123456",
        idempotency_key: "22222222-2222-4222-8222-222222222222",
        itens: [{ produto_id: "33333333-3333-4333-8333-333333333333", quantidade: 1 }]
      })
    });

    assert.equal(response.statusCode, 200);
    assert.equal(JSON.parse(response.body).ok, true);
    assert.equal(JSON.parse(response.body).email_status, "pending");
  } finally {
    global.fetch = fetchOriginal;
  }
});

test("sends queued wallet receipts through the authenticated Apps Script mailer", async function () {
  const fetchOriginal = global.fetch;
  const eventKey = "wallet-purchase-44444444-4444-4444-8444-444444444444";
  let mailRequest;
  let emailJobPatch;

  global.fetch = async function (url, options) {
    if (url.startsWith("https://example.supabase.co/rest/v1/wallet_email_queue?")) {
      if (options && options.method === "PATCH") {
        emailJobPatch = JSON.parse(options.body);
        return new Response(null, { status: 204 });
      }
      return Response.json([{
        id: "email-job-1",
        account_id: "student-account-1",
        event_type: "purchase_receipt",
        recipient: "student@example.com",
        payload: {
          order_number: 4321,
          amount: 4.5,
          balance: 6.5,
          items: [{ quantidade: 1, produto_nome: "Suco", subtotal: 4.5 }]
        },
        event_key: eventKey,
        status: "pending",
        attempts: 0
      }]);
    }
    if (url === process.env.GOOGLE_APPS_SCRIPT_URL) {
      mailRequest = JSON.parse(options.body);
      return Response.json({ ok: true });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  try {
    const result = await processEmailKey(eventKey);

    assert.equal(result, "sent");
    assert.equal(mailRequest.token, "test-mailer-token");
    assert.equal(mailRequest.to, "student@example.com");
    assert.equal(mailRequest.subject, "Comprovante da compra - Cantina Riolando");
    assert.match(mailRequest.html, /Saldo disponível/);
    assert.equal(mailRequest.idempotencyKey, eventKey);
    assert.equal(emailJobPatch.status, "sent");
  } finally {
    global.fetch = fetchOriginal;
  }
});

test("marks queued email failed when Apps Script rejects the request", async function () {
  const fetchOriginal = global.fetch;
  let emailJobPatch;
  global.fetch = async function (url, options) {
    if (url.startsWith("https://example.supabase.co/rest/v1/wallet_email_queue?")) {
      if (options && options.method === "PATCH") {
        emailJobPatch = JSON.parse(options.body);
        return new Response(null, { status: 204 });
      }
      return Response.json([{
        id: "email-job-2",
        account_id: "student-account-2",
        event_type: "pin_changed",
        recipient: "student@example.com",
        payload: {},
        event_key: "wallet-pin-changed-55555555-5555-4555-8555-555555555555",
        status: "pending",
        attempts: 0
      }]);
    }
    if (url === process.env.GOOGLE_APPS_SCRIPT_URL) {
      return Response.json({ ok: false, error: "Unauthorized." });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  try {
    const result = await processEmailKey("wallet-pin-changed-55555555-5555-4555-8555-555555555555");

    assert.equal(result, "failed");
    assert.equal(emailJobPatch.status, "failed");
    assert.match(emailJobPatch.last_error, /Unauthorized/);
  } finally {
    global.fetch = fetchOriginal;
  }
});
