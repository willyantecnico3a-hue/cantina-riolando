const assert = require("node:assert/strict");
const test = require("node:test");
const adaptNetlifyHandler = require("../lib/netlify-adapter");

test("adapts Vercel requests and forwards the Netlify response", async function () {
  let eventRecebido;
  const headers = {};
  let statusCode;
  let body;

  const handler = adaptNetlifyHandler(async function (event) {
    eventRecebido = event;
    return {
      statusCode: 201,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ok: true })
    };
  });

  await handler({
    method: "POST",
    url: "/api/test?data.id=123",
    headers: { host: "cantina.example" },
    body: { produto: "suco" }
  }, {
    setHeader: function (name, value) {
      headers[name] = value;
    },
    status: function (code) {
      statusCode = code;
      return this;
    },
    send: function (value) {
      body = value;
      return this;
    }
  });

  assert.equal(eventRecebido.httpMethod, "POST");
  assert.equal(eventRecebido.body, JSON.stringify({ produto: "suco" }));
  assert.equal(eventRecebido.queryStringParameters["data.id"], "123");
  assert.equal(statusCode, 201);
  assert.equal(headers["Content-Type"], "application/json");
  assert.equal(body, JSON.stringify({ ok: true }));
});
