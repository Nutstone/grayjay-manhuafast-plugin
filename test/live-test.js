// Live test for ManhuaFastScript.js.
//
// Loads the real plugin script into a minimal Grayjay-like runtime whose
// http.GET / http.POST make REAL requests (via curl), then makes the calls
// Grayjay makes: getHome, getChannel, getChannelContents, searchChannels.
//
//   npm install
//   node live-test.js              # every site
//   node live-test.js ManhuaPlus   # one site
//
// A site that answers with a Cloudflare check from this network is reported as
// BLOCKED; the test then checks that the plugin asks Grayjay for a captcha.

"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { execFileSync } = require("child_process");
const { DOMParser } = require("linkedom");

const ROOT = path.join(__dirname, "..");
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, "ManhuaFastConfig.json"), "utf8"));
const SITE_NAMES = CONFIG.settings.find((s) => s.variable === "site").options;

const requests = []; // every request the plugin made: { host, userAgent }

function curl(method, url, body, headers) {
  const args = ["-s", "-L", "--max-time", "30", "-X", method, "-w", "\n__STATUS__%{http_code}"];
  for (const k of Object.keys(headers || {})) args.push("-H", k + ": " + headers[k]);
  if (method === "POST") args.push("--data-binary", body || "");
  const out = execFileSync("curl", args.concat(url), { maxBuffer: 64 * 1024 * 1024 }).toString("utf8");
  const i = out.lastIndexOf("\n__STATUS__");
  return { code: parseInt(out.substring(i + 11), 10), body: out.substring(0, i) };
}

// The parts of Grayjay's source.js the plugin uses
const WEBVIEW_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/UQ1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36";

// captchaUserAgent: what Grayjay's bridge reports after a captcha (undefined before one)
function loadPlugin(settings, captchaUserAgent) {
  const pluginRequest = (method) => (url, ...rest) => {
    const headers = rest[rest.length - 2] || {};
    requests.push({ host: new URL(url).hostname, userAgent: headers["User-Agent"] });
    return curl(method, url, method === "POST" ? rest[0] : null, headers);
  };
  class ScriptException extends Error {}
  class CaptchaRequiredException extends Error {
    constructor(url) { super("captcha required: " + url); this.url = url; }
  }
  class Plain { constructor(o) { Object.assign(this, o); } }
  const ctx = {
    source: {},
    http: { GET: pluginRequest("GET"), POST: pluginRequest("POST") },
    domParser: { parseFromString: (html) => new DOMParser().parseFromString(html, "text/html") },
    log: () => {},
    bridge: { captchaUserAgent },
    Type: { Feed: { Mixed: "MIXED" }, Order: { Chronological: "CHRONOLOGICAL" } },
    ScriptException, CaptchaRequiredException,
    PlatformID: class { constructor(platform, value, pluginId) { Object.assign(this, { platform, value, pluginId }); } },
    PlatformAuthorLink: class { constructor(id, name, url, thumbnail) { Object.assign(this, { id, name, url, thumbnail }); } },
    PlatformChannel: Plain,
    PlatformNestedMediaContent: class extends Plain { constructor(o) { super(o); this.contentType = 11; } },
    Thumbnails: class { constructor(sources) { this.sources = sources; } },
    Thumbnail: class { constructor(url, quality) { Object.assign(this, { url, quality }); } },
    ContentPager: class { constructor(results) { this.results = results; } },
    ChannelPager: class { constructor(results) { this.results = results; } },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "ManhuaFastScript.js"), "utf8"), ctx);
  ctx.source.enable(CONFIG, settings);
  return ctx;
}

let failures = 0;
function check(ok, message) {
  console.log((ok ? "    ok   " : "    FAIL ") + message);
  if (!ok) failures++;
  return ok;
}

