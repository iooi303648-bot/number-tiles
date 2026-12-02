// 되돌리기 검사: node test/undo.js
// 내 차례에 행동 4번(새 줄 만들기 → 그 줄에 한 장 더 → 색깔순 → 숫자순)을 하고,
// 되돌리기를 누를 때마다 바로 전 모습으로 한 단계씩 돌아가는지 확인해요.
const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert");
const ROOT = path.join(__dirname, "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".txt": "text/plain" };
const OUT = process.env.OUT || path.join(__dirname, "shots");
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1366, height: 650 } });
  await ctx.route("http://localhost:8090/**", (r) => {
    const u = new URL(r.request().url());
    let f = path.join(ROOT, decodeURIComponent(u.pathname).replace(/^\/number-tiles/, ""));
    if (f.endsWith("/")) f += "index.html";
    if (!fs.existsSync(f)) return r.fulfill({ status: 404, body: "" });
    r.fulfill({ status: 200, contentType: TYPES[path.extname(f)] || "text/plain", body: fs.readFileSync(f) });
  });
  await ctx.route("https://www.gstatic.com/**", (r) => r.abort());
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto("http://localhost:8090/number-tiles/");
  await p.fill("#name", "검사");
  await p.click("#practice");
  await p.waitForSelector("#lobby:not(.hidden)");
  await p.click("#bot-remove");
  await p.click("#start");
  await p.waitForTimeout(4300);
  await p.waitForFunction(() => { const s = self.__nt.state; return s.phase === "play" && s.players[s.turn].id === self.__nt.myId; }, null, { timeout: 30000 });

  const look = () => p.evaluate(() => ({
    board: JSON.stringify(self.__nt.draft.board),
    rack: [...document.querySelectorAll("#rack .tile")].map((n) => n.dataset.id).join(","),
    undoOn: !document.querySelector("#undo").disabled,
  }));
  const steps = [await look()];
  console.log("처음: 되돌리기 버튼", steps[0].undoOn ? "켜짐" : "꺼짐");
  assert.ok(!steps[0].undoOn, "아무것도 안 했는데 되돌리기가 켜져 있음");

  // 1) 받침대 첫 타일로 새 줄
  await p.locator("#rack .tile").nth(0).click();
  await p.click(".newzone");
  steps.push(await look());
  // 2) 다음 타일을 그 줄에 더하기
  await p.locator("#rack .tile").nth(0).click();
  await p.locator(".set-plus").last().click();
  steps.push(await look());
  // 3) 색깔순 정리, 4) 숫자순 정리 (각각 한 번의 행동)
  await p.click("#sort-color");
  steps.push(await look());
  await p.click("#sort-num");
  steps.push(await look());
  await p.screenshot({ path: `${OUT}/undo-after-actions.png` });
  console.log("행동 뒤 판:", steps[steps.length - 1].board);

  // 되돌리기 한 번씩
  const expect = steps.slice(0, -1).reverse();
  let i = 0;
  for (const want of expect) {
    await p.click("#undo");
    const got = await look();
    i++;
    const ok = got.board === want.board && got.rack === want.rack;
    console.log(`되돌리기 ${i}번:`, ok ? "바로 전 모습으로 돌아감" : "틀림", got.board);
    assert.ok(ok, `되돌리기 ${i}번이 바로 전 모습이 아님`);
  }
  const last = await look();
  console.log("다 되돌린 뒤: 되돌리기 버튼", last.undoOn ? "켜짐" : "꺼짐");
  assert.ok(!last.undoOn);
  await p.screenshot({ path: `${OUT}/undo-all-back.png` });
  console.log("페이지 오류:", errors.length ? errors : "없음");
  await b.close();
})().catch((e) => { console.error("실패:", e.message); process.exit(1); });
