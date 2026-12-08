// Grayjay plugin for Madara-based manhua sites.
//
// A manga is a channel; its chapters are the channel's content. Tapping a
// chapter opens the site's own chapter page in Grayjay's in-app browser.

const PLATFORM = "ManhuaFast"; // kept from the first version so subscription IDs stay valid
const PLATFORM_CLAIMTYPE = 2;

// Order MUST match the "Site" dropdown in ManhuaFastConfig.json
// (Grayjay passes a dropdown setting as the option index).
const SITES = [
  { name: "ManhuaUS", baseUrl: "https://manhuaus.com", hosts: ["manhuaus.com", "www.manhuaus.com"], inlineCovers: true },
  { name: "ManhuaPlus", baseUrl: "https://manhuaplus.com", hosts: ["manhuaplus.com", "www.manhuaplus.com"] },
];
const DEFAULT_SITE = 1;

// inlineCovers: Cloudflare guards the site's images too, and Grayjay's image
// loader has no clearance, so covers would stay empty. The plugin downloads the
// cover itself and hands it over inside the address (a data: address).
// Only the newest chapters of a manga carry it, to keep feeds small.
const INLINE_COVER_CHAPTERS = 10;

// Gone for good. Still recognised so old subscriptions get a clear message.
const OFFLINE_HOSTS = ["manhuafast.com", "www.manhuafast.com", "manhuafast.net", "www.manhuafast.net"];

// Used until a Cloudflare check has been passed (see userAgent below)
const FALLBACK_USER_AGENT = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36";

// Must equal captcha.completionUrl in the config: Grayjay's captcha window
// closes when the page in it requests this address (see captchaPage).
const CAPTCHA_DONE_URL = "https://nutstone.github.io/grayjay-manhuafast-plugin/captcha-done";

// Home feed pages, tried in order: the front page, then the "latest" archive
// page that every Madara site has.
const HOME_PATHS = ["/", "/manga/?m_orderby=latest"];

const ALL_HOSTS = SITES.reduce(function (all, s) { return all.concat(s.hosts); }, OFFLINE_HOSTS);
const REGEX_MANGA_URL = new RegExp(
  "^https?:\\/\\/(?:" + ALL_HOSTS.join("|").replace(/\./g, "\\.") + ")\\/manga\\/[^\\/?#]+\\/?$");
const REGEX_HUMAN_AGO = /([0-9]+) (second|min|hour|day|week|month|year)s? ago/;
const SECONDS = { second: 1, min: 60, hour: 3600, day: 86400, week: 604800, month: 2592000, year: 31536000 };

var pluginId = null;
var site = SITES[DEFAULT_SITE];

// ===========================
// Helpers
// ===========================

function fail(message) {
  throw new ScriptException("[Manhua] " + message);
}

