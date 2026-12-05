// Shared esbuild pieces for the plugin build and the dev harness.
import fs from "node:fs";
import path from "node:path";

/** Lets `import workerSource from "maplibre-worker-source"` give the MapLibre
 *  worker bundle as a string, so it can be started from a Blob URL. */
export const maplibreWorkerPlugin = {
  name: "maplibre-worker-source",
  setup(build) {
    build.onResolve({ filter: /^maplibre-worker-source$/ }, () => ({
      path: path.resolve("node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs"),
      namespace: "maplibre-worker-text",
    }));
    build.onLoad({ filter: /.*/, namespace: "maplibre-worker-text" }, (args) => ({
      contents: fs.readFileSync(args.path, "utf8").replace(/\/\/# sourceMappingURL=.*$/m, ""),
      loader: "text",
    }));
  },
};
