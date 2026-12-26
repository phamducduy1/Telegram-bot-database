// Drives the built app in real browsers.
//   node test/e2e.mjs [chromium|firefox|webkit] [--phone] [--big]
// --phone emulates a touch phone (not in Firefox).
// --big sends a BIG_MB file (default 2200) through and reports peak browser memory.
// CHROMIUM / FIREFOX / WEBKIT can point at browser binaries.
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, copyFileSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import * as playwright from "playwright-core";
import { start } from "./harness.mjs";

const args = process.argv.slice(2);
const BIG = args.includes("--big");
const PHONE = args.includes("--phone");
const phone = PHONE ? { viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {};
const browsers = args.filter((a) => !a.startsWith("--"));
const MB = 1024 * 1024;
const CHUNK = 19 * MB;
const sha = (b) => createHash("sha256").update(b).digest("hex");
const PASSWORD = "a long enough password";

async function run(kind) {
  const app = await start({ https: kind === "webkit" });
  const step = (name) => console.log(`  ${kind}${PHONE ? " phone" : ""}: ${name}`);
  let browser;
  try {
    // A real profile: private windows keep "disk" files and large blobs in RAM.
    const context = (browser = await playwright[kind].launchPersistentContext(join(app.dir, "profile"), {
      executablePath: process.env[kind.toUpperCase()] || undefined,
      acceptDownloads: true,
      ignoreHTTPSErrors: true,
      ...phone,
    }));
    const page = await context.newPage();
    const problems = [];
    page.on("pageerror", (e) => problems.push(e.message));
    page.on("console", (m) => /content security policy/i.test(m.text()) && problems.push(m.text()));
    page.setDefaultTimeout(BIG ? 400_000 : 30_000);
    if (kind === "chromium") {
      // The save dialog can't be automated, so hand back a real file handle
      // from the browser's private file system instead.
      await page.addInitScript(() => {
        window.showSaveFilePicker = async ({ suggestedName }) =>
          (await navigator.storage.getDirectory()).getFileHandle(suggestedName, { create: true });
      });
    }
    const upload = (name) => page.locator('[data-testid="upload"]', { hasText: name });
    const row = (name) => page.locator('[data-testid="file"]', { hasText: name });
    const inState = (loc, state) => loc.and(page.locator(`[data-state="${state}"]`)).last().waitFor();
    const files = join(app.dir, "files");
    mkdirSync(files);
    const make = (name, data) => {
      writeFileSync(join(files, name), data);
      return join(files, name);
    };
    const choose = (...paths) => page.getByTestId("file-input").setInputFiles(paths);
    const sent = () => app.mock.calls.filter((c) => c === "sendDocument").length;

    // --- account
    await page.goto(`${app.url}/#invite=${app.invites[0]}`);
    await page.getByLabel("Username").fill("Alice");
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Repeat password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();
    const recoveryKey = await page.getByTestId("recovery-key").innerText();
    await page.getByLabel("I've saved it").check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByText("No files yet").waitFor();
    await page.getByRole("button", { name: "Log out" }).click();
    await page.getByLabel("Username").fill("alice");
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "Log in" }).click();
    await page.getByText("No files yet").waitFor();
    step("signup, logout and login");

    if (BIG) return await big({ app, page, files, choose, upload, row, inState });

    // --- uploads, with Telegram misbehaving
    const data = randomBytes(45 * MB);
    const name = "my_file_v2 – bản ü'(1).bin";
    app.mock.faults.push(
      { on: "sendDocument", kind: "429" },
      { on: "sendDocument", kind: "500" },
      { on: "sendDocument", kind: "lost" },
    );
    const photo = randomBytes(3 * MB);
    await choose(make(name, data), make("photo.jpg", photo), make("empty.txt", ""));
    for (const n of [name, "photo.jpg", "empty.txt"]) await inState(upload(n), "done");
    for (const n of [name, "photo.jpg", "empty.txt"]) await row(n).waitFor();
    step("uploads survive a rate limit, an error and a lost reply");

    // --- losing signal
    if (kind !== "firefox") {
      // Firefox automation can't switch navigator.onLine off.
      await context.setOffline(true);
      await choose(make("offline.bin", randomBytes(25 * MB)));
      await upload("offline.bin").getByText("Waiting for a connection").waitFor();
      await page.waitForTimeout(500);
      await context.setOffline(false);
      await inState(upload("offline.bin"), "done");
      await row("offline.bin").waitFor();
      step("an upload waits for a lost connection and then finishes");
    }

    // --- downloads
    const small = async (n) => {
      const [dl] = await Promise.all([page.waitForEvent("download"), row(n).getByRole("button", { name: "Download" }).click()]);
      assert.equal(dl.suggestedFilename(), n);
      return readFileSync(await dl.path());
    };
    assert.equal(sha(await small("photo.jpg")), sha(photo));
    assert.equal((await small("empty.txt")).length, 0);
    app.mock.faults.push({ on: "file", kind: "corrupt" }, { on: "getFile", kind: "500" }, { on: "getFile", kind: "429" });
    if (kind === "chromium") {
      await row(name).getByRole("button", { name: "Download" }).click();
      await inState(page.locator('[data-testid="download"]', { hasText: name }), "done");
      const hash = await page.evaluate(async (n) => {
        const file = await (await (await navigator.storage.getDirectory()).getFileHandle(n)).getFile();
        return new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer())).toHex();
      }, name);
      assert.equal(hash, sha(data));
    } else {
      const got = await small(name);
      assert.equal(sha(got), sha(data));
    }
    step("downloads are identical, damaged data is fetched again");

    // --- a download that can't succeed must not leave a file behind
    app.mock.faults.push(...Array.from({ length: 30 }, () => ({ on: "file", kind: "corrupt" })));
    await page.evaluate(() => {
      const real = window.setTimeout; // skip the long retry waits
      window.setTimeout = (fn, ms, ...a) => real(fn, ms > 500 && ms <= 40_000 && ms !== 10_000 && ms !== 15_000 ? 20 : ms, ...a);
    });
    if (kind === "chromium") await page.evaluate(() => (window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle("bad", { create: true })));
    await row(name).getByRole("button", { name: "Download" }).click();
    await inState(page.locator('[data-testid="download"]', { hasText: name }), "error");
    if (kind === "chromium") {
      const size = await page.evaluate(async () => (await (await (await navigator.storage.getDirectory()).getFileHandle("bad")).getFile()).size);
      assert.equal(size, 0);
    }
    app.mock.faults.length = 0;
    step("a hopeless download is reported as failed");

    // --- interrupted upload, reload, resume
    await page.reload(); // still logged in, and restores setTimeout
    await row(name).waitFor();
    const long = randomBytes(5 * CHUNK + 5);
    const longPath = make("long.bin", long);
    let before = sent();
    // Slow the last chunks down by failing them until we cancel.
    await page.route("**/chunks/*", (r) => (/chunks\/[0-2]$/.test(r.request().url()) ? r.continue() : r.abort()));
    await choose(longPath);
    for (let i = 0; sent() < before + 3 && i < 300; i++) await page.waitForTimeout(50);
    await page.waitForTimeout(500);
    await upload("long.bin").getByRole("button", { name: /Cancel/ }).click();
    await inState(upload("long.bin"), "cancelled");
    await page.unroute("**/chunks/*");
    await page.reload();
    await page.getByTestId("unfinished").waitFor();
    before = sent();
    await choose(longPath);
    await inState(upload("long.bin"), "done");
    assert.equal(sent() - before, 3, "only the missing chunks are sent");
    await row("long.bin").waitFor();
    assert.equal(await page.getByTestId("unfinished").count(), 0);
    step("reload keeps the login, and an interrupted upload resumes");

    // --- folders
    const folder = join(files, "photos");
    mkdirSync(join(folder, "sub", "deeper"), { recursive: true });
    for (let i = 0; i < 150; i++) writeFileSync(join(folder, `img_${i}.txt`), `file ${i}`);
    writeFileSync(join(folder, "sub", "deeper", "ảnh.bin"), randomBytes(21 * MB));
    const checkZip = async () => {
      const [dl] = await Promise.all([page.waitForEvent("download"), row("photos.zip").getByRole("button", { name: "Download" }).click()]);
      const zip = join(files, `out-${Date.now()}.zip`);
      copyFileSync(await dl.path(), zip);
      execSync(`mkdir "${zip}.d" && python3 -I -m zipfile -e "${zip}" "${zip}.d" && diff -r "${folder}" "${zip}.d/photos"`, { stdio: "pipe" });
    };
    await page.getByTestId("folder-input").setInputFiles(folder);
    await inState(upload("photos.zip"), "done");
    await checkZip();
    step("a chosen folder of 151 files unzips identically");

    // --- rename and delete
    await page.getByRole("button", { name: "Rename photos.zip" }).click();
    await page.getByLabel("New name").fill("renamed.zip");
    await page.getByRole("button", { name: "Save" }).click();
    await row("renamed.zip").waitFor();
    if (kind === "chromium" && !PHONE) {
      const cdp = await context.newCDPSession(page);
      const { width, height } = page.viewportSize();
      const data = { items: [], files: [folder, join(files, "photo.jpg")], dragOperationsMask: 1 };
      const drag = (type, x, y) => cdp.send("Input.dispatchDragEvent", { type, x, y, data });
      const overlay = page.getByTestId("drop-overlay");
      await drag("dragEnter", 5, 5);
      await drag("dragOver", 5, 5);
      await overlay.waitFor();
      await drag("dragOver", 5, 5);
      const box = await overlay.boundingBox();
      assert.deepEqual([box.x, box.y, box.width, box.height], [0, 0, width, height]);
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-drop.png` });
      await drag("dragOver", width / 2, height / 2); // crossing elements keeps it up
      assert.equal(await overlay.count(), 1);
      await drag("dragCancel", 0, 0);
      await overlay.waitFor({ state: "detached" });
      // Far from the upload box, in the bottom right corner.
      for (const type of ["dragEnter", "dragOver", "drop"]) await drag(type, width - 5, height - 5);
      await overlay.waitFor({ state: "detached" });
      await row("photos.zip").waitFor();
      await checkZip();
      assert.equal(await row("photo.jpg").count(), 2);
      step("a folder and file dropped anywhere in the window both arrive complete");
    }
    const stored = app.mock.names.size;
    await page.getByRole("button", { name: "Delete long.bin" }).click();
    await page.getByRole("button", { name: "Delete forever" }).click();
    await row("long.bin").waitFor({ state: "detached" });
    for (let i = 0; app.mock.names.size > stored - 6 && i < 100; i++) await page.waitForTimeout(50);
    assert.equal(app.mock.names.size <= stored - 6, true);
    step("rename and delete");

    // --- sharing, opened by someone without an account
    const guest = await playwright[kind].launch({ executablePath: process.env[kind.toUpperCase()] || undefined });
    try {
      const other = await guest.newPage({ acceptDownloads: true, ignoreHTTPSErrors: true, ...phone });
      other.on("pageerror", (e) => problems.push(e.message));
      const requests = [];
      other.on("request", (r) => requests.push(r.url() + JSON.stringify(r.headers())));
      const share = page.getByTestId("share");
      await page.getByRole("button", { name: "Share photo.jpg" }).first().click();
      await row("photo.jpg").first().getByRole("button", { name: "Create link" }).click();
      const link = await row("photo.jpg").first().getByLabel("Share link").inputValue();
      await other.goto(link);
      const [saved] = await Promise.all([other.waitForEvent("download"), other.getByRole("button", { name: "Download" }).click()]);
      assert.equal(saved.suggestedFilename(), "photo.jpg");
      assert.equal(sha(readFileSync(await saved.path())), sha(readFileSync(join(files, "photo.jpg"))));
      const text = "<b>secret</b>\n  second line";
      await page.getByLabel("Text to share").fill(text);
      const textForm = page.locator("form", { has: page.getByLabel("Text to share") });
      await textForm.getByRole("button", { name: "Create link" }).click();
      const textLink = await textForm.getByLabel("Share link").inputValue();
      await share.nth(1).waitFor();
      await other.goto(textLink); // same tab: only the hash changes
      await other.getByTestId("shared-text").waitFor();
      assert.equal(await other.getByTestId("shared-text").textContent(), text);
      for (const l of [link, textLink]) assert.ok(!requests.some((r) => r.includes(l.split("share=")[1])));
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${kind}-share.png`, fullPage: true });
      if (PHONE) {
        await checkTouch(other);
        await page.getByRole("button", { name: "Rename photo.jpg" }).first().click();
        await checkTouch(page);
        await page.getByRole("button", { name: "Cancel" }).click();
      }
      if (process.env.SHOT) await other.screenshot({ path: `${process.env.SHOT}-${kind}-guest.png` });
      await page.getByRole("button", { name: /^Stop sharing <b>/ }).click();
      await share.nth(1).waitFor({ state: "detached" });
      await other.reload();
      await other.getByText("has expired or was removed").waitFor();
    } finally {
      await guest.close();
    }
    step("shared file and text open without an account, and stop when removed");

    // --- password change, logout, recovery
    await page.getByRole("button", { name: "Change password" }).click();
    await page.getByLabel("Current password").fill(PASSWORD);
    await page.getByLabel("New password", { exact: true }).fill("another password");
    await page.getByLabel("Repeat new password").fill("another password");
    await page.locator("form").getByRole("button", { name: "Change password" }).click();
    await page.getByText("Password changed").waitFor();
    await page.getByRole("button", { name: "Log out" }).click();
    await page.getByRole("button", { name: "Forgot your password?" }).click();
    await page.getByLabel("Username").fill("alice");
    await page.getByLabel("Recovery key").fill(recoveryKey);
    await page.getByLabel("New password").fill("third password");
    await page.getByLabel("Repeat password").fill("third password");
    await page.getByRole("button", { name: "Set new password" }).click();
    await row("photo.jpg").first().waitFor();
    await page.getByRole("button", { name: "Log out" }).click();
    await page.getByLabel("Username").fill("alice");
    await page.getByLabel("Password", { exact: true }).fill("third password");
    await page.getByRole("button", { name: "Log in" }).click();
    await row("photo.jpg").first().waitFor();
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${kind}.png`, fullPage: true });
    step("password change, recovery and login keep files readable");
    assert.deepEqual(problems, []);
  } catch (err) {
    if (process.env.SHOT) await browser?.pages().at(-1)?.screenshot({ path: `${process.env.SHOT}-${kind}-fail.png` }).catch(() => {});
    console.log(app.log().split("\n").filter((l) => /rror/.test(l)).slice(-8).join("\n"));
    throw err;
  } finally {
    await browser?.close();
    app.stop();
  }
}

// Nothing wider than the screen, buttons big enough to tap, and text boxes at
// 16px or more, because iPhones zoom in on smaller ones.
async function checkTouch(page) {
  const bad = await page.evaluate(() => {
    const out = document.documentElement.scrollWidth > innerWidth ? [`page is ${document.documentElement.scrollWidth}px wide`] : [];
    for (const el of document.querySelectorAll("button, input, textarea, select")) {
      const { width, height } = el.getBoundingClientRect();
      if (!width) continue;
      if (el.tagName === "BUTTON" ? Math.min(width, height) < 43.5 : parseFloat(getComputedStyle(el).fontSize) < 16) out.push(el.outerHTML.slice(0, 150));
    }
    return out;
  });
  assert.deepEqual(bad, []);
}

// Peak memory of all this browser's processes (proportional set size).
function watchMemory(marker) {
  let peak = 0;
  const sample = () => {
    const kb = Number(execSync(`walk() { echo $1; for c in $(pgrep -P $1); do walk $c; done; }; for r in $(pgrep -o -f -- '--user-data-dir=${marker}'); do for p in $(walk $r); do grep -h ^Pss: /proc/$p/smaps_rollup 2>/dev/null; done; done | awk '{s+=$2} END {print s+0}'`, { encoding: "utf8" }));
    peak = Math.max(peak, kb / 1024);
    return kb / 1024;
  };
  const start = sample();
  const timer = setInterval(sample, 700);
  return () => {
    clearInterval(timer);
    return { start: Math.round(start), peak: Math.round(peak) };
  };
}

async function big({ app, page, files, choose, upload, row, inState }) {
  const size = Number(process.env.BIG_MB || 2200) * MB + 12345;
  const path = join(files, "big.bin");
  const hashes = [];
  const fd = openSync(path, "w");
  const block = randomBytes(CHUNK);
  for (let at = 0, i = 0; at < size; at += CHUNK, i++) {
    block.writeUInt32LE(i); // every chunk is different
    const part = block.subarray(0, Math.min(CHUNK, size - at));
    writeSync(fd, part);
    hashes.push(sha(part));
  }
  closeSync(fd);
  if (PHONE) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: 4 });
  // Responsiveness: the longest time the page couldn't react.
  await page.evaluate(() => {
    let last = performance.now();
    window.worst = 0;
    setInterval(() => {
      const t = performance.now();
      window.worst = Math.max(window.worst, t - last - 20);
      last = t;
    }, 20);
  });
  for (const what of ["upload", "download"]) {
    await page.evaluate(() => (window.worst = 0));
    const memory = watchMemory(app.dir);
    const t = Date.now();
    if (what === "upload") {
      await choose(path);
      await inState(upload("big.bin"), "done");
      await row("big.bin").waitFor();
    } else {
      await row("big.bin").getByRole("button", { name: "Download" }).click();
      await inState(page.locator('[data-testid="download"]'), "done");
    }
    const m = memory();
    const worst = Math.round(await page.evaluate(() => window.worst));
    console.log(`  ${what}: ${((Date.now() - t) / 1000).toFixed(0)}s, browser memory ${m.start} -> peak ${m.peak} MB, longest page freeze ${worst} ms`);
  }
  const got = await page.evaluate(async (chunk) => {
    const file = await (await (await navigator.storage.getDirectory()).getFileHandle("big.bin")).getFile();
    const out = [];
    for (let at = 0; at < file.size; at += chunk) {
      out.push(new Uint8Array(await crypto.subtle.digest("SHA-256", await file.slice(at, at + chunk).arrayBuffer())).toHex());
    }
    return out;
  }, CHUNK);
  assert.deepEqual(got, hashes);
  console.log("  the file is identical after the round trip");
}

for (const kind of browsers.length ? browsers : BIG ? ["chromium"] : PHONE ? ["chromium", "webkit"] : ["chromium", "firefox", "webkit"]) await run(kind);
console.log("PASS");
