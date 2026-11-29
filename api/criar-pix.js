const adaptNetlifyHandler = require("../lib/netlify-adapter");
const { handler } = require("../netlify/functions/criar-pix");

module.exports = adaptNetlifyHandler(handler);
