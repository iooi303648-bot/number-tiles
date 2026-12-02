// 공정함 검사: node test/fairness.js [차례 수]
// (test/fake/server.js 8091 을 먼저 켜 두어요)
// 방법: 친구들의 숨은 정보(받침대 타일 내용, 더미 순서, 처음 등록 여부)만 바꾸고
//       공개 정보(판, 장수, 차례, 시간)는 그대로 둔 채, 내 화면 전체(HTML)가 조금이라도 바뀌는지 봐요.
//       바뀌면 = 숨은 정보가 화면에 힌트로 새는 것.
// 이걸 로봇끼리 실제 게임을 진행하면서 여러 차례 되풀이해요.
const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert");
const R = require("../rules.js");
const Bot = require("../bot.js");
const TURNS = Number(process.argv[2] || 60);
const URL_ = "http://localhost:8090/number-tiles/";
const FAKE = "http://localhost:8091";
const fakeApp = fs.readFileSync(path.join(__dirname, "fake/firebase-app.js"), "utf8");
const fakeDb = fs.readFileSync(path.join(__dirname, "fake/firebase-database.js"), "utf8");
const errors = [];

async function newPlayer(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 650 } });
  await ctx.route("http://localhost:8090/**", (route) => {
    const u = new URL(route.request().url());
    let file = path.join(__dirname, "..", "..", decodeURIComponent(u.pathname));
    if (file.endsWith("/")) file += "index.html";
    if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: "" });
    const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".txt": "text/plain", ".png": "image/png" }[path.extname(file)] || "application/octet-stream";
    route.fulfill({ status: 200, contentType: type, body: fs.readFileSync(file) });
  });
  await ctx.route("https://www.gstatic.com/firebasejs/**", (route) => {
    route.fulfill({ status: 200, contentType: "text/javascript", body: route.request().url().includes("database") ? fakeDb : fakeApp });
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(URL_);
  await page.waitForSelector("#mode-badge.online");
  return page;
}
async function getRoom(code) {
  const r = await (await fetch(`${FAKE}/get?path=rooms/nt-${code}`)).json();
  return r.value ? JSON.parse(r.value.s) : null;
}
async function putRoom(code, s) {
  await fetch(`${FAKE}/set?path=rooms/nt-${code}`, { method: "POST", body: JSON.stringify({ value: { s: JSON.stringify(s), t: Date.now() } }) });
}
// 내 화면 전체 (남은 시간 숫자, 애니메이션 표시만 빼고)
const snapshot = (page) => page.evaluate(() => {
  const clone = document.querySelector("main").cloneNode(true);
  clone.querySelectorAll(".opp-timer").forEach((n) => n.remove());
  clone.querySelectorAll("#toast, #chat-peek").forEach((n) => n.remove());
  return clone.outerHTML.replace(/\s(fresh)\b/g, "");
});
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// 숨은 정보만 바꾸기: viewerId 를 뺀 사람들의 받침대 + 더미를 섞어서 다시 나눠요 (장수는 그대로)
function scrambleHidden(s, viewerId) {
  const others = s.players.filter((p) => p.id !== viewerId);
  const bag = shuffle(s.pool.concat(...others.map((p) => p.rack)));
  for (const p of others) { p.rack = bag.splice(0, p.rack.length); p.opened = !p.opened; }
  s.pool = bag;
  return s;
}

(async () => {
  const browser = await chromium.launch({ args: ["--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,BlockInsecurePrivateNetworkRequests"] });
  const pages = [await newPlayer(browser), await newPlayer(browser), await newPlayer(browser)];
  const names = ["가람", "나래", "다솜"];
  await pages[0].fill("#name", names[0]);
  await pages[0].click("#create");
  await pages[0].waitForSelector("#lobby:not(.hidden)");
  const code = await pages[0].evaluate(() => document.querySelector("#lobby-code").getAttribute("aria-label").slice(-4));
  for (let i = 1; i < 3; i++) {
    await pages[i].fill("#name", names[i]);
    await pages[i].waitForSelector(".room-item button");
    await pages[i].click(".room-item button");
    await pages[i].waitForSelector("#lobby:not(.hidden)");
  }
  await pages[0].click("#set-time .seg-btn:nth-child(4)"); // 시간 없음 (검사 중 시간 초과 방지)
  await pages[0].waitForTimeout(300);
  await pages[0].click("#start");
  await pages[0].waitForTimeout(4500);
  const ids = await Promise.all(pages.map((p) => p.evaluate(() => localStorage.getItem("nt-id"))));
  const pageOf = (id) => pages[ids.indexOf(id)];

  let checks = 0, leaks = [];
  for (let turn = 0; turn < TURNS; turn++) {
    let s = await getRoom(code);
    if (s.phase !== "play") break;
    // 지금 차례가 아닌 사람 화면 둘 다 검사
    for (const viewer of s.players.filter((p) => p.id !== R.currentPlayer(s).id)) {
      const page = pageOf(viewer.id);
      await page.waitForFunction(() => !/뽑았어요|넘겼어요|시간이 다/.test(document.querySelector("#board-note").textContent), null, { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(250);
      const before = await snapshot(page);
      await putRoom(code, scrambleHidden(JSON.parse(JSON.stringify(s)), viewer.id));
      await page.waitForTimeout(450);
      const after = await snapshot(page);
      checks++;
      if (before !== after) {
        let i = 0; while (before[i] === after[i]) i++;
        leaks.push({ turn, viewer: viewer.name, before: before.slice(i - 120, i + 80), after: after.slice(i - 120, i + 80) });
      }
      // 화면 어디에도 남의 받침대 타일 번호가 없어야 해요
      const cur = await getRoom(code);
      const hidden = cur.players.filter((p) => p.id !== viewer.id).flatMap((p) => p.rack).concat(cur.pool);
      const shown = await page.evaluate((h) => h.filter((t) => document.querySelector(`[data-id="${t}"]`)), hidden);
      assert.strictEqual(shown.length, 0, "남의 타일이 화면에 있음: " + shown);
      await putRoom(code, s); // 원래대로
      await page.waitForTimeout(150);
    }
    // 로봇 방법으로 한 차례 진행 (가끔은 실제 화면 버튼으로 뽑기)
    s = await getRoom(code);
    const cur = R.currentPlayer(s);
    const move = Bot.decide(s, cur.id);
    if (move.kind === "play") R.commitTurn(s, cur.id, move.board);
    else if (turn % 3 === 0) { await pageOf(cur.id).click("#draw"); await pageOf(cur.id).waitForTimeout(400); continue; }
    else R.drawTile(s, cur.id);
    await putRoom(code, s);
    await pages[0].waitForTimeout(300);
  }
  console.log(`검사 ${checks}번, 숨은 정보에 따라 화면이 달라진 경우 ${leaks.length}번`, leaks.slice(0, 5));
  console.log("페이지 오류:", errors.length ? errors : "없음");
  await browser.close();
  if (leaks.length) process.exit(1);
})().catch((e) => { console.error("실패:", e, errors); process.exit(1); });
