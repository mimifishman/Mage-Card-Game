const u = require("./common.cjs");
async function browse(p) {
  await p.page.getByTestId("browse-tables-button").click();
  await p.page.getByTestId("browse-back").waitFor({ timeout: 10000 });
  await p.page.waitForTimeout(1500);
}
(async () => {
  await u.launch();
  const g = await u.player("gina");
  const h = await u.player("hank");
  const i = await u.player("ivy");
  await browse(h);
  u.check(await u.visible(h, "open-tables-empty", 5000), "hank sees an empty table list");
  await browse(g);
  await g.page.getByTestId("host-seats-3").click();
  await u.shot(g, "c1-gina-host-panel");
  await g.page.getByTestId("host-table-button").click();
  await g.page.waitForURL(/waiting-room/, { timeout: 10000 });
  u.check(true, "gina hosts a 3-seat table and lands in the waiting room");
  await g.page.waitForTimeout(1500);
  await u.shot(g, "c2-gina-waiting-room");
  const card = h.page.locator('[data-testid^="open-table-"]').first();
  let appeared = false;
  try { await card.waitFor({ timeout: 8000 }); appeared = true; } catch {}
  u.check(appeared, "the table shows up live in hank's list without refreshing");
  const cardText = appeared ? await card.innerText() : "";
  console.log("card:", cardText.replace(/\s+/g, " "));
  u.check(/gina/.test(cardText) && /1 of 3 seats/.test(cardText), "card shows gina's table with 1 of 3 seats");
  await u.shot(h, "c3-hank-browse");
  await card.click();
  await h.page.waitForURL(/waiting-room/, { timeout: 10000 });
  await h.page.waitForTimeout(2000);
  const gt = await g.page.innerText("body");
  u.check(/hank/.test(gt), "gina sees hank sit down");
  await u.shot(h, "c4-hank-waiting-room");
  await u.shot(g, "c5-gina-two-seated");
  // hank stands up and sits again
  await h.page.getByTestId("leave-table-button").click();
  await h.page.getByTestId("quick-play-button").waitFor({ timeout: 10000 }).catch(() => {});
  await g.page.waitForTimeout(2000);
  u.check(!/hank/.test(await g.page.innerText("body")), "gina sees hank leave the table");
  await browse(i);
  await i.page.locator('[data-testid^="open-table-"]').first().click();
  await i.page.waitForURL(/waiting-room/, { timeout: 10000 });
  await browse(h);
  await h.page.locator('[data-testid^="open-table-"]').first().click();
  // full table starts on its own
  const ok = await Promise.all([g, h, i].map((p) => p.page.waitForURL((url) => url.pathname.endsWith("/match"), { timeout: 20000 }).then(() => true, () => false)));
  u.check(ok.every(Boolean), "the table starts by itself once the third seat fills");
  await g.page.waitForTimeout(3000);
  u.check(await u.visible(g, "turn-clock"), "the open-table match has a turn clock");
  const ids = [g, h, i].map((p) => new URL(p.page.url()).searchParams.get("matchId"));
  u.check(ids[0] && ids.every((x) => x === ids[0]), "all three are in the same match");
  await u.shot(g, "c6-gina-3p-match");
  await u.shot(i, "c6-ivy-3p-match");
  const fails = u.summary();
  await u.browser.close();
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
