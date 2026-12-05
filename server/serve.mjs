#!/usr/bin/env node
// A tiny tile server for an offline copy of the Golarion map.
//
// Desktop Obsidian can read an offline copy straight from disk, so you only need
// this to share one copy with phones/tablets on your network, or to keep the
// data on another machine. No dependencies beyond Node 18+.
//
//   node server/serve.mjs <folder> [--port 8765] [--host 0.0.0.0]
//
// <folder> is an offline copy made by the plugin ("Download / update" in its
// settings, by default <vault>/.obsidian/plugins/golarion-map/mapdata) or by
// `npm run download -- <folder>`. In the plugin choose "Your own server" and
// enter http://<this computer's address>:8765.
//
// It serves files read-only, supports HTTP Range requests (needed for the
// tiles), and sends CORS headers. It does not do authentication: run it on a
// network you trust. Please don't expose it publicly; the map data is
// CC BY-NC-SA 4.0 and under Paizo's Community Use Policy.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args.splice(i, 2)[1] : fallback;
};
const port = Number(opt("port", 8765));
const host = opt("host", "0.0.0.0");
const root = path.resolve(args[0] ?? "mapdata");

if (!fs.existsSync(path.join(root, "manifest.json"))) {
  console.error(`No manifest.json in ${root}. Point this at an offline copy made by the plugin.`);
  process.exit(1);
}

const types = {
  ".json": "application/json",
  ".png": "image/png",
  ".pbf": "application/x-protobuf",
  ".pmtiles": "application/octet-stream",
};

const server = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Range");
  res.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges");
  if (req.method === "OPTIONS") return res.writeHead(204).end();
  if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(405).end();

  let rel;
  try {
    rel = decodeURIComponent(new URL(req.url, "http://x").pathname);
  } catch {
    return res.writeHead(400).end();
  }
  const file = path.resolve(root, "." + rel);
  if (!file.startsWith(root + path.sep)) return res.writeHead(403).end();

  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return res.writeHead(404).end();
    const headers = {
      "Content-Type": types[path.extname(file)] ?? "application/octet-stream",
      "Accept-Ranges": "bytes",
      "Cache-Control": rel === "/manifest.json" ? "no-cache" : "max-age=3600",
    };
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
    let start = 0;
    let end = st.size - 1;
    let status = 200;
    if (range) {
      start = Number(range[1]);
      end = range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
      if (start > end || start >= st.size) {
        return res.writeHead(416, { "Content-Range": `bytes */${st.size}` }).end();
      }
      status = 206;
      headers["Content-Range"] = `bytes ${start}-${end}/${st.size}`;
    }
    headers["Content-Length"] = end - start + 1;
    res.writeHead(status, headers);
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file, { start, end }).pipe(res);
  });
});

server.listen(port, host, () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  console.log(`Serving Golarion map build ${manifest.version} from ${root}`);
  const addrs = Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === "IPv4" && !a.internal)
    .map((a) => a.address);
  for (const a of host === "0.0.0.0" ? ["localhost", ...addrs] : [host]) console.log(`  http://${a}:${port}`);
});
