const u = require("./common.cjs");
async function pair(n1, n2) {
  const a = await u.player(n1);
  const b = await u.player(n2);
  await a.page.getByTestId("quick-play-button").click();
  await a.page.waitForTimeout(1500);
  await b.page.getByTestId("quick-play-button").click();
  await a.page.waitForURL(/match/, { timeout: 15000 });
  await b.page.waitForURL(/match/, { timeout: 15000 });
  const matchId = new URL(a.page.url()).searchParams.get("matchId");
  return { a, b, matchId };
}
async function finishAsWin(matchId, winnerName) {
  const [w] = await u.db("select id from users where provider_user_id = $1", [`test_${winnerName}`]);
  await u.db("update matches set status='finished', winner_user_id=$2, end_reason='win', finished_at=now() where id=$1", [matchId, w.id]);
  await u.db("update match_players set result = case when user_id=$2 then 'win'::match_result else 'loss'::match_result end where match_id=$1 and result is null", [matchId, w.id]);
}
async function toGameOver(p) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline && !/game-over/.test(p.page.url())) {
    const btn = p.page.getByTestId("view-results-button");
    if (await btn.isVisible().catch(() => false)) await btn.click().catch(() => {});
    await p.page.waitForTimeout(500);
  }
  await p.page.waitForTimeout(1500);
  return /game-over/.test(p.page.url());
}
(async () => {
  await u.launch();
  // 1) Both accept
  {
    const { a, b, matchId } = await pair("carol", "dave");
    await finishAsWin(matchId, "carol");
    u.check((await toGameOver(a)) && (await toGameOver(b)), "both players reach game over");
    await u.shot(a, "b1-carol-victory");
    await a.page.getByText("Rematch", { exact: true }).click();
    u.check(await u.visible(b, "rematch-offer"), "dave sees a rematch offer");
    const offerText = await b.page.getByTestId("rematch-offer").innerText();
    console.log("dave offer:", offerText.replace(/\s+/g, " "));
    u.check(/carol wants a rematch/.test(offerText), "offer names carol");
    const waitText = await a.page.getByTestId("rematch-offer").innerText().catch(() => "");
    console.log("carol offer:", waitText.replace(/\s+/g, " "));
    u.check(/Waiting for dave/.test(waitText), "carol sees she is waiting for dave");
    await u.shot(a, "b2-carol-waiting");
    await u.shot(b, "b3-dave-offer");
    await b.page.getByText("Accept rematch", { exact: true }).click();
    await a.page.waitForURL((url) => /match/.test(url.pathname) && !url.pathname.includes("game-over") && url.searchParams.get("matchId") !== matchId, { timeout: 15000 }).catch(() => {});
    await b.page.waitForURL((url) => /match/.test(url.pathname) && !url.pathname.includes("game-over") && url.searchParams.get("matchId") !== matchId, { timeout: 15000 }).catch(() => {});
    const na = new URL(a.page.url()).searchParams.get("matchId");
    const nb = new URL(b.page.url()).searchParams.get("matchId");
    console.log("urls:", a.page.url(), b.page.url());
    u.check(!!na && na === nb && na !== matchId, "both go straight into the same new match");
    u.check(await u.visible(a, "turn-clock"), "the rematch has a turn clock");
    await u.shot(a, "b4-carol-rematch-started");
    await a.page.getByText("Quick Play").first().isVisible().catch(() => {});
    await u.db("update matches set status='abandoned' where id=$1", [na]).catch(() => {});
    await a.ctx.close(); await b.ctx.close();
  }
  // 2) One declines
  {
    const { a, b, matchId } = await pair("erin", "frank");
    await finishAsWin(matchId, "frank");
    await toGameOver(a); await toGameOver(b);
    await a.page.getByText("Rematch", { exact: true }).click();
    u.check(await u.visible(b, "rematch-offer"), "frank sees erin's offer");
    await b.page.getByTestId("back-to-lobby").click();
    u.check(await u.hasText(a, "frank declined the rematch", 8000), "erin is told frank declined");
    await u.shot(a, "b5-erin-declined");
    let backToLobby = false;
    try { await a.page.getByTestId("quick-play-button").waitFor({ timeout: 10000 }); backToLobby = true; } catch {}
    u.check(backToLobby, "erin is sent back to the lobby");
    await a.ctx.close(); await b.ctx.close();
  }
  const fails = u.summary();
  await u.browser.close();
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
