/** Test-only preload for the stdio child. Never imported by the application. */
import { once } from "node:events";
import { appendFileSync, readFileSync } from "node:fs";
import { Agent, createServer } from "node:http";

const script = process.env.MOCK_SCRIPT!;
const trace = process.env.MOCK_TRACE!;
const token = "bpst_" + "a1".repeat(24);
const hub = createServer((req, res) => {
  const valid = req.method === "GET" && req.headers.host === "127.0.0.1:" + process.env.BACKPLANE_STATUS_PORT &&
    req.headers.authorization === "Bearer " + token && !req.headers.cookie && !req.headers["proxy-authorization"];
  const route = req.url === "/api/status/v1/projects" ? "projects"
    : req.url === "/api/status/v1/threads?project=hello:led" ? "threads" : "unexpected";
  appendFileSync(trace, (valid ? route : "invalid") + "\n");
  if (!valid || route === "unexpected") return res.writeHead(400).end();

  const reply = JSON.parse(readFileSync(script, "utf8"))[route];
  res.writeHead(reply.code ?? 200, { "Content-Type": "application/json", ...reply.headers });
  if (reply.hang) return res.write("{");
  if (reply.oversized) {
    res.write(" ".repeat(1024 * 1024));
    return res.end(JSON.stringify(reply.body));
  }
  if (reply.badEncoding) return res.end(Buffer.from([0xff, 0xfe]));
  res.end(reply.text ?? JSON.stringify(reply.body));
});

try {
  hub.listen(0, "127.0.0.1");
  await once(hub, "listening");
  hub.unref();
  const address = hub.address();
  if (!address || typeof address === "string") throw new Error();
  process.env.BACKPLANE_STATUS_PORT = String(address.port);
  appendFileSync(trace, "tcp\n");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
  // Sandboxes may forbid TCP listeners. Keep both real HTTP parsers and
  // replace only the socket in this child, still checking the destination.
  process.env.BACKPLANE_STATUS_PORT = "49321";
  const { duplexPair } = await import("node:stream");
  Agent.prototype.createConnection = options => {
    if (options.host !== "127.0.0.1" || Number(options.port) !== 49321) throw new Error();
    const [client, server] = duplexPair();
    hub.emit("connection", server);
    return client;
  };
  appendFileSync(trace, "in-memory HTTP (listen EPERM)\n");
}
