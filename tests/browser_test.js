// Drives the real page in headless Chromium. External CDNs are unreachable in the sandbox,
// so this exercises the CSV path and the built-in fallback map.
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path");
const root = path.join(__dirname, "../site");
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const srv = http.createServer((q, r) => {
  const f = path.join(root, q.url === "/" ? "index.html" : q.url.split("?")[0]);
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { "content-type": mime[path.extname(f)] || "text/plain" }); r.end(fs.readFileSync(f));
}).listen(0, async () => {
  const url = "http://localhost:" + srv.address().port + "/";
  const out = process.env.OUT || "/tmp";
  const browser = await chromium.launch();
  let fail = 0; const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fail = 1; };
  try {
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    const page = await ctx.newPage();
    const errors = []; page.on("pageerror", e => errors.push(e.message));
    await page.route(/^https?:\/\/(?!localhost)/, r => r.abort());
    await page.goto(url);
    ok(await page.locator("#results").isHidden(), "results hidden before upload");
    ok((await page.locator("#criteria li").count()) === 6, "6 criteria listed in how-it-works");

    // bad file first
    fs.writeFileSync("/tmp/bad.csv", "a,b\n1,2\n");
    await page.setInputFiles("#file", "/tmp/bad.csv");
    await page.waitForSelector("#error:not([hidden])");
    ok(/missing column/.test(await page.textContent("#error")), "bad file gives a plain-English error");

    await page.setInputFiles("#file", process.argv[2] || "/tmp/raw_test.csv");
    await page.waitForSelector("#results:not([hidden])");
    ok((await page.locator(".card").count()) === 10, "10 result cards");
    ok((await page.locator("#error").isHidden()), "error cleared after good file");
    const names = await page.locator(".card h3").allTextContents();
    console.log("   top:", names.slice(0, 3).join(" | "));
    ok(names[0] === "Uplift Grand Preparatory", "rank 1 is Uplift Grand Preparatory");
    const funnel = (await page.locator("#funnel").innerText()).replace(/\s+/g, " ");
    console.log("   funnel:", funnel);
    ok(/866/.test(funnel) && /124/.test(funnel) && /27/.test(funnel) && /715/.test(funnel) && /307/.test(funnel), "funnel counts correct");
    ok((await page.locator("svg.fallback .pt").count()) === 10, "10 numbered map pins");
    ok((await page.locator("svg.fallback circle[fill='#1F4E9C']").count()) === 27, "27 already-served dots");
    await page.hover(".card[data-rank='3']");
    ok(await page.locator(".card[data-rank='3']").evaluate(e => e.classList.contains("hl")), "hover highlights card");
    ok(await page.locator("svg.fallback .pt[data-rank='3']").evaluate(e => e.classList.contains("hl")), "...and its map pin");
    await page.screenshot({ path: out + "/desktop.png", fullPage: false });

    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#dl-top")]);
    const csv = fs.readFileSync(await dl.path(), "utf8");
    ok(csv.split("\r\n").length === 11, "top-10 CSV has header + 10 rows");

    ok(errors.length === 0, "no page errors " + errors.join(";"));
    await ctx.close();

    const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
    const mp = await m.newPage(); await mp.route(/^https?:\/\/(?!localhost)/, r => r.abort());
    await mp.goto(url); await mp.setInputFiles("#file", process.argv[2] || "/tmp/raw_test.csv");
    await mp.waitForSelector("#results:not([hidden])");
    const sw = await mp.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    ok(sw[0] <= sw[1], "no horizontal scroll at phone width (" + sw.join("/") + ")");
    await mp.screenshot({ path: out + "/mobile.png", fullPage: true });
    await m.close();
  } catch (e) { console.log("FAIL exception", e); fail = 1; }
  await browser.close(); srv.close(); process.exit(fail);
});
