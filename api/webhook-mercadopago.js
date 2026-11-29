const adaptNetlifyHandler = require("../lib/netlify-adapter");
const { handler } = require("../netlify/functions/webhook-mercadopago");

module.exports = adaptNetlifyHandler(handler);
