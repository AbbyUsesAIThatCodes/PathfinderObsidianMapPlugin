// Bundles dev/harness.ts into dev/out for the browser harness.
import esbuild from "esbuild";
import fs from "node:fs";
import { maplibreWorkerPlugin } from "../esbuild.config.lib.mjs";

fs.mkdirSync("dev/out", { recursive: true });
await esbuild.build({
  entryPoints: ["dev/harness.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  outfile: "dev/out/harness.js",
  plugins: [maplibreWorkerPlugin],
  logLevel: "warning",
});
fs.writeFileSync(
  "dev/out/harness.css",
  fs.readFileSync("node_modules/maplibre-gl/dist/maplibre-gl.css", "utf8") + "\n" + fs.readFileSync("src/styles.css", "utf8"),
);
fs.writeFileSync(
  "dev/out/index.html",
  `<!doctype html><meta charset="utf-8"><title>Golarion map harness</title>
<link rel="stylesheet" href="harness.css">
<style>html,body{margin:0;height:100%;font-family:sans-serif}#map{position:absolute;inset:0 0 120px 0}
#log{position:absolute;left:0;right:0;bottom:0;height:120px;margin:0;overflow:auto;background:#111;color:#9f9;font-size:11px;padding:4px}</style>
<div id="map" class="gm-map"></div><pre id="log"></pre>
<script type="module" src="harness.js"></script>`,
);
console.log("harness built");
