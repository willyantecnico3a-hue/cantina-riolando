const adaptNetlifyHandler = require("../lib/netlify-adapter");
const { handler } = require("../netlify/functions/verificar-pagamento");

module.exports = adaptNetlifyHandler(handler);
