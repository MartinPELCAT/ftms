// Turns dist/ into the folder npm publishes. The workspace manifest points at the .ts sources,
// which Node refuses to run from node_modules, so dist/ gets its own manifest pointing at the
// compiled JavaScript.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

/** The monorepo keeps its @vc/ name; npm only publishes under a scope you own. */
const NPM_NAME = "@veoluna/ftms";

interface Manifest {
  private?: boolean;
  exports: Record<string, string>;
  scripts?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const workspace = JSON.parse(readFileSync("package.json", "utf8")) as Manifest;

const exports = Object.fromEntries(
  Object.entries(workspace.exports).map(([entry, source]) => {
    const js = source.replace("./src/", "./").replace(/\.ts$/, ".js");
    assert.ok(existsSync(`dist/${js}`), `${entry}: dist/${js} was not built`);
    return [entry, { types: js.replace(/\.js$/, ".d.ts"), default: js }];
  }),
);

const published = { ...workspace, name: NPM_NAME, exports };
delete published.private;
delete published.scripts;
delete published.devDependencies;

writeFileSync("dist/package.json", `${JSON.stringify(published, null, 2)}\n`);
copyFileSync("README.md", "dist/README.md");
copyFileSync("LICENSE", "dist/LICENSE");
