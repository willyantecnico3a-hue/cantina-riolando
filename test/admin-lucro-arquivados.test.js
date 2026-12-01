const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const adminScript = fs.readFileSync(path.join(__dirname, "..", "admin.js"), "utf8");

function criarContexto() {
  const document = { addEventListener: function () {} };
  return vm.runInNewContext(
    `${adminScript}\n({
      pedidoFoiPago,
      escaparTextoAdmin
    })`,
    { window: {}, document, alert: function () {}, confirm: function () {}, console }
  );
}

test("pending payments do not count as paid orders", function () {
  const contexto = criarContexto();

  assert.equal(contexto.pedidoFoiPago({
    status: "aguardando_pagamento",
    status_pagamento: "pending"
  }), false);

  assert.equal(contexto.pedidoFoiPago({
    status: "aguardando_pagamento",
    status_pagamento: "approved"
  }), true);

  assert.equal(contexto.pedidoFoiPago({
    status: "pago",
    status_pagamento: "pending"
  }), true);
});

test("archived sale names and emails are safely escaped", function () {
  const contexto = criarContexto();

  assert.equal(
    contexto.escaparTextoAdmin('<Aluno & "Especial">'),
    '&lt;Aluno &amp; &quot;Especial&quot;&gt;'
  );
});
