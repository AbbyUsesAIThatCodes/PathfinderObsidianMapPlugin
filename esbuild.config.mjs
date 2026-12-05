// Builds main.js (the plugin) and styles.css (plugin CSS + MapLibre CSS).
//
//   node esbuild.config.mjs              -> watch mode, writes into the repo root
//   node esbuild.config.mjs production   -> one minified build
//
// Set OBSIDIAN_PLUGIN_DIR to also copy main.js / manifest.json / styles.css into
// a vault's .obsidian/plugins/golarion-map folder after every build.

import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import builtins from "node:module";
import { maplibreWorkerPlugin } from "./esbuild.config.lib.mjs";

const prod = process.argv[2] === "production";
const outDir = process.cwd();

const cssPlugin = {
  name: "write-styles-css",
  setup(build) {
    build.onEnd(() => {
      const css =
        "/* MapLibre GL JS (BSD-3-Clause) */\n" +
        fs.readFileSync("node_modules/maplibre-gl/dist/maplibre-gl.css", "utf8") +
        "\n\n/* Golarion Map */\n" +
        fs.readFileSync("src/styles.css", "utf8");
      fs.writeFileSync(path.join(outDir, "styles.css"), css);
      const target = process.env.OBSIDIAN_PLUGIN_DIR;
      if (target) {
        fs.mkdirSync(target, { recursive: true });
        for (const f of ["main.js", "manifest.json", "styles.css"])
          fs.copyFileSync(path.join(outDir, f), path.join(target, f));
        console.log(`copied plugin files to ${target}`);
      }
      console.log(`[${new Date().toLocaleTimeString()}] build finished`);
    });
  },
};

const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: [
    "obsidian",
    "electron",
    "@codemirror/*",
    "@lezer/*",
    ...builtins.builtinModules,
    ...builtins.builtinModules.map((m) => `node:${m}`),
  ],
  format: "cjs",
  target: "es2022",
  logLevel: "info",
  sourcemap: prod ? false : "inline",
  treeShaking: true,
  minify: prod,
  outfile: path.join(outDir, "main.js"),
  plugins: [maplibreWorkerPlugin, cssPlugin],
  banner: {
    js: "/* Golarion Map for Obsidian. Map data: PathfinderWiki mapping project (CC BY-NC-SA 4.0), Paizo Community Use Policy. */",
  },
});

if (prod) {
  await context.rebuild();
  await context.dispose();
} else {
  await context.watch();
}
