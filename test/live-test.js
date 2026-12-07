// Live test for ManhuaFastScript.js.
//
// Loads the real plugin script into a minimal Grayjay-like runtime whose
// http.GET / http.POST make REAL synchronous requests (via curl), then drives
// the same calls Grayjay makes: getHome, isChannelUrl, getChannel,
// getChannelContents, searchChannels, and opening a chapter link.
//
// Usage (from this folder):
//   npm install
//   node live-test.js                 # tests every provider, reports which are reachable
//   node live-test.js ManhuaPlus      # only one provider
//
// A provider that answers with a Cloudflare challenge is reported as BLOCKED
// (the site works, but not for this network/client) rather than as a plugin bug.

"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { execFileSync } = require("child_process");
const { DOMParser } = require("linkedom");

const SCRIPT = path.join(__dirname, "..", "ManhuaFastScript.js");
const CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "ManhuaFastConfig.json"), "utf8"));
// Grayjay sends its own User-Agent when the plugin sets none.
const DEFAULT_UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";

// ---------- minimal Grayjay runtime ----------

const sentUserAgents = new Set();
let requestCount = 0;
const requestedHosts = new Set();

function syncRequest(method, url, body, headers) {
  requestedHosts.add(new URL(url).hostname);
  const args = ["-s", "-L", "--max-time", "30", "-X", method, "-w", "\n__STATUS__%{http_code}", "-o", "-"];
  const h = Object.assign({ "User-Agent": DEFAULT_UA }, headers || {});
  for (const k of Object.keys(h)) args.push("-H", k + ": " + h[k]);
  if (method === "POST") args.push("--data-binary", body || "");
  args.push(url);
  let out;
  try {
    out = execFileSync("curl", args, { maxBuffer: 64 * 1024 * 1024 }).toString("utf8");
  } catch (e) {
    throw new Error("network error for " + url + ": " + e.message);
  }
  const i = out.lastIndexOf("\n__STATUS__");
  const code = parseInt(out.substring(i + 11), 10);
  return { code, body: out.substring(0, i), url, isOk: code >= 200 && code < 300, headers: {} };
}

// rewrite: optional { from, to } host swap, to drive one site's code path with
// another site's live pages (requests to `from` go to `to`, and back in bodies).
function makeRuntime(logs, rewrite) {
  const swap = (str, a, b) => (rewrite ? str.split(a).join(b) : str);
  const send = (method, url, body, headers) => {
    requestCount++; sentUserAgents.add((headers || {})["User-Agent"]);
    const r = syncRequest(method, swap(url, rewrite && rewrite.from, rewrite && rewrite.to), body, headers);
    if (rewrite) r.body = swap(r.body, rewrite.to, rewrite.from);
    return r;
  };
  // Same shape as Grayjay's source.js
  class CaptchaRequiredException extends Error {
    constructor(url, body) {
      super(JSON.stringify({ plugin_type: "CaptchaRequiredException", url, body }));
      this.plugin_type = "CaptchaRequiredException"; this.url = url; this.body = body;
    }
  }
  class ScriptException extends Error { constructor(m) { super(m); this.plugin_type = "ScriptException"; } }
  class PlatformID { constructor(platform, value, pluginId, claimType) { Object.assign(this, { platform, value, pluginId, claimType }); } }
  class PlatformAuthorLink { constructor(id, name, url, thumbnail, subscribers, membershipUrl) { Object.assign(this, { id, name, url, thumbnail, subscribers, membershipUrl }); } }
  class PlatformPost { constructor(o) { Object.assign(this, o); this.plugin_type = "PlatformPost"; this.contentType = 2; } }
  class PlatformPostDetails extends PlatformPost { constructor(o) { super(o); this.plugin_type = "PlatformPostDetails"; } }
  class PlatformChannel { constructor(o) { Object.assign(this, o); this.plugin_type = "PlatformChannel"; } }
  class Thumbnails { constructor(t) { this.sources = t ?? []; } }
  class Thumbnail { constructor(url, quality) { this.url = url ?? ""; this.quality = quality ?? 0; } }
  class PlatformNestedMediaContent {
    constructor(o) {
      Object.assign(this, o); this.contentType = 11; this.plugin_type = "PlatformNestedMediaContent";
      this.contentThumbnails = o.contentThumbnails ?? new Thumbnails();
    }
  }
  class ContentPager { constructor(results, hasMore, context) { Object.assign(this, { results, hasMore, context }); } }
  class ChannelPager extends ContentPager {}
  const parser = new DOMParser();
  const ctx = {
    source: {},
    http: {
      GET: (url, headers) => send("GET", url, null, headers),
      POST: (url, body, headers) => send("POST", url, body, headers),
    },
    domParser: { parseFromString: (html) => parser.parseFromString(html, "text/html") },
    log: (m) => logs.push(String(m)),
    console: { log: (m) => logs.push(String(m)) },
    Type: { Feed: { Mixed: "MIXED" }, Order: { Chronological: "CHRONOLOGICAL" }, Text: { HTML: 1 } },
    ScriptException, CaptchaRequiredException, PlatformID, PlatformAuthorLink, PlatformPost, PlatformPostDetails,
    PlatformChannel, ContentPager, ChannelPager, Thumbnails, Thumbnail, PlatformNestedMediaContent,
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(SCRIPT, "utf8"), ctx, { filename: "ManhuaFastScript.js" });
  return ctx;
}

