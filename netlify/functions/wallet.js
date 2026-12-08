const crypto = require("node:crypto");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const MP_ACCESS_TOKEN = process.env.MP_ACCESS_TOKEN;
const GOOGLE_APPS_SCRIPT_URL = process.env.GOOGLE_APPS_SCRIPT_URL;
const GOOGLE_APPS_SCRIPT_TOKEN = process.env.GOOGLE_APPS_SCRIPT_TOKEN;

exports.handler = async function (event) {
  if (event.httpMethod === "OPTIONS") {
    return response(204, null, event);
  }
  if (event.httpMethod !== "POST") {
    return response(405, { ok: false, error: "Use POST." }, event);
  }
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return response(503, { ok: false, error: "Serviço de créditos não configurado." }, event);
  }

  try {
    const body = parseBody(event.body);
    const action = String(body.action || "");
    let result;

    switch (action) {
      case "account_status":
        result = await getAccountStatus(body);
        break;
      case "purchase":
        result = await purchaseWithCredits(body);
        break;
      case "create_topup":
        result = await createTopup(body, event);
        break;
      case "topup_status":
        result = await getTopupStatus(body);
        break;
      case "request_pin_change":
        result = await requestPinChange(body, event);
        break;
      case "change_pin":
        result = await changePin(body, event);
        break;
      case "admin_refund":
        result = await adminRefund(body, event);
        break;
      case "admin_retry_email":
        result = await retryEmail(body, event);
        break;
      default:
        return response(400, { ok: false, error: "Ação de créditos inválida." }, event);
    }

    return response(result.statusCode || 200, result.body, event);
  } catch (error) {
    console.error("Wallet API error:", error);
    return response(error.statusCode || 500, {
      ok: false,
      error: error.publicMessage || "Não foi possível concluir a operação."
    }, event);
  }
};
exports.processEmailKey = processEmailKey;
exports.safelyProcessEmailKey = safelyProcessEmailKey;
exports.rpc = rpc;

async function getAccountStatus(body) {
  const identity = readIdentity(body);
  const rows = await restRows("wallet_accounts", {
    select: "id,email,student_name,balance,pin_hash,active",
    email: `eq.${identity.email}`,
    ra: `eq.${identity.ra}`,
    active: "eq.true",
    limit: "1"
  });
  if (!rows.length) {
    return { body: { ok: true, found: false } };
  }
  const account = rows[0];
  return {
    body: {
      ok: true,
      found: true,
      student_name: account.student_name,
      balance: Number(account.balance || 0),
      pin_configured: Boolean(account.pin_hash)
    }
  };
}

async function purchaseWithCredits(body) {
  const identity = readIdentity(body);
  const pin = String(body.pin || "");
  const idempotencyKey = String(body.idempotency_key || "");
  const items = Array.isArray(body.itens) ? body.itens.map((item) => ({
    product_id: String(item.produto_id || item.product_id || ""),
    quantity: Number(item.quantidade || item.quantity || 0)
  })) : [];
  if (!/^\d{6}$/.test(pin)) {
    throw apiError(400, "Informe o PIN de seis dígitos.");
  }
  if (!isUuid(idempotencyKey)) {
    throw apiError(400, "Identificador de compra inválido.");
  }
  if (!items.length || items.some((item) => !isUuid(item.product_id) || !Number.isInteger(item.quantity))) {
    throw apiError(400, "A lista de produtos é inválida.");
  }

  const result = await rpc("wallet_purchase", {
    p_email: identity.email,
    p_ra: identity.ra,
    p_pin: pin,
    p_items: items,
    p_idempotency_key: idempotencyKey,
    p_turno: ["manha", "tarde", "noite"].includes(body.turno) ? body.turno : null
  });
  if (result.status === "insufficient_balance") {
    const account = await findAccount(identity);
    if (account) {
      await processEmailKey(`low-balance:${account.id}:${new Date().toISOString().slice(0, 10)}`);
    }
  } else if (result.ok && result.order_id) {
    const emailStatus = await safelyProcessEmailKey(`purchase:${result.order_id}`);
    result.email_status = emailStatus;
  }
  return {
    statusCode: result.ok ? 200 : 409,
    body: { ...result, ok: Boolean(result.ok) }
  };
}

