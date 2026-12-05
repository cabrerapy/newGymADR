/** Fixed read-only report, loopback only. No application services or directory browsing. */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
const report = new URL(
  "../../docs/local-review/functional-report.html",
  import.meta.url,
);
createServer(async (req, res) => {
  if (req.url !== "/" || !["GET", "HEAD"].includes(req.method ?? "")) {
    res.writeHead(404);
    res.end();
    return;
  }
  try {
    const html = await readFile(report);
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    });
    res.end(req.method === "HEAD" ? undefined : html);
  } catch {
    res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Ejecuta npm run demo:local para generar el reporte.");
  }
}).listen(4400, "127.0.0.1", () =>
  console.log("Reporte estático: http://127.0.0.1:4400/"),
);