// ---------- tiny test runner ----------

let failures = 0;
function check(cond, msg) {
  if (cond) console.log("    ok   " + msg);
  else { failures++; console.log("    FAIL " + msg); }
  return cond;
}

const READER_FILE = path.join(__dirname, "..", "reader.html");
const readerChecks = []; // reader URLs to open in a real browser at the end

// Selected chapter of a reader link (see reader.html for the format)
function parseReader(link) {
  const q = new URLSearchParams(link.split("#")[1] || "");
  let count = 0; while (q.has("o" + count)) count++;
  const sel = parseInt(q.get("s") || "0", 10);
  const prefix = q.get("p" + sel) || "";
  return { q, count, sel, url: q.get("o" + sel) || q.get("o"),
    images: (q.get("i" + sel) || "").split("|").filter(Boolean).map((x) => prefix + x) };
}

function runProvider(name, index) {
  console.log("\n=== " + name + " (site index " + index + ") ===");
  const logs = [];
  const rt = makeRuntime(logs);
  const src = rt.source;
  src.enable({ id: CONFIG.id }, { site: String(index) }, null);

  // Reachability first, so a blocked site isn't reported as a parsing bug.
  const base = vm.runInContext("PROVIDERS[" + index + "].baseUrl", rt);
  const probe = syncRequest("GET", base + "/", null, { "User-Agent": CONFIG.captcha.userAgent });
  if (/Just a moment|challenge-platform/.test(probe.body) && (probe.code === 403 || probe.code === 503)) {
    console.log("    BLOCKED " + base + " answers HTTP " + probe.code + " with a Cloudflare challenge from this network");
    // The plugin must hand this to Grayjay's captcha flow, not fail with a generic error.
    const expectCaptcha = (label, fn) => {
      try { fn(); check(false, label + " should have requested a captcha"); }
      catch (e) {
        check(e.plugin_type === "CaptchaRequiredException" && e.url && e.url.indexOf(base + "/") === 0,
          label + " -> CaptchaRequiredException(" + (e.url || e.message) + ")");
      }
    };
    expectCaptcha("getHome", () => src.getHome(null));
    expectCaptcha("searchChannels", () => src.searchChannels("martial peak", null));
    expectCaptcha("old ManhuaFast subscription", () =>
      src.getChannelContents("https://manhuafast.com/manga/martial-peak/", "MIXED", "CHRONOLOGICAL", [], null));
    check(!/"manhuaus\|martial-peak":""/.test(src.saveState()) && JSON.parse(src.saveState()).migrations, "a captcha is not remembered as 'manga not found'");
    return "blocked (captcha flow verified)";
  }
  if (probe.code !== 200) {
    console.log("    DOWN " + base + " answers HTTP " + probe.code);
    return "down";
  }

  try {
    // 1. Home feed
    const home = src.getHome(null);
    const posts = home.results;
    check(posts.length > 0, "getHome returned " + posts.length + " chapter posts");
    const p0 = posts[0];
    check(p0 && p0.name && p0.author && p0.author.name, "first post: \"" + (p0 && p0.author.name) + "\" — " + (p0 && p0.name));
    check(p0 && p0.id.value.indexOf(base + "/manga/") === 0, "post id is a chapter URL on " + base + ": " + (p0 && p0.id.value));
    check(posts.every((p) => p.author.thumbnail), "every home post has a thumbnail");

    // 2. Channel URL recognition
    const mangaUrl = p0.author.url;
    check(src.isChannelUrl(mangaUrl), "isChannelUrl(" + mangaUrl + ")");
    check(!src.isChannelUrl(p0.id.value), "isChannelUrl rejects a chapter URL");
    check(!src.isChannelUrl("https://example.com/manga/foo/"), "isChannelUrl rejects foreign hosts");

    // 3. Channel
    const ch = src.getChannel(mangaUrl);
    check(ch.name && ch.name.length > 0, "getChannel name: \"" + ch.name + "\"");
    check(!!ch.thumbnail, "getChannel thumbnail: " + ch.thumbnail);
    check(ch.url === mangaUrl, "getChannel keeps the subscribed URL");

    // 4. Chapters, "Post" mode (previous behaviour): PlatformPostDetails with a link
    src.enable({ id: CONFIG.id }, { site: String(index), chapterStyle: "1" }, null);
    const postItems = src.getChannelContents(mangaUrl, "MIXED", "CHRONOLOGICAL", [], null).results;
    check(postItems.length > 0 && postItems.every((c) => c.plugin_type === "PlatformPostDetails"),
      "post mode: " + postItems.length + " PlatformPostDetails chapters");
    const c0 = postItems[0];
    check(c0 && c0.url.indexOf(mangaUrl) === 0, "newest chapter: " + (c0 && c0.name) + " -> " + (c0 && c0.url));
    check(c0 && c0.datetime > 0, "chapter has a release time (" + (c0 && new Date(c0.datetime * 1000).toISOString()) + ")");
    const postLink = (c0.content.match(/href="([^"]+)"/) || [])[1] || "";
    check(postLink.indexOf("#o=" + encodeURIComponent(c0.url)) > 0, "chapter body links to the chapter (via reader.html forward)");
    check(postItems.every((c) => !src.isContentDetailsUrl((c.content.match(/href="([^"]+)"/) || [])[1])),
      "no post links to a URL the plugin claims (Grayjay would open it in the video player)");

    // 5. Chapters, "In-app reader" mode (default): nested items opening reader.html
    src.enable({ id: CONFIG.id }, { site: String(index) }, null);
    const chapters = src.getChannelContents(mangaUrl, "MIXED", "CHRONOLOGICAL", [], null).results;
    check(chapters.length === postItems.length && chapters.every((c) => c.contentType === 11),
      "reader mode (default): " + chapters.length + " nested chapters");
    const readerBase = vm.runInContext("READER_URL", rt);
    const prefetch = vm.runInContext("READER_PREFETCH", rt);
    const page = syncRequest("GET", c0.url, null, { Referer: base + "/" });
    const pageDoc = new DOMParser().parseFromString(page.body, "text/html");
    const siteImgs = pageDoc.querySelectorAll(".reading-content img").length;
    const r0 = parseReader(chapters[0].contentUrl);
    check(chapters[0].contentUrl.indexOf(readerBase + "#") === 0 && r0.images.length === siteImgs && siteImgs > 0,
      "newest chapter opens the reader with all " + r0.images.length + " pages (site page has " + siteImgs + ")");
    check(r0.images.every((u) => /^https:\/\/\S+$/.test(u)), "page URLs are clean absolute URLs (" + r0.images[0] + ")");
    check(chapters[0].contentUrl.length < 20000, "reader link length " + chapters[0].contentUrl.length + " chars");
    check(r0.sel === 0 && r0.count === Math.min(prefetch, chapters.length),
      "reader link carries the newest " + r0.count + " chapters, opens #" + r0.sel);
    const r1 = parseReader(chapters[1].contentUrl);
    check(r1.sel === 1 && r1.url === chapters[1].url && r1.images.length > 0, chapters[1].name + " opens the same reader at its own chapter");
    check(chapters.length <= prefetch || r0.q.get("x") === chapters[prefetch].url,
      "'Previous' past the oldest listed chapter goes to " + r0.q.get("x"));
    check(chapters.slice(0, prefetch).every((c) => c.contentUrl.indexOf(readerBase) === 0),
      "newest " + prefetch + " chapters open the reader");
    check(chapters.length <= prefetch || chapters[prefetch].contentUrl === readerBase + "#o=" + encodeURIComponent(chapters[prefetch].url),
      "older chapters forward to the site's page (" + (chapters[prefetch] ? chapters[prefetch].contentUrl : "-") + ")");
    check(chapters.every((c) => !src.isContentDetailsUrl(c.contentUrl)),
      "no item links to a URL the plugin claims (Grayjay would open it in the video player)");

    // 5b. Items saved by older versions: Grayjay asks for the chapter URL
    check(src.isContentDetailsUrl(c0.url) && !src.isContentDetailsUrl(mangaUrl), "isContentDetailsUrl: chapter yes, manga no");
    const det = src.getContentDetails(c0.url);
    const detLink = (det.content.match(/href="([^"]+)"/) || [])[1] || "";
    check(det.plugin_type === "PlatformPostDetails" && parseReader(detLink).images.length === siteImgs,
      "old cached chapter loads: \"" + det.name + "\" by \"" + det.author.name + "\", reader link with " + parseReader(detLink).images.length + " pages");
    readerChecks.push({ name: name + ", forward to site page", forward: chapters[prefetch] ? chapters[prefetch].url : c0.url });
    check(chapters[0].contentThumbnails.sources.length === 1, "nested item shows the manga cover");
    check(!!JSON.parse(src.saveState()).images[c0.url], "page list cached in saveState");
    const reqBefore = requestCount;
    src.getChannelContents(mangaUrl, "MIXED", "CHRONOLOGICAL", [], null);
    check(requestCount - reqBefore <= 2, "refresh reuses cached page lists (" + (requestCount - reqBefore) + " requests)");
    readerChecks.push({ name, link: chapters[0].contentUrl, pages: r0.images.length, count: r0.count, older: r0.q.get("x") });

    // 6. Search finds the same manga
    const query = ch.name.split(/\s+/).slice(0, 3).join(" ");
    const found = src.searchChannels(query, null).results;
    check(found.some((c) => c.url === mangaUrl), "searchChannels(\"" + query + "\") finds " + mangaUrl + " (" + found.length + " results)");

    // 7. A subscription made on ManhuaFast (retired) loads from this provider
    {
      const slug = mangaUrl.split("/manga/")[1];
      const oldSub = "https://manhuafast.com/manga/" + slug;
      const migrated = src.getChannelContents(oldSub, "MIXED", "CHRONOLOGICAL", [], null).results;
      check(migrated.length > 0 && migrated[0].url.indexOf(base) === 0,
        "old ManhuaFast subscription " + oldSub + " loads " + migrated.length + " chapters from " + name);
      check(migrated.length > 0 && migrated[0].author.url === oldSub, "…and keeps its subscription identity");
      const key = vm.runInContext("PROVIDERS[" + index + "].key", rt) + "|" + slug.replace(/\/$/, "");
      check(!!JSON.parse(src.saveState()).migrations[key], "saveState remembers the mapping (" + key + ")");
      const oldChapter = "https://manhuafast.com/manga/" + slug + c0.url.split("/").slice(-2).join("/");
      const oldDet = src.getContentDetails(oldChapter);
      check(parseReader((oldDet.content.match(/href="([^"]+)"/) || [])[1] || "").url === c0.url,
        "old ManhuaFast chapter " + oldChapter + " is read from " + name);
      try {
        src.getChannelContents("https://manhuafast.com/manga/no-such-manga-xyz-123/", "MIXED", "CHRONOLOGICAL", [], null);
        check(false, "missing manga should give an error");
      } catch (e) {
        check(/offline and 'no-such-manga-xyz-123' was not found on/.test(e.message), "manga missing on " + name + ": " + e.message);
      }
    }
  } catch (e) {
    failures++;
    console.log("    FAIL threw: " + e.message);
    console.log("    last plugin log lines:\n      " + logs.slice(-8).join("\n      "));
  }
  return "tested";
}

const only = process.argv[2];
const names = CONFIG.settings.find((s) => s.variable === "site").options;
const summary = {};
names.forEach((n, i) => {
  if (only && only.toLowerCase() !== n.toLowerCase()) return;
  summary[n] = runProvider(n, i);
});

// ManhuaUS can't be reached from here (Cloudflare), so its code path runs on
// ManhuaPlus pages served under ManhuaUS addresses.
function checkManhuaUSPath() {
  console.log("\n=== ManhuaUS chapters (simulated with ManhuaPlus pages) ===");
  const rt = makeRuntime([], { from: "manhuaus.com", to: "manhuaplus.com" });
  const src = rt.source;
  src.enable({ id: CONFIG.id }, { site: "0" }, null);
  const home = src.getHome(null).results;
  const mangaUrl = home[0].author.url;
  check(mangaUrl.indexOf("https://manhuaus.com/manga/") === 0, "home feed on manhuaus.com: " + mangaUrl);
  const before = requestCount;
  const items = src.getChannelContents(mangaUrl, "MIXED", "CHRONOLOGICAL", [], null).results;
  const readerBase = vm.runInContext("READER_URL", rt);
  check(items.length > 0 && items.every((c) => c.contentUrl === readerBase + "#o=" + encodeURIComponent(c.url)),
    items.length + " chapters open the ManhuaUS page in Grayjay's browser (" + items[0].contentUrl + ")");
  check(requestCount - before === 2, "no chapter pages fetched for ManhuaUS (" + (requestCount - before) + " requests: manga page + chapter list)");
  const det = src.getContentDetails(items[0].url);
  check(/Open chapter<\/a>/.test(det.content) && det.content.indexOf("#o=" + encodeURIComponent(items[0].url)) > 0,
    "old cached ManhuaUS chapter links to the site's page");
}

async function checkReaderPages() {
  if (readerChecks.length === 0) return;
  let chromium;
  try { ({ chromium } = require("playwright")); } catch (e) { console.log("\n(playwright not installed: reader page not checked)"); return; }
  const browser = await chromium.launch();
  {
    console.log("\n=== reader.html with images it can't load ===");
    // Real ManhuaUS image addresses: Cloudflare answers them with a 403 challenge
    const target = "https://manhuaplus.com/manga/i-am-the-fated-villain/";
    const hash = "m=Test&s=0&t0=Chapter%201&o0=" + encodeURIComponent(target) +
      "&p0=" + encodeURIComponent("https://manhuaus.com/wp-content/uploads/WP-manga/data/") + "&i0=01.jpg|02.jpg|03.jpg";
    const pg = await browser.newPage();
    await pg.goto("file://" + READER_FILE + "#" + hash);
    await pg.waitForURL(target, { timeout: 30000, waitUntil: "commit" }).catch(() => {});
    check(pg.url() === target, "falls back to the chapter page (" + pg.url() + ")");
    await pg.close();
  }
  for (const rc of readerChecks) {
    console.log("\n=== reader.html (" + rc.name + ") ===");
    if (rc.forward) {
      const pg = await browser.newPage();
      await pg.goto("file://" + READER_FILE + "#o=" + encodeURIComponent(rc.forward), { waitUntil: "commit" }).catch(() => {});
      await pg.waitForURL(rc.forward, { timeout: 30000, waitUntil: "commit" }).catch(() => {});
      check(pg.url() === rc.forward, "reader.html#o=… forwards to " + pg.url());
      await pg.close();
      continue;
    }
    // Same page as on GitHub Pages, loaded from this checkout with the plugin's hash
    const local = "file://" + READER_FILE + "#" + rc.link.split("#")[1];
    const pg = await browser.newPage({ viewport: { width: 412, height: 860 } });
    await pg.goto(local);
    await pg.waitForFunction(() => document.querySelectorAll("#pages img.loaded").length >= 2, null, { timeout: 30000 }).catch(() => {});
    const info = await pg.evaluate(() => ({
      imgs: document.querySelectorAll("#pages img").length,
      loaded: [...document.querySelectorAll("#pages img")].filter((i) => i.complete && i.naturalWidth > 0).length,
      title: document.getElementById("title").textContent,
      prev: document.getElementById("prev").href, nextHidden: document.getElementById("next").hidden,
    }));
    check(info.imgs === rc.pages, "shows " + info.imgs + " pages for \"" + info.title + "\"");
    check(info.loaded >= 2, info.loaded + " pages loaded so far (rest load lazily while scrolling)");
    const y0 = await pg.evaluate(() => scrollY);
    await pg.mouse.click(200, 700); await pg.waitForTimeout(900);
    const y1 = await pg.evaluate(() => scrollY);
    check(y1 - y0 > 600, "tap on the lower part scrolls down (" + y0 + " -> " + y1 + ")");
    await pg.mouse.click(200, 700); await pg.waitForTimeout(900);
    const y2 = await pg.evaluate(() => scrollY);
    await pg.mouse.click(200, 100); await pg.waitForTimeout(900);
    const y3 = await pg.evaluate(() => scrollY);
    check(y2 > y1 && y3 < y2, "tap again scrolls further (" + y2 + "), tap on the top part scrolls back (" + y3 + ")");
    check(info.nextHidden && info.prev.indexOf("reader.html#") >= 0, "'Next' hidden on newest chapter, 'Previous' stays in the reader");
    // Previous/next only change the hash: the page must redraw for the other chapter
    await pg.evaluate(() => scrollTo(0, 1500));
    await pg.click("#prev");
    await pg.waitForFunction((t) => document.getElementById("title").textContent !== t, info.title, { timeout: 10000 }).catch(() => {});
    const after = await pg.evaluate(() => ({ title: document.getElementById("title").textContent, y: scrollY,
      imgs: document.querySelectorAll("#pages img").length, next: document.getElementById("next").hidden ? "" : document.getElementById("next").href }));
    check(after.title !== info.title && after.imgs > 0 && after.y === 0,
      "'Previous' opens \"" + after.title + "\" (" + after.imgs + " pages, back at the top)");
    check(after.next.indexOf("reader.html#") >= 0, "…and its 'Next' stays in the reader");
    await pg.click("#next");
    await pg.waitForFunction((t) => document.getElementById("title").textContent === t, info.title, { timeout: 10000 }).catch(() => {});
    check(await pg.evaluate(() => document.getElementById("title").textContent) === info.title, "'Next' returns to \"" + info.title + "\"");
    // Step back to the oldest listed chapter: its "Previous" is the site page before it
    for (let k = 1; k < rc.count; k++) { await pg.click("#prev"); await pg.waitForTimeout(300); }
    const last = await pg.evaluate(() => ({ title: document.getElementById("title").textContent, prev: document.getElementById("prev").href }));
    check(last.prev === rc.older, "oldest listed chapter \"" + last.title + "\": 'Previous' goes to the site (" + last.prev + ")");
    await pg.close();
  }
  await browser.close();
}

(async () => {
if (!only || only.toLowerCase() === "manhuaus") {
  try { checkManhuaUSPath(); } catch (e) { failures++; console.log("    FAIL threw: " + e.message); }
}
await checkReaderPages();

console.log("\n=== ManhuaFast retired ===");
check(![...requestedHosts].some((h) => h.indexOf("manhuafast") >= 0), "no request went to ManhuaFast (hosts: " + [...requestedHosts].join(", ") + ")");
check(!CONFIG.allowUrls.some((u) => u.indexOf("manhuafast") >= 0), "manhuafast removed from allowUrls");

console.log("\n=== User-Agent ===");
check(sentUserAgents.size === 1 && sentUserAgents.has(CONFIG.captcha.userAgent),
  "every plugin request sent the captcha User-Agent (" + [...sentUserAgents].join(" | ") + ")");

console.log("\n=== summary ===");
for (const n of Object.keys(summary)) console.log("  " + n + ": " + summary[n]);
const tested = Object.values(summary).filter((s) => s !== "down").length;
if (tested === 0) { console.log("No provider was reachable from this network — nothing tested."); process.exit(2); }
console.log(failures === 0 ? "ALL CHECKS PASSED" : failures + " CHECK(S) FAILED");
process.exit(failures === 0 ? 0 : 1);
})();
