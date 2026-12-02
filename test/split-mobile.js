// 휴대폰에서 판의 줄 나누기 검사: node test/split-mobile.js
// 판에 줄이 많을 때, 이미 놓인 줄에서 타일을 떼어 새 줄로 옮길 수 있는지 봐요.
const { chromium, devices } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const R = require("../rules.js");
const ROOT = path.join(__dirname, "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".txt": "text/plain" };
const OUT = process.env.OUT || path.join(__dirname, "shots");
fs.mkdirSync(OUT, { recursive: true });
const T = (c, n, copy = 0) => copy * 52 + R.COLORS.indexOf(c) * 13 + (n - 1);

async function run(browser, label, opts) {
  const ctx = await browser.newContext(opts);
  await ctx.route("http://localhost:8090/**", (r) => {
    const u = new URL(r.request().url());
    let f = path.join(ROOT, decodeURIComponent(u.pathname).replace(/^\/number-tiles/, ""));
    if (f.endsWith("/")) f += "index.html";
    if (!fs.existsSync(f)) return r.fulfill({ status: 404, body: "" });
    r.fulfill({ status: 200, contentType: TYPES[path.extname(f)] || "text/plain", body: fs.readFileSync(f) });
  });
  await ctx.route("https://www.gstatic.com/**", (r) => r.abort());
  const p = await ctx.newPage();
  await p.goto("http://localhost:8090/number-tiles/");
  await p.fill("#name", "검사");
  await p.click("#practice");
  await p.waitForSelector("#lobby:not(.hidden)");
  await p.click("#bot-remove");
  await p.click("#set-time .seg-btn:nth-child(4)"); // 시간 없음
  await p.click("#start");
  await p.waitForTimeout(4300);
  // 판에 줄 8개 + 내 차례 + 처음 등록 끝난 상태로 만들기
  const board = [
    [3, 4, 5, 6, 7, 8, 9, 10].map((n) => T("r", n)),
    [1, 2, 3, 4, 5].map((n) => T("b", n)),
    [T("r", 11, 1), T("b", 11), T("k", 11)],
    [6, 7, 8, 9].map((n) => T("y", n)),
    [T("r", 2), T("b", 2, 1), T("y", 2), T("k", 2)],
    [9, 10, 11, 12, 13].map((n) => T("k", n)),
    [T("r", 13), T("b", 13), T("y", 13)],
    [5, 6, 7].map((n) => T("k", n)),
  ];
  await p.evaluate(async (board) => {
    const nt = self.__nt;
    await nt.net.update(nt.room, (s) => {
      const used = new Set(board.flat());
      const me = s.players.find((x) => x.id === nt.myId);
      const all = s.pool.concat(...s.players.map((x) => x.rack)).filter((t) => !used.has(t));
      s.players.forEach((x) => { x.rack = all.splice(0, x.id === nt.myId ? 12 : 10); x.opened = true; });
      s.pool = all;
      s.board = board;
      s.turn = s.players.indexOf(me);
      s.turnNo += 1;
      s.turnStart = Date.now();
      return s;
    });
  }, board);
  await p.waitForTimeout(800);
  await p.screenshot({ path: `${OUT}/split-${label}-1-board.png` });

  // 빨강 3~10 줄의 '8'을 눌러 고르기
  const target = T("r", 8);
  await p.locator(`#board .tile[data-id="${target}"]`).click();
  await p.waitForTimeout(300);
  await p.screenshot({ path: `${OUT}/split-${label}-2-selected.png` });
  const info = await p.evaluate(() => {
    const wrap = document.querySelector("#board-wrap").getBoundingClientRect();
    const zone = document.querySelector(".newzone");
    const z = zone ? zone.getBoundingClientRect() : null;
    return {
      selected: document.querySelectorAll("#board .tile.sel").length,
      zoneVisible: Boolean(z && z.bottom <= wrap.bottom && z.top >= wrap.top && z.height > 0),
      tile: getComputedStyle(document.querySelector("#board")).getPropertyValue("--bt"),
      boardScroll: document.querySelector("#board").scrollHeight > document.querySelector("#board").clientHeight,
    };
  });
  console.log(label, "고른 타일", info.selected, "· '새 줄' 칸 보임:", info.zoneVisible, "· 타일 크기", info.tile, "· 판이 넘침:", info.boardScroll);
  // 방법 1: 눌러서 고른 뒤 '새 줄' 칸 누르기
  await p.locator(".newzone").click();
  await p.waitForTimeout(300);
  const findSet = (t) => p.evaluate((t) => self.__nt.draft.board.find((set) => set.includes(t)), t);
  let after = await findSet(target);
  const tapOk = Boolean(after && after.length === 1);
  console.log(label, "눌러서 옮기기:", tapOk ? "새 줄로 분리됨" : "분리 못 함");
  await p.screenshot({ path: `${OUT}/split-${label}-3-after-tap.png` });
  await p.click("#undo");
  await p.waitForTimeout(200);

  // 방법 2: 손가락(또는 마우스)으로 끌어서 '새 줄' 칸에 놓기 — 진짜 터치 신호로
  const target2 = T("r", 9);
  const from = await p.locator(`#board .tile[data-id="${target2}"]`).boundingBox();
  const to = await p.locator(".newzone").boundingBox();
  const sx = from.x + from.width / 2, sy = from.y + from.height / 2, ex = to.x + to.width / 2, ey = to.y + to.height / 2;
  if (opts.hasTouch) {
    const cdp = await ctx.newCDPSession(p);
    const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
    await touch("touchStart", sx, sy);
    for (let i = 1; i <= 12; i++) { await touch("touchMove", sx + (ex - sx) * i / 12, sy + (ey - sy) * i / 12); await p.waitForTimeout(16); }
    await p.screenshot({ path: `${OUT}/split-${label}-4-dragging.png` });
    await touch("touchEnd", ex, ey);
  } else {
    await p.mouse.move(sx, sy); await p.mouse.down();
    await p.mouse.move(ex, ey, { steps: 12 }); await p.mouse.up();
  }
  await p.waitForTimeout(300);
  after = await findSet(target2);
  const dragOk = Boolean(after && after.length === 1);
  const ghosts = await p.evaluate(() => document.querySelectorAll(".ghost").length);
  console.log(label, "끌어서 옮기기:", dragOk ? "새 줄로 분리됨" : "분리 못 함", "· 떠 있는 타일", ghosts);
  await p.screenshot({ path: `${OUT}/split-${label}-5-after-drag.png` });
  await ctx.close();
  return tapOk && dragOk && ghosts === 0;
}

(async () => {
  const browser = await chromium.launch();
  const phone = await run(browser, "phone", { ...devices["iPhone 13"] });
  const cb = await run(browser, "chromebook", { viewport: { width: 1366, height: 650 } });
  console.log(phone && cb ? "통과" : "실패");
  await browser.close();
  if (!(phone && cb)) process.exit(1);
})().catch((e) => { console.error("실패:", e.message); process.exit(1); });