function hostOf(url) {
  var m = /^https?:\/\/([^\/?#]+)/.exec(url || "");
  return m ? m[1].toLowerCase() : "";
}

// http -> https and www. -> bare host, so IDs don't depend on how a link was written
function canonicalUrl(url) {
  return String(url || "").trim().replace(/^https?:\/\/(?:www\.)?/, "https://");
}

// Grayjay passes a string, a PlatformID or a content object
function asUrl(u) {
  if (!u) return "";
  if (typeof u === "string") return u;
  return u.value || u.url || String(u);
}

// Cloudflare ties its clearance cookie to the User-Agent that passed the check,
// so requests must send the one Grayjay's captcha window used. The config sets
// no captcha User-Agent on purpose: the captcha window then has the same one as
// Grayjay's in-app browser, and a check passed in either counts for both.
function userAgent() {
  return (typeof bridge !== "undefined" && bridge.captchaUserAgent) || FALLBACK_USER_AGENT;
}

function isCloudflareChallenge(response) {
  return !!response && (response.code === 403 || response.code === 503) && !!response.body &&
    (response.body.indexOf("Just a moment") >= 0 || response.body.indexOf("challenge-platform") >= 0);
}

function request(method, url, body, extraHeaders) {
  var origin = "https://" + hostOf(url);
  var headers = Object.assign({ "User-Agent": userAgent(), "Referer": origin + "/" }, extraHeaders || {});
  var response = method === "POST" ? http.POST(url, body || "", headers, false) : http.GET(url, headers, false);

  if (response && response.code < 400 && response.body && response.body.trim().length > 0) return response;

  // Grayjay shows its captcha window; once the check is passed there, it
  // attaches the clearance cookie to our requests.
  if (isCloudflareChallenge(response)) throw new CaptchaRequiredException(origin + "/", captchaPage());

  fail("HTTP " + method + " " + url + " failed (" + (response ? "HTTP " + response.code : "no response") + ")");
}

// The page Grayjay's captcha window shows (as if it came from the site).
//
// Left alone, that window closes as soon as it sees a clearance cookie, and an
// expired one from an earlier check is still stored: it would close before the
// check is shown and hand back the expired cookie. So the window is told to
// wait for CAPTCHA_DONE_URL, and this page requests it once the site really
// answers. The site itself, with Cloudflare's check, is shown in a frame.
function captchaPage() {
  return '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<style>html,body,iframe{display:block;width:100%;height:100%;margin:0;border:0}</style>' +
    '<body><script>(' + watchCaptcha + ')("' + CAPTCHA_DONE_URL + '")</' + 'script>';
}

// Runs inside that page, not in the plugin
function watchCaptcha(doneUrl) {
  // A small file of the site; the query keeps the browser from showing a stored
  // copy, which would hide the check
  var probe = "/robots.txt?grayjay=" + Date.now();
  var frame = document.createElement("iframe");
  frame.onload = function () {
    // Cloudflare's check page defines this; wait for it to reload the frame
    try { if (frame.contentWindow._cf_chl_opt) return; } catch (e) { /* frame not readable: ask the site */ }
    fetch(probe, { cache: "no-store" }).then(function (response) {
      if (response.headers.get("cf-mitigated") !== "challenge") location.replace(doneUrl);
    });
  };
  frame.src = probe; // after onload is set, so a fast load cannot be missed
  document.body.appendChild(frame);
}

function fetchDocument(url) {
  var doc = domParser.parseFromString(request("GET", url).body, "text/html");
  if (!doc) fail("could not parse " + url);
  return doc;
}

function first(parent, selectors) {
  for (var i = 0; parent && i < selectors.length; i++) {
    var el = parent.querySelector(selectors[i]);
    if (el) return el;
  }
  return null;
}

function text(el) {
  return el ? String(el.textContent || "").trim() : "";
}

// Madara lazy-loads images, so the real address may be in data-src
function imageUrl(img) {
  var attrs = ["data-src", "data-lazy-src", "src"];
  for (var i = 0; img && i < attrs.length; i++) {
    var v = (img.getAttribute(attrs[i]) || "").trim();
    if (v && v.indexOf("data:") !== 0) return v;
  }
  return "";
}

// Smallest size the site offers for an image (from its srcset)
function smallImageUrl(img) {
  var best = "", bestWidth = Infinity;
  var srcset = img ? (img.getAttribute("data-srcset") || img.getAttribute("srcset") || "") : "";
  srcset.split(",").forEach(function (entry) {
    var m = /^\s*(\S+)\s+(\d+)w\s*$/.exec(entry);
    if (m && parseInt(m[2]) < bestWidth) { best = m[1]; bestWidth = parseInt(m[2]); }
  });
  return best || imageUrl(img);
}

// The image as a data: address, or its normal address if it cannot be fetched
function inlineImage(url) {
  try {
    var response = url ? http.GET(url, { "User-Agent": userAgent(), "Referer": "https://" + hostOf(url) + "/" }, false, true) : null;
    if (response && response.code === 200 && response.body) return "data:image/jpeg;base64," + utility.toBase64(response.body);
  } catch (e) {
    log("cover " + url + " not inlined: " + (e && e.message ? e.message : e));
  }
  return url;
}

function timestamp(str) {
  var m = REGEX_HUMAN_AGO.exec(str || "");
  if (m) return Math.floor(Date.now() / 1000) - parseInt(m[1]) * SECONDS[m[2]];
  var date = new Date(str);
  return isNaN(date.getTime()) ? 0 : Math.floor(date.getTime() / 1000);
}

// ID value = the part after /manga/ ("some-slug/"), as in every earlier version
function mangaId(mangaUrl) {
  var value = mangaUrl.split("/manga/")[1];
  if (!value) fail("unexpected manga URL " + mangaUrl);
  return new PlatformID(PLATFORM, value, pluginId, PLATFORM_CLAIMTYPE);
}

// A chapter in a feed. A "nested" item whose link no plugin claims is the one
// item type that both shows up in Grayjay's Subscriptions feed and opens its
// link in Grayjay's in-app browser.
function chapterItem(chapterUrl, name, time, author, thumbnailUrl) {
  var thumbnails = new Thumbnails(thumbnailUrl ? [new Thumbnail(thumbnailUrl, 0)] : []);
  return new PlatformNestedMediaContent({
    id: new PlatformID(PLATFORM, chapterUrl, pluginId, PLATFORM_CLAIMTYPE),
    author: author,
    name: name,
    datetime: time,
    url: chapterUrl,
    thumbnails: thumbnails,
    contentUrl: chapterUrl,
    contentName: name,
    contentThumbnails: thumbnails,
  });
}

// ===========================
// Lifecycle
// ===========================

source.enable = function (conf, settings) {
  source.config = conf;
  pluginId = conf && conf.id ? conf.id : pluginId;

  var index = settings ? parseInt(settings.site) : NaN;
  site = SITES[index] || SITES[DEFAULT_SITE];
  log("Manhua plugin enabled, site: " + site.name);
};

// ===========================
// Home: latest chapters on the selected site
// ===========================

source.getHome = function () {
  var items = [];

  for (var i = 0; i < HOME_PATHS.length && items.length === 0; i++) {
    var cards = fetchDocument(site.baseUrl + HOME_PATHS[i]).querySelectorAll(".page-item-detail");
    cards.forEach(function (card) {
      var mangaLink = card.querySelector(".post-title a");
      var chapterLink = first(card, [".chapter-item .chapter a", ".list-chapter .chapter a", ".chapter a"]);
      if (!mangaLink || !chapterLink) return; // e.g. a manga without chapters yet

      var mangaUrl = canonicalUrl(mangaLink.getAttribute("href"));
      if (!REGEX_MANGA_URL.test(mangaUrl)) return;
      var thumb = imageUrl(card.querySelector("img"));
      var author = new PlatformAuthorLink(mangaId(mangaUrl), text(mangaLink), mangaUrl, thumb, 0, "");

      items.push(chapterItem(canonicalUrl(chapterLink.getAttribute("href")), text(chapterLink),
        timestamp(text(card.querySelector(".post-on"))), author, thumb));
    });
  }

  if (items.length === 0) fail("no chapters found on " + site.name);
  return new ContentPager(items, false, {});
};

// ===========================
// Search: manga on the selected site
// ===========================

source.searchSuggestions = function () { return []; };

source.getSearchCapabilities = function () {
  return { types: [Type.Feed.Mixed], sorts: [Type.Order.Chronological], filters: [] };
};

// Content search is not offered; manga are found through channel search
source.search = function () {
  return new ContentPager([], false, {});
};

source.searchChannels = function (query) {
  var doc = fetchDocument(site.baseUrl + "/?s=" + encodeURIComponent(query) + "&post_type=wp-manga");
  var channels = [];
  var seen = {};

  var covers = {};
  doc.querySelectorAll(".c-tabs-item__content").forEach(function (row) {
    var link = row.querySelector(".post-title a");
    if (link) covers[canonicalUrl(link.getAttribute("href"))] = imageUrl(row.querySelector("img"));
  });

  doc.querySelectorAll(".post-title a").forEach(function (link) {
    var url = canonicalUrl(link.getAttribute("href"));
    if (!REGEX_MANGA_URL.test(url) || seen[url]) return;
    seen[url] = true;
    channels.push(new PlatformChannel({
      id: mangaId(url),
      name: text(link),
      thumbnail: covers[url] || "",
      banner: "",
      subscribers: 0,
      description: "",
      url: url,
      urlAlternatives: [],
      links: {},
    }));
  });

  return new ChannelPager(channels, false, {});
};

// ===========================
// Channel = manga
// ===========================

source.isChannelUrl = function (url) {
  return REGEX_MANGA_URL.test(asUrl(url));
};

// Loads a manga page: { url, doc, title, thumb, cover }
// thumb is the cover's address; cover is what Grayjay can actually show.
function loadManga(url) {
  var mangaUrl = canonicalUrl(asUrl(url));
  if (OFFLINE_HOSTS.indexOf(hostOf(mangaUrl)) >= 0) {
    fail("ManhuaFast is offline. Search for this manga again and re-subscribe.");
  }

  var doc = fetchDocument(mangaUrl);
  var heading = first(doc, [".post-title h1", ".post-title h3", "h1"]);
  if (!heading) fail("no manga found at " + mangaUrl);

  // Madara puts badges like "HOT" in a <span> inside the heading
  var title = text(heading);
  var badge = text(heading.querySelector("span"));
  if (badge && title.indexOf(badge) === 0) title = title.substring(badge.length).trim();

  var img = first(doc, [".summary_image img", ".tab-summary img"]);
  var thumb = imageUrl(img);
  var inline = SITES.some(function (s) { return s.inlineCovers && s.hosts.indexOf(hostOf(mangaUrl)) >= 0; });
  return { url: mangaUrl, doc: doc, title: title, thumb: thumb, cover: inline ? inlineImage(smallImageUrl(img)) : thumb };
}

source.getChannel = function (url) {
  var manga = loadManga(url);
  return new PlatformChannel({
    id: mangaId(manga.url),
    name: manga.title,
    thumbnail: manga.cover,
    banner: "",
    subscribers: 0,
    description: "",
    url: manga.url,
    urlAlternatives: [],
    links: {},
  });
};

source.getChannelCapabilities = function () {
  return { types: [Type.Feed.Mixed], sorts: [Type.Order.Chronological], filters: [] };
};

// Chapter rows of a manga. Madara serves them from POST <manga>/ajax/chapters/;
// some sites render them into the manga page instead.
function chapterRows(manga) {
  var rows = [];
  try {
    var response = request("POST", manga.url.replace(/\/?$/, "/") + "ajax/chapters/", "", { "X-Requested-With": "XMLHttpRequest" });
    rows = domParser.parseFromString(response.body, "text/html").querySelectorAll("li.wp-manga-chapter");
  } catch (e) {
    if (e instanceof CaptchaRequiredException) throw e;
    log("ajax/chapters failed for " + manga.url + ": " + (e && e.message ? e.message : e));
  }
  if (!rows || rows.length === 0) rows = manga.doc.querySelectorAll("li.wp-manga-chapter");
  if (!rows || rows.length === 0) fail("no chapters found for " + manga.url);
  return rows;
}

source.getChannelContents = function (url) {
  var manga = loadManga(url);
  var author = new PlatformAuthorLink(mangaId(manga.url), manga.title, manga.url, manga.thumb, 0, "");
  var authorWithCover = new PlatformAuthorLink(mangaId(manga.url), manga.title, manga.url, manga.cover, 0, "");
  var items = [];

  chapterRows(manga).forEach(function (row) {
    var link = row.querySelector("a");
    var href = link ? link.getAttribute("href") : null;
    if (!href) return;
    var date = row.querySelector(".chapter-release-date i") || row.querySelector("i");
    var recent = items.length < INLINE_COVER_CHAPTERS;
    items.push(chapterItem(canonicalUrl(href), text(link), timestamp(text(date)),
      recent ? authorWithCover : author, recent ? manga.cover : manga.thumb));
  });

  return new ContentPager(items, false, {});
};
