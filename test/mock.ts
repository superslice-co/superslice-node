import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface Recorded {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: Buffer;
}
export interface Reply {
  status?: number;
  json?: unknown;
  headers?: Record<string, string>;
  problem?: boolean;
  destroy?: boolean;
}

/** Local server that answers from a queue of replies (the last one repeats) and records requests. */
export async function mockServer(replies: Reply[] | ((r: Recorded, n: number) => Reply)) {
  const seen: Recorded[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const rec = { method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks) };
      seen.push(rec);
      const n = seen.length - 1;
      const r = typeof replies === "function" ? replies(rec, n) : replies[Math.min(n, replies.length - 1)];
      if (r.destroy) return req.socket.destroy();
      const status = r.status ?? 200;
      if (status === 204) return res.writeHead(204, r.headers).end();
      res.writeHead(status, { "Content-Type": r.problem ? "application/problem+json" : "application/json", ...r.headers });
      res.end(JSON.stringify(r.json ?? {}));
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { baseUrl, seen, close: () => new Promise<void>((ok) => { server.closeAllConnections(); server.close(() => ok()); }) };
}

export const problem = (status: number, code: string, extra: object = {}) => ({
  status,
  problem: true,
  json: { type: `https://docs.superslice.co/errors/${code}`, title: `title of ${code}`, status, code, ...extra },
});
