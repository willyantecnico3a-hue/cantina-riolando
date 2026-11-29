const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const appScript = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");

function criarContexto(pathname) {
  const temporizadores = new Map();
  const eventos = new Map();
  let proximoId = 0;
  let destinoSubstituido = null;

  const window = {
    location: {
      pathname,
      replace: function (destino) {
        destinoSubstituido = destino;
      }
    },
    addEventListener: function (nome, callback) {
      eventos.set(nome, callback);
    },
    setTimeout: function (callback, atraso) {
      const id = ++proximoId;
      temporizadores.set(id, { callback, atraso });
      return id;
    },
    clearTimeout: function (id) {
      temporizadores.delete(id);
    }
  };
  const document = {
    readyState: "loading",
    hidden: false,
    addEventListener: function (nome, callback) {
      eventos.set(nome, callback);
    }
  };
  const controles = vm.runInNewContext(
    `${appScript}\n({ iniciar: iniciarMonitorInatividadeTotem, definirPixPendente: definirPixPendenteTotem })`,
    { window, document }
  );

  return {
    controles,
    eventos,
    temporizadores,
    destinoSubstituido: function () {
      return destinoSubstituido;
    }
  };
}

test("returns the kiosk to the welcome page after 45 seconds without activity", function () {
  const contexto = criarContexto("/totem.html");
  contexto.controles.iniciar();

  assert.equal(contexto.temporizadores.size, 1);
  const temporizador = Array.from(contexto.temporizadores.values())[0];
  assert.equal(temporizador.atraso, 45000);

  temporizador.callback();
  assert.equal(contexto.destinoSubstituido(), "/index.html");
});

test("restarts the idle timer on activity and pauses it while Pix is pending", function () {
  const contexto = criarContexto("/totem.html");
  contexto.controles.iniciar();
  const timerAnterior = Array.from(contexto.temporizadores.keys())[0];

  contexto.eventos.get("click")();
  assert.equal(contexto.temporizadores.has(timerAnterior), false);
  assert.equal(contexto.temporizadores.size, 1);

  contexto.controles.definirPixPendente(true);
  assert.equal(contexto.temporizadores.size, 0);

  contexto.controles.definirPixPendente(false);
  assert.equal(contexto.temporizadores.size, 1);
  assert.equal(Array.from(contexto.temporizadores.values())[0].atraso, 45000);
});

test("does not start the kiosk idle timer outside totem.html", function () {
  const contexto = criarContexto("/app.html");
  contexto.controles.iniciar();

  assert.equal(contexto.temporizadores.size, 0);
});
