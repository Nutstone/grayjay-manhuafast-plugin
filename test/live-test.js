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

function syncRequest(method, url, body, headers) {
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

function makeRuntime(logs) {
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
  class ContentPager { constructor(results, hasMore, context) { Object.assign(this, { results, hasMore, context }); } }
  class ChannelPager extends ContentPager {}
  const parser = new DOMParser();
  const ctx = {
    source: {},
    http: {
      GET: (url, headers) => { sentUserAgents.add((headers || {})["User-Agent"]); return syncRequest("GET", url, null, headers); },
      POST: (url, body, headers) => { sentUserAgents.add((headers || {})["User-Agent"]); return syncRequest("POST", url, body, headers); },
    },
    domParser: { parseFromString: (html) => parser.parseFromString(html, "text/html") },
    log: (m) => logs.push(String(m)),
    console: { log: (m) => logs.push(String(m)) },
    Type: { Feed: { Mixed: "MIXED" }, Order: { Chronological: "CHRONOLOGICAL" }, Text: { HTML: 1 } },
    ScriptException, CaptchaRequiredException, PlatformID, PlatformAuthorLink, PlatformPost, PlatformPostDetails,
    PlatformChannel, ContentPager, ChannelPager,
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

function runProvider(name, index) {
  console.log("\n=== " + name + " (provider index " + index + ") ===");
  const logs = [];
  const rt = makeRuntime(logs);
  const src = rt.source;
  src.enable({ id: CONFIG.id }, { provider: String(index) }, null);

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

    // 4. Chapters (ajax/chapters POST)
    const contents = src.getChannelContents(mangaUrl, "MIXED", "CHRONOLOGICAL", [], null);
    const chapters = contents.results;
    check(chapters.length > 0, "getChannelContents returned " + chapters.length + " chapters");
    const c0 = chapters[0];
    check(c0 && c0.url.indexOf(mangaUrl) === 0, "newest chapter: " + (c0 && c0.name) + " -> " + (c0 && c0.url));
    check(c0 && c0.datetime > 0, "chapter has a release time (" + (c0 && new Date(c0.datetime * 1000).toISOString()) + ")");
    check(c0 && c0.content.indexOf('href="' + c0.url + '"') >= 0, "chapter body links to the chapter");

    // 5. The chapter link actually opens a page with the chapter images
    const page = syncRequest("GET", c0.url, null, { Referer: base + "/" });
    const pageDoc = new DOMParser().parseFromString(page.body, "text/html");
    const imgs = pageDoc.querySelectorAll(".reading-content img").length;
    check(page.code === 200 && imgs > 0, "chapter page loads: HTTP " + page.code + ", " + imgs + " page images");

    // 6. Search finds the same manga
    const query = ch.name.split(/\s+/).slice(0, 3).join(" ");
    const found = src.searchChannels(query, null).results;
    check(found.some((c) => c.url === mangaUrl), "searchChannels(\"" + query + "\") finds " + mangaUrl + " (" + found.length + " results)");

    // 7. A subscription made on ManhuaFast (down) loads from this provider
    if (index !== 0) {
      const slug = mangaUrl.split("/manga/")[1];
      const oldSub = "https://manhuafast.com/manga/" + slug;
      const migrated = src.getChannelContents(oldSub, "MIXED", "CHRONOLOGICAL", [], null).results;
      check(migrated.length > 0 && migrated[0].url.indexOf(base) === 0,
        "old ManhuaFast subscription " + oldSub + " loads " + migrated.length + " chapters from " + name);
      check(migrated.length > 0 && migrated[0].author.url === oldSub, "…and keeps its subscription identity");
      const key = vm.runInContext("PROVIDERS[" + index + "].key", rt) + "|" + slug.replace(/\/$/, "");
      check(!!JSON.parse(src.saveState()).migrations[key], "saveState remembers the mapping (" + key + ")");
    }
  } catch (e) {
    failures++;
    console.log("    FAIL threw: " + e.message);
    console.log("    last plugin log lines:\n      " + logs.slice(-8).join("\n      "));
  }
  return "tested";
}

const only = process.argv[2];
const names = CONFIG.settings.find((s) => s.variable === "provider").options;
const summary = {};
names.forEach((n, i) => {
  if (only && only.toLowerCase() !== n.toLowerCase()) return;
  summary[n] = runProvider(n, i);
});

console.log("\n=== User-Agent ===");
check(sentUserAgents.size === 1 && sentUserAgents.has(CONFIG.captcha.userAgent),
  "every plugin request sent the captcha User-Agent (" + [...sentUserAgents].join(" | ") + ")");

console.log("\n=== summary ===");
for (const n of Object.keys(summary)) console.log("  " + n + ": " + summary[n]);
const tested = Object.values(summary).filter((s) => s !== "down").length;
if (tested === 0) { console.log("No provider was reachable from this network — nothing tested."); process.exit(2); }
console.log(failures === 0 ? "ALL CHECKS PASSED" : failures + " CHECK(S) FAILED");
process.exit(failures === 0 ? 0 : 1);
