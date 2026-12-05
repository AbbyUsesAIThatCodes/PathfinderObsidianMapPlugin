// Downloads an offline copy from the command line, using the same code as the
// plugin. Handy for preparing a folder for server/serve.mjs.
//
//   npm run download -- <folder>

import { HttpBackend, OFFICIAL_ROOT } from "../src/data/backend";
import { downloadMap } from "../src/data/download";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: npm run download -- <folder>");
  process.exit(1);
}

let last = "";
const m = await downloadMap(new HttpBackend(OFFICIAL_ROOT), dir, (p) => {
  const line = `${p.step} ${Math.floor((p.done / p.total) * 100)}%`;
  if (line !== last) {
    last = line;
    console.log(line);
  }
});
console.log(`done: build ${m.version}, ${m.chunks.length} chunks, in ${dir}`);
