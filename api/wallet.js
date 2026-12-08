const adaptNetlifyHandler = require("../lib/netlify-adapter");
const { handler } = require("../netlify/functions/wallet");

module.exports = adaptNetlifyHandler(handler);
