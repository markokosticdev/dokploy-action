import { readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const committedJs = await readFile("dist/index.js", "utf8");
const committedMap = await readFile("dist/index.js.map", "utf8");

try {
  await build({
    entryPoints: ["src/index.ts"],
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    outfile: "dist/index.js",
    sourcemap: true,
    legalComments: "none",
    logLevel: "silent",
  });
  const rebuiltJs = await readFile("dist/index.js", "utf8");
  const rebuiltMap = await readFile("dist/index.js.map", "utf8");
  if (rebuiltJs !== committedJs || rebuiltMap !== committedMap) {
    console.error("Committed dist/ does not match a fresh build. Run npm run build and commit dist/.");
    process.exitCode = 1;
  } else {
    console.log("dist/index.js and dist/index.js.map match a fresh build.");
  }
} finally {
  await writeFile("dist/index.js", committedJs);
  await writeFile("dist/index.js.map", committedMap);
}
