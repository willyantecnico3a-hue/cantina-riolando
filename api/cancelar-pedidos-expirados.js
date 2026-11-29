const adaptNetlifyHandler = require("../lib/netlify-adapter");
const { handler } = require("../netlify/functions/cancelar-pedidos-expirados");

module.exports = adaptNetlifyHandler(handler);
