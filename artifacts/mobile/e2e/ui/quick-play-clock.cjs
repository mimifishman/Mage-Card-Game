const u = require("./common.cjs");
(async () => {
  await u.launch();
  await u.db("delete from match_players where user_id in (select id from users where provider_user_id in ('test_alice','test_bob'))").catch(() => {});
  const a = await u.player("alice");
  const b = await u.player("bob");
  await a.page.getByTestId("quick-play-button").click();
  await u.hasText(a, "Quick Play", 5000);
  await a.page.waitForTimeout(1500);
  await u.shot(a, "a1-alice-searching");
  await b.page.getByTestId("quick-play-button").click();
  await a.page.waitForURL(/match/, { timeout: 15000 });
  await b.page.waitForURL(/match/, { timeout: 15000 });
  const matchUrl = a.page.url();
  u.check(true, "Quick Play paired alice and bob into one match");
  u.check(await u.visible(a, "turn-clock"), "alice sees the turn clock");
  u.check(await u.visible(b, "turn-clock"), "bob sees the turn clock");
  await a.page.waitForTimeout(2500);
  const c1 = await a.page.getByTestId("turn-clock").innerText();
  await a.page.waitForTimeout(2000);
  const c2 = await a.page.getByTestId("turn-clock").innerText();
  console.log("clock:", JSON.stringify(c1), "->", JSON.stringify(c2));
  u.check(c1 !== c2, "the clock counts down");
  await u.shot(a, "a2-alice-match-clock");
  await u.shot(b, "a3-bob-match-clock");

  // bob drops (closes the app)
  await b.ctx.close();
  u.check(await u.visible(a, "reconnect-notice", 15000), "alice is told bob disconnected");
  await u.shot(a, "a4-alice-bob-disconnected");
  // bob comes back
  const b2ctx = await u.browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const b2 = { name: "bob", ctx: b2ctx, page: await b2ctx.newPage() };
  await b2.page.goto(`${process.env.WEB_URL ?? "https://localhost:8443"}/?u=bob`);
  await b2.page.getByText("Quick Play").first().waitFor({ timeout: 20000 });
  await b2.page.goto(matchUrl.replace(/\?.*/, "") + (matchUrl.includes("?") ? "?" + matchUrl.split("?")[1] : ""));
  await b2.page.waitForTimeout(4000);
  let gone = false;
  try { await a.page.getByTestId("reconnect-notice").waitFor({ state: "hidden", timeout: 15000 }); gone = true; } catch {}
  u.check(gone, "notice clears when bob reconnects");
  u.check(await u.visible(b2, "turn-clock"), "bob is back in the match with the clock");
  await u.shot(b2, "a5-bob-back");

  // Nobody moves: misses build up until someone forfeits (2 misses).
  u.check(await u.visible(a, "missed-turn-warning", 45000) || await u.visible(b2, "missed-turn-warning", 1000), "a missed-turn warning appears after a timeout");
  await u.shot(a, "a6-alice-missed-warning");
  await u.shot(b2, "a6-bob-missed-warning");
  await a.page.waitForURL(/game-over/, { timeout: 90000 }).catch(() => {});
  await b2.page.waitForURL(/game-over/, { timeout: 10000 }).catch(() => {});
  u.check(/game-over/.test(a.page.url()) && /game-over/.test(b2.page.url()), "both land on game over after the second miss");
  await a.page.waitForTimeout(2500);
  const ta = await a.page.innerText("body");
  const tb = await b2.page.innerText("body");
  console.log("alice game-over:", ta.replace(/\s+/g, " ").slice(0, 300));
  console.log("bob game-over:", tb.replace(/\s+/g, " ").slice(0, 300));
  u.check(/ran out of time|timed out|forfeit/i.test(ta) && /ran out of time|timed out|forfeit/i.test(tb), "game over explains the timeout forfeit");
  u.check(!/victory/i.test(ta + tb), "no one is shown as the winner");
  u.check(!/\bRematch\b/.test(ta) && !/\bRematch\b/.test(tb), "no Rematch button after a 1v1 forfeit (nobody left to rematch)");
  await u.shot(a, "a7-alice-game-over");
  await u.shot(b2, "a7-bob-game-over");
  const fails = u.summary();
  await u.browser.close();
  process.exit(fails ? 1 : 0);
})().catch(async (e) => { console.error(e); process.exit(2); });
