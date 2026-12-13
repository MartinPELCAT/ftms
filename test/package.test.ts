import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

interface PublishedManifest {
  private?: boolean;
  exports: Record<string, { types: string; default: string }>;
  typesVersions: Record<string, Record<string, string[]>>;
}

const packageDir = join(import.meta.dirname, "..");
const dist = join(packageDir, "dist");

test("the npm build ships JavaScript and types that any TypeScript resolution can find", () => {
  execFileSync("npm", ["run", "build"], { cwd: packageDir, stdio: "pipe" });
  const manifest = JSON.parse(readFileSync(join(dist, "package.json"), "utf8")) as PublishedManifest;

  assert.equal(manifest.private, undefined);
  for (const [entry, target] of Object.entries(manifest.exports)) {
    assert.ok(existsSync(join(dist, target.default)), `${entry}: ${target.default} missing`);
    assert.ok(existsSync(join(dist, target.types)), `${entry}: ${target.types} missing`);
    if (entry !== ".") assert.deepEqual(manifest.typesVersions["*"]?.[entry.slice("./".length)], [target.types]);
  }

  const declarations = readdirSync(dist, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".d.ts"));
  assert.ok(declarations.length > 0);
  for (const file of declarations) {
    // TypeScript before 5.0 cannot follow a ".ts" import path inside a declaration file.
    assert.doesNotMatch(readFileSync(join(dist, file), "utf8"), /\.ts["']/, file);
  }
});
