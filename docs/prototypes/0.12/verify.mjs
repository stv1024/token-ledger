// Run with Node 24 and a local Playwright Core installation. No server needed.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const browser = await chromium.launch();
const errors = [];
const page = await browser.newPage({ offline: true, colorScheme: "light" });
page.setDefaultTimeout(3000);
page.on("pageerror", error => errors.push(error.message));
page.on("request", request => {
  if (!request.url().startsWith("file:")) errors.push("External request");
});
page.on("console", msg => {
  if (msg.type() === "error") errors.push(msg.text());
});
const click = selector => page.locator(selector).first().click();
const press = key => page.keyboard.press(key);
const read = selector => page.locator(selector).innerText();
const count = selector => page.locator(selector).count();
const setWidth = width => page.setViewportSize({ width, height: 680 });
const open = () => page.goto(new URL("./index.html", import.meta.url).href);
const focusIs = selector => page.evaluate(s => document.activeElement.matches(s), selector);
const shot = async name => {
  if (!process.argv.includes("--capture")) return;
  const path = fileURLToPath(new URL("./evidence/" + name + ".jpg", import.meta.url));
  await page.screenshot({ path, fullPage: true, quality: 94 });
};

// Sample actual foreground/background pairs, including the colored marks.
// Layout errors include local overflow even if it does not widen the document.
let leastText = Infinity;
let leastMark = Infinity;
async function audit() {
  const result = await page.evaluate(() => {
    const luminance = rgb => {
      const [r,g,b] = rgb.match(/\d+/g).slice(0,3).map(x => {
        const s = Number(x) / 255;
        return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
      });
      return .2126 * r + .7152 * g + .0722 * b;
    };
    function background(el) {
      const color = getComputedStyle(el).backgroundColor;
      return color === "rgba(0, 0, 0, 0)" ? background(el.parentElement) : color;
    }
    const overflow = [];
    let text = Infinity, mark = Infinity;
    for (const el of document.querySelectorAll("body,body *")) {
      if (!el.getClientRects().length || el.closest(".sr,svg,option")) continue;
      if (el.clientWidth && el.scrollWidth > el.clientWidth + 1 && !el.matches("input,i")) {
        overflow.push(el.tagName + "." + el.className + " " + el.scrollWidth + "/" + el.clientWidth);
      }
      const colorMark = el.matches("i");
      if (!colorMark && !el.matches("input,select") &&
          ![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
      const style = getComputedStyle(el);
      const fg = luminance(colorMark ? style.backgroundColor : style.color);
      const bg = luminance(background(colorMark ? el.parentElement : el));
      const ratio = (Math.max(fg,bg) + .05) / (Math.min(fg,bg) + .05);
      if (colorMark) mark = Math.min(mark, ratio);
      else text = Math.min(text, ratio);
    }
    return { overflow, text, mark };
  });
  assert.deepEqual(result.overflow, []);
  assert.ok(result.text >= 4.5, "Text contrast " + result.text);
  assert.ok(result.mark >= 3, "Chart contrast " + result.mark);
  leastText = Math.min(leastText, result.text);
  leastMark = Math.min(leastMark, result.mark);
}

try {
  await setWidth(1100);
  await open();
  assert.equal(await count(".row"), 7);
  assert.deepEqual(await page.locator(".metrics strong").allTextContents(), ["≥2.02M","≈$11.22","≤77%"]);
  assert.deepEqual(await page.evaluate(() => {
    const s = rollup(inView().flatMap(item => item.rows));
    return [s.tokens, s.cost, s.turns, s.complete, s.priced, s.prompts, s.snapshots];
  }), [2026095,1122,29,20,24,28,1]);
  assert.deepEqual(await page.evaluate(() => [.7601,.9901,.994,.995].map(ratio =>
    hit({ratio,upper:true}))), ["≤77%","≤99.1%","≤99.4%","?"]);
  await audit();
  await shot("overview");
  await press("Tab");
  assert.ok(await focusIs("#theme"));
  await press("Enter");
  assert.equal(await page.getAttribute("html","data-theme"), "dark");
  for (let i = 0; i < 5; i++) await press("Tab");
  assert.ok(await focusIs("#coverage summary"));
  assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), "solid");
  await press("Space");
  assert.match(await read("#coverage"), /May 15, 2026/);
  assert.match(await read("#coverage"), /24 of 29 turns/);
  await press("Tab");
  assert.ok(await focusIs("#query"));
  await page.keyboard.type("ACME");
  assert.equal(await count(".row"), 5);
  await press("Tab");
  await press("ArrowDown");
  assert.equal(await page.inputValue("#sort"), "tokens");
  await press("Tab");
  await press("Enter");
  assert.equal(await page.locator(".row").first().getAttribute("data-index"), "3");
  assert.equal(await page.locator(".row").last().getAttribute("data-index"), "6");
  await audit();
  await shot("coverage");
  await press("Tab");
  await press("Enter");
  assert.ok(await focusIs("h1"));
  await press("Escape");
  assert.ok(await focusIs('[data-index="3"]'));
  assert.equal(await page.inputValue("#query"), "ACME");
  await page.fill("#query", "no-match");
  await click("#clear");
  assert.equal(await count(".row"), 7);
  await click("#coverage summary");
  await click('[data-index="0"]');
  const summary = await read("#summary");
  assert.equal(await count(".turn"), 5);
  await page.locator(".turn summary").first().press("Space");
  await page.locator("#more").press("Enter");
  assert.ok(await focusIs(".turn summary"));
  assert.equal(await count(".turn"), 10);
  assert.equal(await count(".turn[open]"), 1);
  await audit();
  await shot("detail");
  await click("#more");
  assert.equal(await count("#more"), 0);
  assert.equal(new Set(await page.locator(".number").allTextContents()).size, 12);
  assert.equal(await read("#summary"), summary);
  await click("#back");
  await click('[data-days="1"]');
  assert.match(await read('[data-index="4"]'), /\$0\.00/);
  assert.match(await read('[data-index="5"]'), /Unknown/);
  await click('[data-index="6"]');
  assert.equal(await count(".turn"), 0);
  assert.match(await read(".snapshot"), /\$5\.30/);
  await shot("snapshot");
  await click("#back");
  await click('[data-days="30"]');
  assert.equal(await count(".row"), 8);
  await click('[data-index="7"]');
  await click('[data-days="1"]');
  assert.match(await read("#summary"), /No records/);
  await click('[data-days="0"]');
  assert.equal(await count(".turn"), 1);
  await click("#back");
  await click("#preview summary");
  for (const key of ["model","workspace","provider","title"]) {
    await page.selectOption("#group",key);
    assert.ok(await count("#ranks .chart") > 1);
  }
  assert.ok(await count("#daily .chart") > 7);
  await audit();

  for (const width of [320,375,680,681,768,1100]) {
    await setWidth(width);
    for (const colorScheme of ["light","dark"]) {
      await page.emulateMedia({colorScheme});
      await open();
      await audit();
      if (width === 320 && colorScheme === "light") await shot("narrow");
      await click('[data-index="1"]');
      await page.locator(".turn summary").nth(1).press("Enter");
      assert.doesNotMatch(await read(".turn[open]"), /runtime|source|\$/i);
      assert.match(await read(".turn[open]"), /≤95%/);
      await audit();
      if (width === 375 && colorScheme === "dark") await shot("bound");
      await click("#coverage summary");
      await audit();
      await click("#back");
      await click('[data-index="5"]');
      assert.equal(await read(".metrics div:nth-child(2) strong"), "Unknown");
      assert.equal(await read(".unavailable"), "No usage data");
      await click(".unavailable");
      await audit();
      await click("#back");
      await click('[data-days="0"]');
      await click("#preview summary");
      await page.selectOption("#group", "title");
      await audit();
      await click('[data-index="7"]');
      await audit();
      await click("#back");
      await click('[data-index="0"]');
      await click(".turn summary");
      await click("#more");
      await audit();
    }
  }
  assert.deepEqual(errors, []);
  console.log("Chromium", browser.version(), "passed. Minimum contrast: text", leastText.toFixed(2), "marks", leastMark.toFixed(2));
} finally {
  await browser.close();
}
