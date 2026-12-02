// 끌기 버그 검사: node test/drag.js
// 끌던 타일이 손을 뗀 뒤에도 화면에 떠 있는 일이 없는지, 여러 상황으로 확인해요.
const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".txt": "text/plain" };
const OUT = process.env.OUT || path.join(__dirname, "shots");
fs.mkdirSync(OUT, { recursive: true });

async function openPractice(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 650 } });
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
  await p.click("#bot-remove"); // 로봇 1명만 (내 차례가 빨리 오게)
  await p.click("#start");
  await p.waitForTimeout(4300);
  return p;
}
const myTurn = (p) => p.waitForFunction(() => { const s = self.__nt.state; return s.phase === "play" && s.players[s.turn].id === self.__nt.myId; }, null, { timeout: 30000 });
const ghosts = (p) => p.evaluate(() => document.querySelectorAll(".ghost").length);
const center = async (p, sel) => { const b = await p.locator(sel).first().boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };

// 페이지 안에서 손가락/마우스 신호를 직접 보내요
const fire = (p, type, x, y, pointerId, extra = {}) => p.evaluate(({ type, x, y, pointerId, extra }) => {
  const target = document.elementFromPoint(x, y) || document.body;
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId, pointerType: extra.pointerType || "touch", isPrimary: pointerId === 1, buttons: extra.buttons ?? 1 }));
}, { type, x, y, pointerId, extra });

(async () => {
  const browser = await chromium.launch();
  const p = await openPractice(browser);
  const results = [];
  const check = async (name) => {
    await p.waitForTimeout(150);
    const n = await ghosts(p);
    const lifted = await p.evaluate(() => document.querySelectorAll(".tile.lifted").length);
    results.push(`${n === 0 && lifted === 0 ? "통과" : "버그"} · ${name} (떠 있는 타일 ${n}, 흐린 타일 ${lifted})`);
    if (n) await p.screenshot({ path: `${OUT}/drag-bug-${results.length}.png` });
  };

  await myTurn(p);
  // 1) 보통으로 끌어서 새 줄에 놓기
  let a = await center(p, "#rack .tile");
  let z = await center(p, ".newzone");
  await p.mouse.move(a.x, a.y); await p.mouse.down();
  await p.mouse.move(a.x + 30, a.y - 40, { steps: 4 }); await p.mouse.move(z.x, z.y, { steps: 6 }); await p.mouse.up();
  await check("보통으로 끌어서 놓기");
  await p.click("#undo");

  // 2) 끄는 중에 두 번째 손가락이 닿음
  a = await center(p, "#rack .tile");
  const b = await center(p, "#rack .tile:nth-child(3)");
  await fire(p, "pointerdown", a.x, a.y, 11);
  await fire(p, "pointermove", a.x + 40, a.y - 60, 11);
  await fire(p, "pointerdown", b.x, b.y, 12);
  await fire(p, "pointerup", b.x, b.y, 12, { buttons: 0 });
  await fire(p, "pointermove", z.x, z.y, 11);
  await fire(p, "pointerup", z.x, z.y, 11, { buttons: 0 });
  await check("끄는 중에 다른 손가락이 닿음");
  await p.click("#undo").catch(() => {});

  // 3) 손을 뗀 신호가 안 옴 (창 밖에서 마우스를 뗌) → 다음에 다시 누름
  a = await center(p, "#rack .tile");
  await fire(p, "pointerdown", a.x, a.y, 1, { pointerType: "mouse" });
  await fire(p, "pointermove", a.x + 50, a.y - 80, 1, { pointerType: "mouse" });
  await fire(p, "pointermove", z.x, z.y, 1, { pointerType: "mouse", buttons: 0 }); // 버튼은 이미 떼어진 채 돌아옴
  await check("창 밖에서 마우스를 뗀 뒤 돌아옴");
  await fire(p, "pointerdown", a.x, a.y, 1, { pointerType: "mouse" });
  await fire(p, "pointerup", a.x, a.y, 1, { pointerType: "mouse", buttons: 0 });
  await check("그다음 다시 누름");

  // 4) 끄는 중에 오른쪽 클릭 메뉴 / 다른 창으로 이동
  a = await center(p, "#rack .tile");
  await fire(p, "pointerdown", a.x, a.y, 1, { pointerType: "mouse" });
  await fire(p, "pointermove", a.x + 50, a.y - 80, 1, { pointerType: "mouse" });
  await p.evaluate(() => window.dispatchEvent(new Event("blur")));
  await check("끄는 중에 다른 창으로 이동");

  console.log(results.join("\n"));
  await browser.close();
})().catch((e) => { console.error("실패:", e); process.exit(1); });
