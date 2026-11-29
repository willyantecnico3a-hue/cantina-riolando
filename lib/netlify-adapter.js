function adaptNetlifyHandler(handler) {
  return async function (req, res) {
    const host = req.headers.host || "localhost";
    const requestUrl = new URL(req.url || "/", `https://${host}`);
    const event = {
      httpMethod: req.method,
      body: typeof req.body === "string"
        ? req.body
        : req.body == null
          ? null
          : JSON.stringify(req.body),
      headers: req.headers,
      queryStringParameters: Object.fromEntries(requestUrl.searchParams.entries())
    };

    const result = await handler(event);
    for (const [name, value] of Object.entries(result.headers || {})) {
      res.setHeader(name, value);
    }

    return res.status(result.statusCode).send(result.body);
  };
}

module.exports = adaptNetlifyHandler;
