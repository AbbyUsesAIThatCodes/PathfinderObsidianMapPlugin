// Dev-only server for the browser harness: serves dev/out and proxies
// /proxy/* to map.pathfinderwiki.com (which sends no CORS headers).
// Inside Obsidian none of this is needed: requestUrl is not subject to CORS.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const port = 8790;
const out = path.resolve("dev/out");
const upstream = "https://map.pathfinderwiki.com";

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname.startsWith("/proxy/")) {
      const headers = {};
      if (req.headers.range) headers.range = req.headers.range;
      const up = await fetch(upstream + url.pathname.slice("/proxy".length), { method: req.method, headers });
      const h = { "access-control-allow-origin": "*" };
      for (const k of ["content-type", "content-length", "content-range", "accept-ranges"]) {
        const v = up.headers.get(k);
        if (v) h[k] = v;
      }
      res.writeHead(up.status, h);
      if (req.method === "HEAD") return res.end();
      return res.end(Buffer.from(await up.arrayBuffer()));
    }
    const file = path.join(out, url.pathname === "/" ? "index.html" : url.pathname);
    if (!file.startsWith(out) || !fs.existsSync(file)) return res.writeHead(404).end();
    const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[path.extname(file)];
    res.writeHead(200, { "content-type": type ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  })
  .listen(port, () => console.log(`harness on http://localhost:${port}/`));
