// Turns dist/ into the folder npm publishes. The workspace manifest points at the .ts sources,
// which Node refuses to run from node_modules, so dist/ gets its own manifest pointing at the
// compiled JavaScript.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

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

// TypeScript's legacy "node" resolution ignores "exports"; typesVersions points it at the subpath types.
const typesVersions = {
  "*": Object.fromEntries(
    Object.entries(exports)
      .filter(([entry]) => entry !== ".")
      .map(([entry, target]) => [entry.slice("./".length), [target.types]]),
  ),
};

// tsc rewrites ".ts" import paths in the JavaScript only; TypeScript before 5.0 cannot follow them in
// the declarations.
for (const file of readdirSync("dist", { recursive: true, encoding: "utf8" })) {
  if (!file.endsWith(".d.ts")) continue;
  const text = readFileSync(`dist/${file}`, "utf8").replace(/(["']\.\.?\/[^"']+)\.ts(["'])/g, "$1.js$2");
  assert.doesNotMatch(text, /\.ts["']/, `dist/${file} still imports a .ts path`);
  writeFileSync(`dist/${file}`, text);
}

const published = { ...workspace, name: NPM_NAME, exports, typesVersions };
delete published.private;
delete published.scripts;
delete published.devDependencies;

writeFileSync("dist/package.json", `${JSON.stringify(published, null, 2)}\n`);
copyFileSync("README.md", "dist/README.md");
copyFileSync("LICENSE", "dist/LICENSE");