function testSite(name, index) {
  console.log("\n=== " + name + " ===");
  const plugin = loadPlugin({ site: String(index) }, WEBVIEW_UA);
  const src = plugin.source;
  const base = vm.runInContext("SITES[" + index + "].baseUrl", plugin);

  const probe = curl("GET", base + "/", null, { "User-Agent": WEBVIEW_UA });
  if ((probe.code === 403 || probe.code === 503) && /Just a moment|challenge-platform/.test(probe.body)) {
    console.log("    BLOCKED: " + base + " answers with a Cloudflare check from this network");
    for (const [label, call] of [
      ["getHome", () => src.getHome()],
      ["searchChannels", () => src.searchChannels("martial peak")],
      ["getChannelContents", () => src.getChannelContents(base + "/manga/martial-peak/")],
    ]) {
      let error = null;
      try { call(); } catch (e) { error = e; }
      check(error instanceof plugin.CaptchaRequiredException && error.url + "/" === CONFIG.captcha.completionUrl && error.url.startsWith(base + "/"),
        label + " asks Grayjay for a captcha (" + (error && (error.url || error.message)) + ")");
    }
    const head = curl("GET", CONFIG.captcha.completionUrl.slice(0, -1), null, { "User-Agent": WEBVIEW_UA });
    check(head.code === 403, "an uncleared visitor does not reach " + CONFIG.captcha.completionUrl + ", so an old cookie cannot close the captcha window");
    return "blocked (captcha request verified)";
  }
  if (probe.code !== 200) { console.log("    DOWN: HTTP " + probe.code); return "down"; }

  try {
    const home = src.getHome().results;
    check(home.length > 0, "getHome: " + home.length + " chapters, first: \"" + home[0].author.name + "\" " + home[0].name);
    check(home.every((c) => c.author.thumbnail && c.url.startsWith(base + "/manga/")), "every home item has a cover and a chapter link");

    const mangaUrl = home[0].author.url;
    check(src.isChannelUrl(mangaUrl) && !src.isChannelUrl(home[0].url) && !src.isChannelUrl("https://example.com/manga/x/"),
      "isChannelUrl: manga yes, chapter no, other sites no");

    const channel = src.getChannel(mangaUrl);
    check(channel.name && channel.thumbnail && channel.url === mangaUrl, "getChannel: \"" + channel.name + "\" with cover");

    const before = requests.length;
    const chapters = src.getChannelContents(mangaUrl).results;
    check(chapters.length > 0, "getChannelContents: " + chapters.length + " chapters in " + (requests.length - before) + " requests");
    const newest = chapters[0];
    check(newest.contentType === 11 && newest.contentUrl === newest.url && newest.url.startsWith(mangaUrl),
      "newest chapter \"" + newest.name + "\" opens " + newest.contentUrl + " in Grayjay's browser");
    check(newest.datetime > 0 && newest.author.url === mangaUrl && newest.contentThumbnails.sources.length === 1,
      "chapter has a date (" + new Date(newest.datetime * 1000).toISOString().slice(0, 10) + "), its manga and a cover");
    check(typeof src.isContentDetailsUrl === "undefined",
      "the plugin claims no chapter links (Grayjay would open claimed links in its video player)");

    const page = curl("GET", newest.contentUrl, null, { "User-Agent": WEBVIEW_UA });
    const images = new DOMParser().parseFromString(page.body, "text/html").querySelectorAll(".reading-content img").length;
    check(page.code === 200 && images > 0, "that chapter page loads with " + images + " page images");

    const query = channel.name.split(/\s+/).slice(0, 3).join(" ");
    const found = src.searchChannels(query).results;
    check(found.some((c) => c.url === mangaUrl), "searchChannels(\"" + query + "\") finds it (" + found.length + " results)");
  } catch (e) {
    check(false, "threw: " + e.message);
  }
  return "tested";
}

