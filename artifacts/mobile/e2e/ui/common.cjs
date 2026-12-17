// Shared helpers for the UI tours: each player is its own browser context
// signed in through the Clerk stub (?u=<name>).
const { chromium } = require("playwright");
const path = require("path");
// pg comes from lib/db; playwright must be installed where node can find it.
const { Client } = require(require.resolve("pg", { paths: [path.resolve(__dirname, "../../../../lib/db")] }));
const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://postgres:pg@localhost:5432/mage";
const SHOTS = process.env.SHOTS_DIR ?? path.resolve(__dirname, "shots");
require("fs").mkdirSync(SHOTS, { recursive: true });
const URL = process.env.WEB_URL ?? "https://localhost:8443";
let browser;
const results = [];
async function launch() {
  browser = await chromium.launch({ args: ["--ignore-certificate-errors"] });
}
async function player(name) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log(`[${name}] pageerror`, e.message.slice(0, 200)));
  await page.goto(`${URL}/?u=${name}`);
  await page.getByText("Quick Play").first().waitFor({ timeout: 20000 });
  return { name, ctx, page };
}
async function shot(p, file) {
  await p.page.screenshot({ path: path.join(SHOTS, `${file}.png`) });
}
function check(ok, msg) {
  results.push([ok, msg]);
  console.log(`${ok ? "PASS" : "FAIL"} ${msg}`);
}
async function visible(p, testId, timeout = 10000) {
  try { await p.page.getByTestId(testId).first().waitFor({ state: "visible", timeout }); return true; } catch { return false; }
}
async function hasText(p, text, timeout = 10000) {
  try { await p.page.getByText(text).first().waitFor({ state: "visible", timeout }); return true; } catch { return false; }
}
async function db(sql, args = []) {
  const c = new Client({ connectionString: DATABASE_URL });
  await c.connect();
  try { return (await c.query(sql, args)).rows; } finally { await c.end(); }
}
function summary() {
  const fails = results.filter((r) => !r[0]);
  console.log(`\n${results.length - fails.length}/${results.length} UI checks passed`);
  return fails.length;
}
module.exports = { launch, player, shot, check, visible, hasText, db, summary, get browser() { return browser; } };
