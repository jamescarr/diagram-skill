import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SKILLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "skills");

// Skills install one directory at a time, so each carries its own copy of the scripts they share.
for (const name of ["excalidraw_scene.mjs", "export_png.mjs"]) {
  test(`every copy of ${name} is identical`, () => {
    const copies = fs
      .readdirSync(SKILLS)
      .map((skill) => path.join(SKILLS, skill, "scripts", name))
      .filter((file) => fs.existsSync(file));
    assert.ok(copies.length >= 2, `expected a copy in at least two skills, found ${copies.length}`);
    const [first, ...rest] = copies;
    const expected = fs.readFileSync(first);
    for (const file of rest) {
      assert.ok(
        fs.readFileSync(file).equals(expected),
        `${path.relative(SKILLS, file)} differs from ${path.relative(SKILLS, first)}: edit the copy in excalidraw-architecture, then cp it over the others`,
      );
    }
  });
}