async function testForwarder() {
  let chromium;
  try { ({ chromium } = require("playwright")); } catch (e) { return; }
  console.log("\n=== reader.html (forwards chapters saved by versions 9-12) ===");
  const target = "https://manhuaplus.com/manga/martial-peak/";
  const browser = await chromium.launch();
  for (const hash of ["o=" + encodeURIComponent(target), "m=X&s=1&o0=https%3A%2F%2Fexample.com%2F&o1=" + encodeURIComponent(target)]) {
    const page = await browser.newPage();
    await page.goto("file://" + path.join(ROOT, "reader.html") + "#" + hash, { waitUntil: "commit" }).catch(() => {});
    await page.waitForURL(target, { timeout: 30000, waitUntil: "commit" }).catch(() => {});
    check(page.url() === target, "#" + hash.slice(0, 24) + "… forwards to " + page.url());
    await page.close();
  }
  await browser.close();
}

(async () => {
  const only = (process.argv[2] || "").toLowerCase();
  const summary = {};
  SITE_NAMES.forEach((name, index) => {
    if (!only || only === name.toLowerCase()) summary[name] = testSite(name, index);
  });

  console.log("\n=== ManhuaFast (offline) ===");
  const plugin = loadPlugin({});
  const before = requests.length;
  let message = "";
  try { plugin.source.getChannelContents("https://manhuafast.com/manga/martial-peak/"); } catch (e) { message = e.message; }
  check(/ManhuaFast is offline/.test(message) && requests.length === before, "old subscription: \"" + message + "\", no request sent");
  check(vm.runInContext("site.name", plugin) === SITE_NAMES[Number(CONFIG.settings[0].default)], "default site: " + SITE_NAMES[Number(CONFIG.settings[0].default)]);

  await testForwarder();

  console.log("\n=== captcha window ===");
  // Same site software as ManhuaUS, reachable from here: /manga redirects to /manga/
  const redirect = execFileSync("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code} %{redirect_url}", "-A", WEBVIEW_UA, "https://manhuaplus.com/manga"]).toString();
  check(redirect === "301 https://manhuaplus.com/manga/", "a cleared visitor is redirected from /manga to /manga/ (ManhuaPlus: " + redirect + ")");
  const other = loadPlugin({ site: "1" });
  other.http.GET = () => ({ code: 403, body: "<title>Just a moment...</title>" });
  message = "";
  try { other.source.getHome(); } catch (e) { message = e instanceof other.CaptchaRequiredException ? "captcha" : e.message; }
  check(/manhuaplus\.com now asks for a Cloudflare check/.test(message), "a check on a site the captcha window is not set up for: \"" + message + "\"");

  console.log("\n=== User-Agent ===");
  const agents = [...new Set(requests.map((r) => r.userAgent))];
  check(agents.length === 1 && agents[0] === WEBVIEW_UA, "after a captcha, every request sends the captcha window's User-Agent");
  check(CONFIG.captcha.userAgent === undefined, "config sets no captcha User-Agent (captcha window = in-app browser)");
  const fresh = loadPlugin({ site: "1" });
  const mark = requests.length;
  fresh.source.searchChannels("martial peak");
  check(requests.slice(mark).every((r) => r.userAgent === vm.runInContext("FALLBACK_USER_AGENT", fresh)), "before any captcha, the fallback User-Agent is sent");

  console.log("\n=== all plugin requests ===");
  const hosts = [...new Set(requests.map((r) => r.host))];
  check(hosts.every((h) => CONFIG.allowUrls.includes(h)), "all went to allowed hosts (" + hosts.join(", ") + ")");

  console.log("\n=== summary ===");
  for (const name of Object.keys(summary)) console.log("  " + name + ": " + summary[name]);
  if (!Object.values(summary).includes("tested")) console.log("  No site was reachable from this network: parsing not tested.");
  console.log(failures === 0 ? "ALL CHECKS PASSED" : failures + " CHECK(S) FAILED");
  process.exit(failures === 0 ? 0 : 1);
})();
