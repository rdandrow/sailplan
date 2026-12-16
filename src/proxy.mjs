// The sandbox's only way out: passes HTTPS through to the hosts named as arguments and
// refuses the rest. Without it an agent could read the real fix on GitHub.
import http from "node:http";
import net from "node:net";

const allowed = new Set(process.argv.slice(2));
const server = http.createServer((_, res) => res.writeHead(403).end("blocked\n"));
server.on("connect", (req, client, head) => {
  const [host, port] = (req.url ?? "").split(":");
  client.on("error", () => {});
  if (!allowed.has(host) || port !== "443") {
    console.log(`blocked ${req.url}`);
    client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    return;
  }
  const upstream = net.connect(443, host, () => {
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  });
  upstream.on("error", () => client.destroy());
  client.on("close", () => upstream.destroy());
});
server.listen(8080, () => console.log("ready"));
