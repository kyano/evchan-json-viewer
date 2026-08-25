"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const extensionDir = path.join(__dirname, "..", "extension");
const manifest = JSON.parse(
  fs.readFileSync(path.join(extensionDir, "manifest.json"), "utf8")
);

test("[§4] manifest declares the extension icon (icons[\"128\"] = icon.png)", () => {
  assert.deepEqual(manifest.icons, { "128": "icon.png" });
});

test("[§4] declared icon file exists in extension/", () => {
  const iconPath = path.join(extensionDir, manifest.icons["128"]);
  assert.ok(fs.existsSync(iconPath), `missing icon file: ${iconPath}`);
});

test("[§4] manifest keeps v1 constraints: no permissions, no background", () => {
  assert.equal(manifest.permissions, undefined);
  assert.equal(manifest.background, undefined);
  assert.equal(manifest.manifest_version, 2);
});
