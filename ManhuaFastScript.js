// Grayjay plugin for Madara-based manhua sites.
//
// A manga is a channel; its chapters are the channel's content. A chapter is a
// small post with one link that opens the chapter in the phone's own browser
// (Grayjay's built-in browser cannot be filtered by an ad blocker).

const PLATFORM = "ManhuaFast"; // kept from the first version so subscription IDs stay valid
const PLATFORM_CLAIMTYPE = 2;

// Order MUST match the "Site" dropdown in ManhuaFastConfig.json
// (Grayjay passes a dropdown setting as the option index).
const SITES = [
  { name: "ManhuaUS", baseUrl: "https://manhuaus.com", hosts: ["manhuaus.com", "www.manhuaus.com"] },
  { name: "ManhuaPlus", baseUrl: "https://manhuaplus.com", hosts: ["manhuaplus.com", "www.manhuaplus.com"] },
];
const DEFAULT_SITE = 1;

// Gone for good. Still recognised so old subscriptions get a clear message.
const OFFLINE_HOSTS = ["manhuafast.com", "www.manhuafast.com", "manhuafast.net", "www.manhuafast.net"];

// Used until a Cloudflare check has been passed (see userAgent below)
const FALLBACK_USER_AGENT = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36";

// Home feed pages, tried in order: the front page, then the "latest" archive
// page that every Madara site has.
const HOME_PATHS = ["/", "/manga/?m_orderby=latest"];

const ALL_HOSTS = SITES.reduce(function (all, s) { return all.concat(s.hosts); }, OFFLINE_HOSTS);
const REGEX_MANGA_URL = new RegExp(
  "^https?:\\/\\/(?:" + ALL_HOSTS.join("|").replace(/\./g, "\\.") + ")\\/manga\\/[^\\/?#]+\\/?$");
const REGEX_CHAPTER_URL = new RegExp(
  "^https?:\\/\\/(?:" + ALL_HOSTS.join("|").replace(/\./g, "\\.") + ")\\/manga\\/([^\\/?#]+)\\/(?:[^\\/?#]+\\/)?([^\\/?#]+)\\/?$");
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
// no captcha User-Agent on purpose: a fixed one would not match a clearance
// cookie the app already holds, and the captcha window would close unanswered.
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

  // Grayjay shows its captcha browser; once the check is passed there, it
  // attaches the clearance cookie to our requests.
  if (isCloudflareChallenge(response)) throw new CaptchaRequiredException(method === "GET" ? url : origin + "/");

  fail("HTTP " + method + " " + url + " failed (" + (response ? "HTTP " + response.code : "no response") + ")");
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

// A chapter in a feed: a post whose text is a link to the chapter.
//
// Grayjay opens a link in the phone's browser only if no plugin claims it, and
// this plugin claims chapter links (see getContentDetails). So the link carries
// "#read", which the claim does not match and the site ignores.
// The link is in both text fields because Grayjay keeps only `description`
// when it stores a feed.
function chapterPost(chapterUrl, name, time, author) {
  var link = '<a href="' + chapterUrl + '#read">Open chapter in browser</a>';
  return new PlatformPostDetails({
    id: new PlatformID(PLATFORM, chapterUrl, pluginId, PLATFORM_CLAIMTYPE),
    author: author,
    name: name,
    datetime: time,
    url: chapterUrl,
    description: link,
    content: link,
    textType: Type.Text.HTML,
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

      items.push(chapterPost(canonicalUrl(chapterLink.getAttribute("href")), text(chapterLink),
        timestamp(text(card.querySelector(".post-on"))), author));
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

  doc.querySelectorAll(".post-title a").forEach(function (link) {
    var url = canonicalUrl(link.getAttribute("href"));
    if (!REGEX_MANGA_URL.test(url) || seen[url]) return;
    seen[url] = true;
    channels.push(new PlatformChannel({
      id: mangaId(url),
      name: text(link),
      thumbnail: "",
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

function failIfOffline(url) {
  if (OFFLINE_HOSTS.indexOf(hostOf(url)) >= 0) {
    fail("ManhuaFast is offline. Search for this manga again and re-subscribe.");
  }
}

// Loads a manga page: { url, doc, title, thumb }
function loadManga(url) {
  var mangaUrl = canonicalUrl(asUrl(url));
  failIfOffline(mangaUrl);

  var doc = fetchDocument(mangaUrl);
  var heading = first(doc, [".post-title h1", ".post-title h3", "h1"]);
  if (!heading) fail("no manga found at " + mangaUrl);

  // Madara puts badges like "HOT" in a <span> inside the heading
  var title = text(heading);
  var badge = text(heading.querySelector("span"));
  if (badge && title.indexOf(badge) === 0) title = title.substring(badge.length).trim();

  return { url: mangaUrl, doc: doc, title: title, thumb: imageUrl(first(doc, [".summary_image img", ".tab-summary img"])) };
}

source.getChannel = function (url) {
  var manga = loadManga(url);
  return new PlatformChannel({
    id: mangaId(manga.url),
    name: manga.title,
    thumbnail: manga.thumb,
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
  var items = [];

  chapterRows(manga).forEach(function (row) {
    var link = row.querySelector("a");
    var href = link ? link.getAttribute("href") : null;
    if (!href) return;
    var date = row.querySelector(".chapter-release-date i") || row.querySelector("i");
    items.push(chapterPost(canonicalUrl(href), text(link), timestamp(text(date)), author));
  });

  return new ContentPager(items, false, {});
};

// ===========================
// Chapter = post
// ===========================

source.isContentDetailsUrl = function (url) {
  return REGEX_CHAPTER_URL.test(asUrl(url));
};

// "chapter-945" -> "Chapter 945"
function nameFromSlug(slug) {
  var name = slug.replace(/-/g, " ");
  return name.charAt(0).toUpperCase() + name.substring(1);
}

// Grayjay asks for this when it opens a chapter from a stored feed. Without it
// the chapter fails to open with "No enabled PlatformClient". Everything needed
// is in the link itself, so no request is made.
source.getContentDetails = function (url) {
  var chapterUrl = canonicalUrl(asUrl(url));
  var m = REGEX_CHAPTER_URL.exec(chapterUrl);
  if (!m) fail("not a chapter link: " + chapterUrl);
  failIfOffline(chapterUrl);

  var mangaUrl = chapterUrl.substring(0, chapterUrl.indexOf("/manga/") + 7) + m[1] + "/";
  var author = new PlatformAuthorLink(mangaId(mangaUrl), nameFromSlug(m[1]), mangaUrl, "", 0, "");
  return chapterPost(chapterUrl, nameFromSlug(m[2]), 0, author);
};
