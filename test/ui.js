// UI walk-through: node test/ui.js <host> <puppeteer-core path> <screenshot dir>
const [, , host, pp, out] = process.argv, puppeteer = require(pp), assert = require("node:assert");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const br = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
  const errors = [], p = await br.newPage();
  p.on("pageerror", (e) => errors.push(e.message)); p.on("console", (m) => m.type() === "error" && errors.push(m.text())); p.on("dialog", (d) => d.accept());
  p.on("response", (r) => r.status() > 399 && console.log(r.status(), r.request().method(), r.url()));
  await p.setViewport({ width: 1100, height: 850 });
  await p.goto(`http://${host}/`);
  await p.waitForSelector(".card");
  const click = async (t, root = "body") => { const ok = await p.evaluate((t, root) => { const b = [...document.querySelectorAll(root + " button")].find((b) => b.textContent === t && !b.disabled); b?.click(); return !!b; }, t, root); assert.ok(ok, "button " + t); await sleep(250); };
  const shot = (n) => p.screenshot({ path: `${out}/${n}.png` });
  await sleep(2500); await shot("library");
  await click("Draw", "nav");
  const px = async (x, y) => { const b = await (await p.$("#draw")).boundingBox(); return [b.x + (x + .5) * b.width / 16, b.y + (y + .5) * b.height / 16]; };
  const at = (x, y) => p.evaluate((x, y) => [...document.querySelector("#draw").getContext("2d").getImageData(x, y, 1, 1).data].slice(0, 3).join(), x, y);
  await click("Show on matrix");
  await p.mouse.move(...await px(0, 0)); await p.mouse.down(); await p.mouse.move(...await px(15, 15), { steps: 4 }); await p.mouse.up(); await sleep(400);
  assert.equal(await at(7, 7), "255,213,0");
  assert.ok((await (await fetch(`http://${host}/api/state`)).json()).live, "live");
  await click("Duplicate"); await click("Fill"); await p.mouse.click(...await px(12, 2)); await sleep(200);
  assert.equal(await at(14, 1), "255,213,0"); assert.equal(await at(1, 14), "0,0,0");
  await click("Undo"); assert.equal(await at(14, 1), "0,0,0"); await click("Redo"); assert.equal(await at(14, 1), "255,213,0");
  await click("Play", ".side"); await sleep(900); await click("Stop"); await shot("draw");
  await p.$eval('[aria-label="Animation name"]', (e) => { e.value = "UI test"; e.oninput({ target: e }); });
  await click("Save"); await sleep(1500);
  await p.reload(); await p.waitForSelector(".card");
  const card = (t) => p.evaluate((t) => { const c = [...document.querySelectorAll(".card")].find((c) => c.querySelector("h3").textContent === "UI test"); if (!c) return false; if (t) [...c.querySelectorAll("button")].find((b) => b.textContent === t).click(); return true; }, t);
  assert.ok(await card("Play")); await sleep(700); assert.match(await p.$eval("#status", (e) => e.textContent), /UI test/);
  await card("Delete"); await sleep(1500); assert.ok(!(await card()));
  await click("Resume playlist").catch(() => {});
  await click("Playlists", "nav"); await sleep(600); await shot("playlists");
  await click("Schedule", "nav"); await click("Add time"); await sleep(600); await shot("schedule"); await click("Delete", "#main"); await sleep(500);
  await click("Settings", "nav"); await shot("settings"); assert.equal((await p.$$("main input[type=range]")).length, 4);
  await p.setViewport({ width: 390, height: 800, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  for (const t of ["Library", "Draw", "Playlists"]) { await click(t, "nav"); await sleep(400); assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), t + " overflows"); await shot("m-" + t); }
  for (const wide of [false, true]) {
    await p.setViewport(wide ? { width: 1100, height: 1000 } : { width: 390, height: 800, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await click("Screens", "nav"); await sleep(3500); await shot((wide ? "" : "m-") + "screens");
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Screens overflows");
    await click("Games", "nav"); await click("Blocks"); await sleep(600);
    const key = async (k, ms = 80) => { await p.keyboard.down(k); await sleep(ms); await p.keyboard.up(k); await sleep(80); };
    await key("ArrowLeft"); await key("ArrowUp"); await key(" ");
    const b = await (await p.$(".key-R")).boundingBox(); await p.mouse.move(b.x + 20, b.y + 20); await p.mouse.down(); await sleep(400); await p.mouse.up();
    await shot((wide ? "" : "m-") + "games"); assert.match(await p.$eval("#status", (e) => e.textContent), /Blocks|·|playing/i);
    await click("Snake"); await click("Pong"); assert.ok(await p.$(".key-U")); await click("Quit"); await sleep(300);
    assert.equal((await (await fetch(`http://${host}/api/game`)).json()).game, null);
  }
  const c = await (await fetch(`http://${host}/api/config`)).json(); assert.equal(c.schedule.length, 0); assert.deepEqual(errors, []);
  await p.goto("http://glowflow.local/"); await p.waitForSelector(".card"); console.log("glowflow.local opens", p.url());
  console.log("UI ok; page errors:", errors); await br.close();
})().catch((e) => { console.error(e); process.exit(1); });