async function createTopup(body, event) {
  const identity = readIdentity(body);
  const amount = Number(body.amount);
  const idempotencyKey = String(body.idempotency_key || "");
  if (!Number.isFinite(amount) || amount <= 0 || !isUuid(idempotencyKey)) {
    throw apiError(400, "Informe um valor de recarga e tente novamente.");
  }
  if (!MP_ACCESS_TOKEN) {
    throw apiError(503, "O pagamento por Pix ainda não está configurado.");
  }

  const topup = await rpc("wallet_create_topup", {
    p_email: identity.email,
    p_ra: identity.ra,
    p_amount: amount,
    p_idempotency_key: idempotencyKey
  });
  if (topup.status === "approved") {
    return { body: { ok: true, paid: true, balance: null, topup_id: topup.topup_id } };
  }
  if (topup.payment_id && topup.qr_code) {
    return { body: topupResponse(topup) };
  }

  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const paymentResponse = await fetch("https://api.mercadopago.com/v1/payments", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${MP_ACCESS_TOKEN}`,
      "Content-Type": "application/json",
      "X-Idempotency-Key": `wallet-topup-${topup.topup_id}`
    },
    body: JSON.stringify({
      transaction_amount: Number(Number(topup.amount).toFixed(2)),
      description: `Recarga de créditos - Cantina Riolando`,
      payment_method_id: "pix",
      external_reference: `wallet_topup:${topup.topup_id}`,
      date_of_expiration: expiresAt,
      payer: { email: topup.email, first_name: topup.student_name }
    })
  });
  const payment = await readJsonResponse(paymentResponse);
  if (!paymentResponse.ok || !payment?.id) {
    console.error("Mercado Pago wallet top-up error:", payment);
    throw apiError(502, "Não foi possível gerar o Pix da recarga.");
  }

  const transaction = payment.point_of_interaction?.transaction_data || {};
  if (payment.status === "rejected" || (!transaction.qr_code && !transaction.ticket_url)) {
    throw apiError(502, "O Mercado Pago não disponibilizou o Pix para esta recarga.");
  }

  await rpc("wallet_update_topup_payment", {
    p_topup_id: topup.topup_id,
    p_payment_id: String(payment.id),
    p_payment_status: payment.status || "pending",
    p_qr_code: transaction.qr_code || null,
    p_qr_code_base64: transaction.qr_code_base64 || null,
    p_ticket_url: transaction.ticket_url || null,
    p_expires_at: expiresAt
  });
  return {
    body: {
      ok: true,
      topup_id: topup.topup_id,
      amount: Number(topup.amount),
      qr_code: transaction.qr_code || null,
      qr_code_base64: transaction.qr_code_base64 || null,
      ticket_url: transaction.ticket_url || null,
      expires_at: expiresAt
    }
  };
}

async function getTopupStatus(body) {
  const identity = readIdentity(body);
  const topupId = String(body.topup_id || "");
  if (!isUuid(topupId)) throw apiError(400, "Identificador de recarga inválido.");
  const rows = await restRows("wallet_topups", {
    select: "id,amount,status,payment_status,expires_at,account_id",
    id: `eq.${topupId}`,
    limit: "1"
  });
  if (!rows.length) throw apiError(404, "Recarga não encontrada.");
  const account = await findAccount(identity);
  if (!account || account.id !== rows[0].account_id) {
    throw apiError(404, "Recarga não encontrada.");
  }
  return {
    body: {
      ok: true,
      topup_id: rows[0].id,
      amount: Number(rows[0].amount),
      status: rows[0].status,
      payment_status: rows[0].payment_status,
      balance: Number(account.balance || 0),
      expires_at: rows[0].expires_at
    }
  };
}

async function requestPinChange(body, event) {
  const user = await requireVerifiedUser(event);
  if (!hasEmailConfiguration()) {
    throw apiError(503, "O envio de e-mails de segurança ainda não está configurado.");
  }
  const code = String(crypto.randomInt(10000000, 100000000));
  const result = await rpc("wallet_create_pin_challenge", {
    p_email: user.email,
    p_code: code
  });
  if (result.ok === false) {
    throw apiError(429, "Já foi enviado um código recentemente. Aguarde antes de solicitar outro.");
  }
  if (result.account_id) {
    try {
      await sendGoogleAppsScriptEmail({
        to: result.email,
        subject: "Código para alterar seu PIN da Cantina",
        html: `<p>Use este código para alterar seu PIN de compras:</p><p style="font-size:28px;font-weight:bold;letter-spacing:5px">${code}</p><p>O código expira em 10 minutos. Se você não solicitou a alteração, ignore esta mensagem.</p>`,
        idempotencyKey: `wallet-pin-challenge-${result.account_id}-${Date.now()}`
      });
    } catch (error) {
      await cancelPinChallenge(result.account_id);
      throw error;
    }
  }
  return { body: { ok: true, message: "Se a conta estiver vinculada, enviaremos um código para o e-mail." } };
}

async function changePin(body, event) {
  const user = await requireVerifiedUser(event);
  const code = String(body.code || "");
  const pin = String(body.pin || "");
  if (!/^\d{8}$/.test(code) || !/^\d{6}$/.test(pin)) {
    throw apiError(400, "Informe o código de oito dígitos e um PIN de seis dígitos.");
  }
  const result = await rpc("wallet_finish_pin_change", {
    p_email: user.email,
    p_code: code,
    p_pin: pin
  });
  if (!result.ok) {
    throw apiError(400, "Código inválido ou expirado. Solicite outro código e tente novamente.");
  }
  const emailStatus = result.challenge_id
    ? await safelyProcessEmailKey(`pin-changed:${result.challenge_id}`)
    : "pending";
  return { body: { ok: true, email_status: emailStatus } };
}

async function adminRefund(body, event) {
  await requireAdmin(event);
  const transactionId = String(body.transaction_id || "");
  const amount = Number(body.amount);
  const reason = String(body.reason || "").trim();
  if (!isUuid(transactionId) || !Number.isFinite(amount) || amount <= 0 || !reason) {
    throw apiError(400, "Dados do estorno inválidos.");
  }
  const result = await rpc("wallet_admin_refund", {
    p_transaction_id: transactionId,
    p_amount: amount,
    p_reason: reason
  });
  const emailStatus = result.refund_id
    ? await safelyProcessEmailKey(`refund:${result.refund_id}`)
    : "pending";
  return { body: { ...result, email_status: emailStatus } };
}

async function retryEmail(body, event) {
  await requireAdmin(event);
  const id = String(body.email_id || "");
  if (!isUuid(id)) throw apiError(400, "Identificador de e-mail inválido.");
  const jobs = await restRows("wallet_email_queue", {
    select: "id,event_key,status",
    id: `eq.${id}`,
    limit: "1"
  });
  if (!jobs.length) throw apiError(404, "Registro de e-mail não encontrado.");
  await updateEmailJob(id, { status: "pending", last_error: null });
  const status = await processEmailKey(jobs[0].event_key);
  return { body: { ok: status === "sent", email_status: status } };
}

async function requireVerifiedUser(event) {
  if (!SUPABASE_ANON_KEY) {
    throw apiError(503, "Autenticação de clientes não está configurada no servidor.");
  }
  const authorization = event.headers?.authorization || event.headers?.Authorization || "";
  const token = authorization.replace(/^Bearer\s+/i, "");
  if (!token) throw apiError(401, "Entre na sua conta para continuar.");
  const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` }
  });
  const user = await readJsonResponse(response);
  if (!response.ok || !user?.email || !(user.email_confirmed_at || user.confirmed_at)) {
    throw apiError(401, "Entre com um e-mail confirmado para continuar.");
  }
  return { email: normalizeEmail(user.email), token };
}

