"use strict";
// Keep Mac awake ends with the app. Left running at each quit and update, 108
// of them held a Mac awake with the switch off (2026-12-23).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const src = fs.readFileSync(path.join(__dirname, "..", "bridge-app/Sources/Bridges/SystemBridge.swift"), "utf8");

test("the keep-awake helper is tied to the app that started it", () => {
  assert.match(src, /process\.arguments = \["-di", "-w", String\(ProcessInfo\.processInfo\.processIdentifier\)\]/);
});

test("it ends by itself when that app is killed", { skip: process.platform !== "darwin" && "macOS only" }, async () => {
  const app = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
  const awake = spawn("/usr/bin/caffeinate", ["-di", "-w", String(app.pid)], { stdio: "ignore" });
  try {
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(awake.exitCode, null, "running while the app is");
    const ended = new Promise((r) => awake.once("exit", () => r(true)));
    app.kill("SIGKILL");
    assert.equal(await Promise.race([ended, new Promise((r) => setTimeout(() => r(false), 5000))]), true);
  } finally { app.kill("SIGKILL"); awake.kill("SIGKILL"); }
});
