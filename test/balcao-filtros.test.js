const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const balcaoScript = fs.readFileSync(path.join(__dirname, "..", "balcao.js"), "utf8");

function criarContexto() {
  const window = {};
  const document = { addEventListener: function () {} };
  return vm.runInNewContext(
    `${balcaoScript}\n({
      obterPedidosVisiveis,
      contarPedidosAguardandoPagamento,
      definirFiltro: function (filtro) { filtroPedidosBalcao = filtro; },
      definirOrdem: function (ordem) { ordemPedidosBalcao = ordem; }
    })`,
    { window, document, console }
  );
}

const pedidos = [
  { id: "pendente", status: "aguardando_pagamento", status_pagamento: "pending", created_at: "2026-11-30T09:00:00Z" },
  { id: "aprovado", status: "aguardando_pagamento", status_pagamento: "approved", created_at: "2026-11-30T10:00:00Z" },
  { id: "preparo", status: "em_preparo", status_pagamento: "approved", created_at: "2026-11-30T11:00:00Z" }
];

test("sorts recent orders first and can reverse to oldest first", function () {
  const contexto = criarContexto();

  assert.deepEqual(
    Array.from(contexto.obterPedidosVisiveis(pedidos), (pedido) => pedido.id),
    ["preparo", "aprovado", "pendente"]
  );

  contexto.definirOrdem("antigos");
  assert.deepEqual(
    Array.from(contexto.obterPedidosVisiveis(pedidos), (pedido) => pedido.id),
    ["pendente", "aprovado", "preparo"]
  );
});

test("filters pending and paid orders and counts only pending payments", function () {
  const contexto = criarContexto();

  assert.equal(contexto.contarPedidosAguardandoPagamento(pedidos), 1);

  contexto.definirFiltro("aguardando");
  assert.deepEqual(
    Array.from(contexto.obterPedidosVisiveis(pedidos), (pedido) => pedido.id),
    ["pendente"]
  );

  contexto.definirFiltro("pagos");
  assert.deepEqual(
    Array.from(contexto.obterPedidosVisiveis(pedidos), (pedido) => pedido.id),
    ["preparo", "aprovado"]
  );
});