async function requireAdmin(event) {
  const user = await requireVerifiedUser(event);
  const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/is_admin`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${user.token}`,
      "Content-Type": "application/json"
    },
    body: "{}"
  });
  const isAdmin = await readJsonResponse(response);
  if (!response.ok || isAdmin !== true) throw apiError(403, "Acesso administrativo necessário.");
  return user;
}

async function findAccount(identity) {
  const rows = await restRows("wallet_accounts", {
    select: "id,email,ra,balance,active",
    email: `eq.${identity.email}`,
    ra: `eq.${identity.ra}`,
    limit: "1"
  });
  return rows.find((row) => row.active) || null;
}

async function processEmailKey(eventKey) {
  const jobs = await restRows("wallet_email_queue", {
    select: "id,account_id,event_type,recipient,payload,event_key,status,attempts",
    event_key: `eq.${eventKey}`,
    limit: "1"
  });
  if (!jobs.length) return "not_queued";
  const job = jobs[0];

  if (job.status === "sent") return "sent";
  if (!hasEmailConfiguration()) {
    await updateEmailJob(job.id, {
      status: "failed",
      attempts: Number(job.attempts || 0) + 1,
      last_error: "GOOGLE_APPS_SCRIPT_URL ou GOOGLE_APPS_SCRIPT_TOKEN não configurado."
    });
    return "failed";
  }

  try {
    const email = buildEmail(job);
    await sendGoogleAppsScriptEmail({
      to: job.recipient,
      subject: email.subject,
      html: email.html,
      idempotencyKey: job.event_key
    });
    await updateEmailJob(job.id, {
      status: "sent",
      attempts: Number(job.attempts || 0) + 1,
      last_error: null,
      sent_at: new Date().toISOString()
    });
    return "sent";
  } catch (error) {
    await updateEmailJob(job.id, {
      status: "failed",
      attempts: Number(job.attempts || 0) + 1,
      last_error: String(error.message || error).slice(0, 500)
    });
    console.error("Email delivery failed:", error);
    return "failed";
  }
}

