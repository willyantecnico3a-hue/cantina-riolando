const TOKEN_PROPERTY = "WALLET_MAILER_TOKEN";
const SENT_PREFIX = "WALLET_MAILER_SENT_";
const SENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function doPost(event) {
  try {
    const body = JSON.parse(event.postData.contents || "{}");
    const expectedToken = PropertiesService.getScriptProperties().getProperty(TOKEN_PROPERTY);
    if (!expectedToken || !tokensMatch_(String(body.token || ""), expectedToken)) {
      return jsonResponse_({ ok: false, error: "Unauthorized." });
    }

    const message = validateMessage_(body);
    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const properties = PropertiesService.getScriptProperties();
      const now = Date.now();
      pruneSentKeys_(properties, now);
      const sentKey = SENT_PREFIX + message.idempotencyKey;
      if (properties.getProperty(sentKey)) {
        return jsonResponse_({ ok: true, duplicate: true });
      }

      const options = {
        to: message.to,
        subject: message.subject,
        body: "Notificacao automatica da Cantina Riolando. Abra em um aplicativo de e-mail compativel com HTML.",
        htmlBody: message.html,
        name: "Cantina Riolando"
      };
      if (message.replyTo) options.replyTo = message.replyTo;
      MailApp.sendEmail(options);
      properties.setProperty(sentKey, String(now));
      return jsonResponse_({ ok: true });
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    console.error("Wallet mailer error:", error);
    return jsonResponse_({ ok: false, error: "Email could not be sent." });
  }
}

function validateMessage_(body) {
  const to = String(body.to || "");
  const subject = String(body.subject || "");
  const html = String(body.html || "");
  const replyTo = String(body.replyTo || "");
  const idempotencyKey = String(body.idempotencyKey || "");

  if (!/^[^\s,;<>@]+@[^\s,;<>@]+\.[^\s,;<>@]+$/.test(to)) {
    throw new Error("Invalid recipient.");
  }
  if (!subject || subject.length > 200 || !html || html.length > 50000) {
    throw new Error("Invalid message content.");
  }
  if (!/^[A-Za-z0-9._:-]{1,180}$/.test(idempotencyKey)) {
    throw new Error("Invalid idempotency key.");
  }
  if (replyTo && !/^[^\s,;<>@]+@[^\s,;<>@]+\.[^\s,;<>@]+$/.test(replyTo)) {
    throw new Error("Invalid reply address.");
  }

  return { to: to, subject: subject, html: html, replyTo: replyTo, idempotencyKey: idempotencyKey };
}

function pruneSentKeys_(properties, now) {
  const values = properties.getProperties();
  Object.keys(values).forEach(function (key) {
    if (key.indexOf(SENT_PREFIX) !== 0) return;
    const sentAt = Number(values[key]);
    if (Number.isFinite(sentAt) && now - sentAt > SENT_RETENTION_MS) {
      properties.deleteProperty(key);
    }
  });
}

function tokensMatch_(actual, expected) {
  if (actual.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < actual.length; index += 1) {
    difference |= actual.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

function jsonResponse_(body) {
  return ContentService.createTextOutput(JSON.stringify(body))
    .setMimeType(ContentService.MimeType.JSON);
}