async function safelyProcessEmailKey(eventKey) {
  try {
    return await processEmailKey(eventKey);
  } catch (error) {
    console.error("Email queue processing failed after a completed transaction:", error);
    return "pending";
  }
}

function buildEmail(job) {
  const payload = job.payload || {};
  const amount = formatCurrency(payload.amount);
  const balance = formatCurrency(payload.balance);
  const itemRows = Array.isArray(payload.items)
    ? payload.items.map((item) => `<tr><td>${escapeHtml(item.quantidade)} × ${escapeHtml(item.produto_nome || item.name || "Produto")}</td><td>${formatCurrency(item.subtotal)}</td></tr>`).join("")
    : "";
  const items = itemRows
    ? `<h3>Itens comprados</h3><table style="width:100%;border-collapse:collapse">${itemRows}</table>`
    : "";

  switch (job.event_type) {
    case "purchase_receipt":
      return {
        subject: "Comprovante da compra - Cantina Riolando",
        html: `<h2>Compra aprovada</h2><p>Pedido nº ${escapeHtml(payload.order_number || "")}</p>${items}<p>Valor: <strong>${amount}</strong></p><p>Saldo disponível: <strong>${balance}</strong></p>`
      };
    case "topup_receipt":
      return {
        subject: "Recarga confirmada - Cantina Riolando",
        html: `<h2>Recarga confirmada</h2><p>Valor carregado: <strong>${amount}</strong></p><p>Saldo disponível: <strong>${balance}</strong></p>`
      };
    case "refund_receipt":
      return {
        subject: "Estorno registrado - Cantina Riolando",
        html: `<h2>Estorno registrado</h2><p>Valor: <strong>${amount}</strong></p><p>Motivo: ${escapeHtml(payload.reason || "Estorno autorizado pela administração")}</p><p>Saldo disponível: <strong>${balance}</strong></p>`
      };
    case "low_balance":
      return {
        subject: "Saldo insuficiente - Cantina Riolando",
        html: `<h2>Saldo insuficiente</h2><p>Saldo disponível: <strong>${formatCurrency(payload.balance)}</strong></p><p>Valor necessário para a compra: <strong>${formatCurrency(payload.required)}</strong></p><p>Você pode recarregar sua conta no aplicativo ou pagar a compra via Pix.</p>`
      };
    case "pin_changed":
      return {
        subject: "PIN de compras alterado - Cantina Riolando",
        html: "<h2>PIN de compras alterado</h2><p>O PIN da sua conta foi alterado. Se você não fez essa alteração, entre em contato com a administração da escola.</p>"
      };
    default:
      throw new Error("Tipo de e-mail de carteira não reconhecido.");
  }
}

function hasEmailConfiguration() {
  return Boolean(GOOGLE_APPS_SCRIPT_URL && GOOGLE_APPS_SCRIPT_TOKEN);
}

async function sendGoogleAppsScriptEmail({ to, subject, html, idempotencyKey }) {
  const response = await fetch(GOOGLE_APPS_SCRIPT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      token: GOOGLE_APPS_SCRIPT_TOKEN,
      to,
      subject,
      html,
      replyTo: process.env.EMAIL_REPLY_TO || undefined,
      idempotencyKey
    })
  });
  const data = await readJsonResponse(response);
  if (!response.ok || !data || data.ok !== true) {
    const detail = data && typeof data === "object" ? data.error : "Resposta inválida do serviço de e-mail.";
    throw new Error(`Google Apps Script HTTP ${response.status}: ${String(detail).slice(0, 400)}`);
  }
  return data;
}

async function cancelPinChallenge(accountId) {
  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/wallet_pin_challenges?account_id=eq.${encodeURIComponent(accountId)}&consumed_at=is.null`,
    {
      method: "PATCH",
      headers: serviceHeaders({ Prefer: "return=minimal" }),
      body: JSON.stringify({ consumed_at: new Date().toISOString() })
    }
  );
  if (!response.ok) {
    console.error("Could not invalidate unsent PIN challenge:", await response.text());
  }
}

async function updateEmailJob(id, patch) {
  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/wallet_email_queue?id=eq.${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      headers: serviceHeaders({ Prefer: "return=minimal" }),
      body: JSON.stringify(patch)
    }
  );
  if (!response.ok) {
    throw new Error(`Could not update email queue (${response.status}): ${(await response.text()).slice(0, 400)}`);
  }
}

async function rpc(name, payload, bearerToken) {
  const headers = bearerToken
    ? {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${bearerToken}`,
        "Content-Type": "application/json"
      }
    : serviceHeaders();
  const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  });
  const data = await readJsonResponse(response);
  if (!response.ok) {
    console.error(`Supabase RPC ${name} failed:`, response.status, data);
    throw apiError(response.status >= 500 ? 503 : 400, "A operação não pôde ser concluída. Verifique os dados e tente novamente.");
  }
  return Array.isArray(data) && data.length === 1 ? data[0] : data;
}

async function restRows(table, filters) {
  const query = new URLSearchParams(filters);
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${query.toString()}`, {
    headers: serviceHeaders()
  });
  const data = await readJsonResponse(response);
  if (!response.ok) {
    throw new Error(`Supabase query ${table} failed (${response.status}): ${JSON.stringify(data).slice(0, 400)}`);
  }
  return Array.isArray(data) ? data : [];
}

function serviceHeaders(extra) {
  return {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    "Content-Type": "application/json",
    ...(extra || {})
  };
}

async function readJsonResponse(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function topupResponse(topup) {
  return {
    ok: true,
    topup_id: topup.topup_id,
    amount: Number(topup.amount),
    qr_code: topup.qr_code,
    qr_code_base64: topup.qr_code_base64,
    ticket_url: topup.ticket_url,
    expires_at: topup.expires_at
  };
}

function readIdentity(body) {
  const email = normalizeEmail(body.email);
  const ra = String(body.ra || "").trim().replace(/\s/g, "").toUpperCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw apiError(400, "Informe um e-mail válido.");
  }
  if (!ra || ra.length > 32) throw apiError(400, "Informe o RA do aluno.");
  return { email, ra };
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function parseBody(body) {
  try {
    return body ? JSON.parse(body) : {};
  } catch {
    throw apiError(400, "Requisição inválida.");
  }
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

function formatCurrency(value) {
  return Number(value || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL"
  });
}

function apiError(statusCode, publicMessage) {
  const error = new Error(publicMessage);
  error.statusCode = statusCode;
  error.publicMessage = publicMessage;
  return error;
}

function response(statusCode, body, event) {
  const origin = event.headers?.origin || event.headers?.Origin;
  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin"
  };
  if (origin && isAllowedOrigin(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return {
    statusCode,
    headers,
    body: body == null ? "" : JSON.stringify(body)
  };
}

function isAllowedOrigin(origin) {
  const allowed = [
    "https://cantina-riolando.vercel.app",
    process.env.URL,
    process.env.DEPLOY_PRIME_URL,
    process.env.SITE_ORIGIN
  ].filter(Boolean);
  return allowed.includes(origin);
}
