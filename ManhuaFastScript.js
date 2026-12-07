const PLATFORM = "ManhuaFast";
const PLATFORM_CLAIMTYPE = 2;

// ===========================
// Providers
//
// Both sites run the WordPress "Madara" theme, so they share the same
// markup (.page-item-detail, .post-title a, li.wp-manga-chapter) and the
// same POST <mangaUrl>ajax/chapters/ endpoint.
//
// The order here MUST match the "Provider" dropdown options in
// ManhuaFastConfig.json (Grayjay passes a dropdown as the option index).
// ===========================

const PROVIDERS = [
  {
    key: "manhuaus",
    name: "ManhuaUS",
    baseUrl: "https://manhuaus.com",
    hosts: ["manhuaus.com", "www.manhuaus.com"],
    // Cloudflare guards every file here, images included. The reader page
    // (github.io) can't send the site's clearance cookie, so chapters open the
    // site's own page in Grayjay's browser, where its check can be passed.
    readerImages: false,
  },
  {
    key: "manhuaplus",
    name: "ManhuaPlus",
    baseUrl: "https://manhuaplus.com",
    hosts: ["manhuaplus.com", "www.manhuaplus.com"],
  },
];

// Sites that are gone. Their manga links are still recognised so existing
// subscriptions keep working: each manga is looked up on the selected site,
// and the retired site itself is never contacted.
const RETIRED_PROVIDERS = [
  {
    key: "manhuafast",
    name: "ManhuaFast",
    baseUrl: "https://manhuafast.com",
    hosts: ["manhuafast.com", "www.manhuafast.com", "manhuafast.net", "www.manhuafast.net"],
    retired: true,
  },
];

const KNOWN_PROVIDERS = PROVIDERS.concat(RETIRED_PROVIDERS);

const DEFAULT_PROVIDER_INDEX = 1; // ManhuaPlus: works without a Cloudflare check

// Pages tried (in order) for the home feed. The front page is what the
// plugin has always used; the archive page is the same .page-item-detail
// grid and exists on every Madara site.
const HOME_PATHS = ["/", "/manga/?m_orderby=latest"];

function hostPattern() {
  var hosts = [];
  KNOWN_PROVIDERS.forEach(function (p) {
    p.hosts.forEach(function (h) { hosts.push(h.replace(/\./g, "\\.")); });
  });
  return "(?:" + hosts.join("|") + ")";
}

// Cloudflare binds its clearance cookie (cf_clearance) to the User-Agent that
// solved the challenge. Grayjay's captcha browser uses the "captcha.userAgent"
// from ManhuaFastConfig.json, so every plugin request must send the SAME value.
// Keep the two in sync.
const USER_AGENT = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36";

const REGEX_CHANNEL_URL = new RegExp("^https?:\\/\\/" + hostPattern() + "\\/manga\\/([^\\/?#]+)\\/?$");
// /manga/<slug>/<chapter>/
const REGEX_CHAPTER_URL = new RegExp("^https?:\\/\\/" + hostPattern() + "\\/manga\\/([^\\/?#]+)\\/([^\\/?#]+)\\/?(?:[?#].*)?$");
const REGEX_HUMAN_AGO = /([0-9]+) (second|seconds|min|mins|hour|hours|day|days|week|weeks|month|months|year|years) ago/;

const config = {};

var activeProvider = PROVIDERS[DEFAULT_PROVIDER_INDEX];

// "<providerKey>|<slug>" -> slug of that manga on the provider ("" = not found).
// Lets subscriptions made on one site keep working on the other.
var migrationCache = {};

// ===========================
// In-app reader
//
// Grayjay's Subscriptions feed only shows video and post items, and a link in
// a post opens outside the app. A "nested" item whose link no plugin claims
// opens in Grayjay's in-app browser instead (from Subscriptions and from the
// manga page), so in reader mode each chapter is a PlatformNestedMediaContent
// whose link is reader.html (hosted next to this script) with the chapter's
// image list in the URL hash. reader.html stacks the pages and adds
// tap-to-scroll. The sites can't be fetched from reader.html (no CORS), so the
// plugin supplies the images: for the newest READER_PREFETCH chapters of each
// manga, cached per chapter. Older chapters open the site's own page.
// ===========================

const READER_URL = "https://nutstone.github.io/grayjay-manhuafast-plugin/reader.html";
const READER_PREFETCH = 3;
const IMAGE_CACHE_LIMIT = 300;

const CHAPTER_STYLE_READER = 0;
const CHAPTER_STYLE_POST = 1;
var chapterStyle = CHAPTER_STYLE_READER;

// chapter URL -> [image URLs]; insertion-ordered for trimming
var imageCache = {};
var imageCacheOrder = [];

function logContentItem(prefix, item) {
  try {
    var pid = item && item.id ? item.id : null;
    var idValue = pid && pid.value ? pid.value : "(no id.value)";
    var ptype = item && item.plugin_type ? item.plugin_type : "(no plugin_type)";
    var ctype = (item && item.contentType !== undefined) ? item.contentType : "(no contentType)";
    log(prefix + " plugin_type=" + ptype + " contentType=" + ctype + " id=" + idValue + " url=" + (item ? item.url : ""));
  } catch (e) {
    log(prefix + " (failed to inspect item): " + e);
  }
}

function errMsg(e) {
  return e && e.message ? e.message : String(e);
}

// Provider a URL belongs to (by host), or null for foreign URLs.
function providerForUrl(url) {
  var m = /^https?:\/\/([^\/?#]+)/.exec(url || "");
  if (!m) return null;
  var host = m[1].toLowerCase();
  for (var i = 0; i < KNOWN_PROVIDERS.length; i++) {
    if (KNOWN_PROVIDERS[i].hosts.indexOf(host) >= 0) return KNOWN_PROVIDERS[i];
  }
  return null;
}

// ===========================
// HTTP
// ===========================

function originOf(url) {
  var m = /^(https?:\/\/[^\/?#]+)/.exec(url || "");
  return m ? m[1] : activeProvider.baseUrl;
}

function isCloudflareChallenge(response) {
  if (!response || !response.body) return false;
  if (response.code !== 403 && response.code !== 503) return false;
  return response.body.indexOf("Just a moment") >= 0 || response.body.indexOf("challenge-platform") >= 0;
}

function isUsableResponse(response) {
  if (!response) return false;
  if (typeof response.code === "number" && response.code >= 400) return false;
  if (!response.body || response.body.trim().length === 0) return false;
  return true;
}

// Ask Grayjay to show its captcha browser so the user can pass the Cloudflare
// check once; Grayjay then attaches the resulting cf_clearance cookie to our
// requests. Falls back to a plain error on runtimes without captcha support.
function captchaRequired(method, url) {
  var pageUrl = method === "GET" ? url : originOf(url) + "/";
  log("Cloudflare challenge on " + url + " — requesting captcha for " + pageUrl);
  if (typeof CaptchaRequiredException !== "undefined") throw new CaptchaRequiredException(pageUrl);
  throw new ScriptException("[" + PLATFORM + "] " + pageUrl + " is protected by a Cloudflare challenge");
}

function isCaptchaError(e) {
  return !!e && (e.plugin_type === "CaptchaRequiredException" ||
    (typeof CaptchaRequiredException !== "undefined" && e instanceof CaptchaRequiredException));
}

function describeFailure(response) {
  if (!response) return "no response";
  if (isCloudflareChallenge(response)) return "HTTP " + response.code + " (Cloudflare challenge)";
  return "HTTP " + response.code;
}

function doRequest(method, url, postBody, headers) {
  if (method === "POST") return http.POST(url, postBody || "", headers, false);
  return http.GET(url, headers, false);
}

function request(method, url, postBody, extraHeaders) {
  var headers = Object.assign({ "User-Agent": USER_AGENT }, extraHeaders || {});
  headers["Referer"] = originOf(url) + "/";

  log("HTTP " + method + " -> " + url);
  var response = null;
  try {
    response = doRequest(method, url, postBody, headers);
    log("HTTP " + method + " code=" + (response ? response.code : "null") + " bodyLen=" + (response && response.body ? response.body.length : 0));
  } catch (e) {
    throw new ScriptException("[" + PLATFORM + "] HTTP " + method + " FAILED for " + url + ": " + errMsg(e));
  }

  if (isUsableResponse(response)) return response;
  if (isCloudflareChallenge(response)) captchaRequired(method, url);
  throw new ScriptException("[" + PLATFORM + "] HTTP " + method + " FAILED for " + url + " — " + describeFailure(response));
}

function requestGET(url, extraHeaders) {
  return request("GET", url, null, extraHeaders);
}

function requestPOST(url, postBody, extraHeaders) {
  return request("POST", url, postBody, extraHeaders);
}

// ===========================
// DOM helpers
// ===========================

function parseHTML(html, url) {
  if (!html || typeof html !== "string" || html.trim().length === 0) {
    throw new ScriptException("[" + PLATFORM + "] CANNOT PARSE: empty/null HTML from " + url);
  }
  var doc = domParser.parseFromString(html, "text/html");
  if (!doc) throw new ScriptException("[" + PLATFORM + "] DOM PARSE RETURNED NULL for " + url);
  return doc;
}

function requireElement(parent, selector, context) {
  if (!parent) throw new ScriptException("[" + PLATFORM + "] PARENT NULL for '" + selector + "' in " + context);
  var el = parent.querySelector(selector);
  if (!el) throw new ScriptException("[" + PLATFORM + "] ELEMENT NOT FOUND '" + selector + "' in " + context);
  return el;
}

function firstElement(parent, selectors) {
  if (!parent) return null;
  for (var i = 0; i < selectors.length; i++) {
    var el = parent.querySelector(selectors[i]);
    if (el) return el;
  }
  return null;
}

function requireText(element, context) {
  if (!element) throw new ScriptException("[" + PLATFORM + "] NULL ELEMENT textContent in " + context);
  var text = element.textContent;
  if (text === null || text === undefined) throw new ScriptException("[" + PLATFORM + "] textContent null in " + context);
  return String(text).trim();
}

function requireAttr(element, attr, context) {
  if (!element) throw new ScriptException("[" + PLATFORM + "] NULL ELEMENT attr '" + attr + "' in " + context);
  var val = element.getAttribute(attr);
  if (!val) throw new ScriptException("[" + PLATFORM + "] ATTRIBUTE '" + attr + "' missing in " + context);
  return String(val).trim();
}

// Madara lazy-loads images via data-src, data-lazy-src or srcset depending
// on the site's lazy-load plugin. Returns "" when there is no usable image.
function imageSrc(imgElement) {
  if (!imgElement) return "";
  var attrs = ["data-src", "data-lazy-src", "src"];
  for (var i = 0; i < attrs.length; i++) {
    var v = imgElement.getAttribute(attrs[i]);
    if (v && v.trim().length > 0 && v.trim().indexOf("data:") !== 0) return v.trim();
  }
  var srcset = imgElement.getAttribute("data-srcset") || imgElement.getAttribute("srcset");
  if (srcset && srcset.trim().length > 0) {
    var first = srcset.trim().split(",")[0].trim().split(/\s+/)[0];
    if (first) return first;
  }
  return "";
}

// Canonical form of a known-site URL: http -> https, www./mirror host ->
// the provider's baseUrl. Keeps IDs stable whichever domain served a link.
function toPrimaryUrl(url) {
  if (!url || typeof url !== "string") return url;
  var p = providerForUrl(url);
  if (!p) return url;
  var m = /^https?:\/\/[^\/?#]+(.*)$/.exec(url);
  return p.baseUrl + (m ? m[1] : "");
}

function asUrl(u) {
  if (!u) return "";
  if (typeof u === "string") return u;
  if (typeof u === "object" && typeof u.value === "string") return u.value; // PlatformID
  if (typeof u === "object" && typeof u.url === "string") return u.url;     // content object
  return String(u);
}

// Channel ID value: the part after /manga/ (e.g. "some-slug/"), exactly as
// earlier versions produced it so existing subscriptions keep their identity.
function channelIdValue(url, context) {
  var parts = url.split("/manga/");
  if (parts.length < 2 || !parts[1]) throw new ScriptException("[" + PLATFORM + "] UNEXPECTED MANGA URL in " + context + ": " + url);
  return parts[1];
}

function mangaSlug(url) {
  var parts = (url || "").split("/manga/");
  if (parts.length < 2) return null;
  return parts[1].split(/[\/?#]/)[0] || null;
}

// ===========================
// Time parsing
// ===========================

function extractTimestamp(str) {
  if (!str) return 0;

  var match = str.match(REGEX_HUMAN_AGO);
  if (match) {
    var value = parseInt(match[1]);
    if (isNaN(value)) return 0;

    var now = Math.floor(new Date().getTime() / 1000);

    switch (match[2]) {
      case "second":
      case "seconds": return now - value;
      case "min":
      case "mins":    return now - value * 60;
      case "hour":
      case "hours":   return now - value * 3600;
      case "day":
      case "days":    return now - value * 86400;
      case "week":
      case "weeks":   return now - value * 604800;
      case "month":
      case "months":  return now - value * 2592000;
      case "year":
      case "years":   return now - value * 31536000;
    }
  }

  var date = new Date(str);
  if (!isNaN(date.getTime())) return Math.floor(date.getTime() / 1000);
  return 0;
}

// ===========================
// Lifecycle
// ===========================

source.enable = function (conf, settings, savedState) {
  source.config = conf;
  config.id = conf && conf.id ? conf.id : config.id;

  var idx = DEFAULT_PROVIDER_INDEX;
  // "site" replaced the old "provider" setting when ManhuaFast was dropped:
  // the old option indexes no longer match, so they are ignored.
  if (settings && settings.site !== undefined && settings.site !== null && settings.site !== "") {
    var parsed = parseInt(settings.site);
    if (!isNaN(parsed) && parsed >= 0 && parsed < PROVIDERS.length) idx = parsed;
  }
  activeProvider = PROVIDERS[idx];

  chapterStyle = CHAPTER_STYLE_READER;
  if (settings && settings.chapterStyle !== undefined && settings.chapterStyle !== null && settings.chapterStyle !== "") {
    var style = parseInt(settings.chapterStyle);
    if (style === CHAPTER_STYLE_POST) chapterStyle = CHAPTER_STYLE_POST;
  }

  migrationCache = {};
  imageCache = {};
  imageCacheOrder = [];
  if (savedState) {
    try {
      var st = JSON.parse(savedState);
      if (st && st.migrations) {
        for (var k in st.migrations) {
          if (st.migrations[k]) migrationCache[k] = st.migrations[k];
        }
      }
      if (st && st.images) {
        for (var c in st.images) rememberImages(c, st.images[c]);
      }
    } catch (e) {
      log("enable: could not restore saved state: " + errMsg(e));
    }
  }

  log("Plugin enabled — provider: " + activeProvider.name + " (" + activeProvider.baseUrl + ")" +
    " chapters: " + (chapterStyle === CHAPTER_STYLE_READER ? "in-app reader" : "posts"));
};

source.saveState = function () {
  var found = {};
  for (var k in migrationCache) {
    if (migrationCache[k]) found[k] = migrationCache[k];
  }
  var images = {};
  imageCacheOrder.forEach(function (c) { if (imageCache[c]) images[c] = imageCache[c]; });
  return JSON.stringify({ migrations: found, images: images });
};

// ===========================
// Subscriptions across providers
//
// A manga subscribed on one site is looked up on the selected site (same
// slug first, then a title search). If it isn't there, the original site
// is used, so switching provider never breaks a subscription.
// ===========================

function normalizeTitle(str) {
  return String(str || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// A real manga page (as opposed to a soft-404) has a .post-title heading.
function isMangaPage(doc) {
  return firstElement(doc, [".post-title h1", ".post-title h3", ".post-title"]) !== null &&
    firstElement(doc, [".summary_image", ".tab-summary", "#manga-chapters-holder", ".page-content-listing"]) !== null;
}

// URL of the same manga on `provider`, or null when it can't be found.
// `pageCache` (optional) receives the fetched manga page so callers don't
// download it twice.
function resolveMangaOnProvider(provider, slug, pageCache) {
  var key = provider.key + "|" + slug;
  if (migrationCache[key] !== undefined) {
    return migrationCache[key] ? provider.baseUrl + "/manga/" + migrationCache[key] + "/" : null;
  }

  // 1) Same slug
  var directUrl = provider.baseUrl + "/manga/" + slug + "/";
  try {
    var direct = requestGET(directUrl);
    var directDoc = parseHTML(direct.body, directUrl);
    if (isMangaPage(directDoc)) {
      migrationCache[key] = slug;
      if (pageCache) { pageCache.url = directUrl; pageCache.response = direct; }
      return directUrl;
    }
  } catch (e) {
    if (isCaptchaError(e)) throw e;
    log("resolve: " + slug + " not on " + provider.name + " under the same slug (" + errMsg(e) + ")");
  }

  // 2) Search by the slug's words; accept only an exact slug or title match
  var query = slug.replace(/-/g, " ");
  var wanted = normalizeTitle(query);
  try {
    var searchUrl = provider.baseUrl + "/?s=" + encodeURIComponent(query) + "&post_type=wp-manga";
    var searchDoc = parseHTML(requestGET(searchUrl).body, searchUrl);
    var anchors = searchDoc.querySelectorAll(".post-title a");
    var best = null;
    var bestScore = 0;
    for (var i = 0; anchors && i < anchors.length; i++) {
      var href = anchors[i].getAttribute("href");
      var candSlug = href ? mangaSlug(toPrimaryUrl(href.trim())) : null;
      if (!candSlug) continue;
      var score = 0;
      if (candSlug === slug) score = 3;
      else if (normalizeTitle(anchors[i].textContent) === wanted) score = 2;
      else if (normalizeTitle(candSlug) === wanted) score = 1;
      if (score > bestScore) { bestScore = score; best = candSlug; }
    }
    if (best) {
      log("resolve: '" + slug + "' -> '" + best + "' on " + provider.name);
      migrationCache[key] = best;
      return provider.baseUrl + "/manga/" + best + "/";
    }
  } catch (e) {
    if (isCaptchaError(e)) throw e;
    log("resolve: search for " + slug + " on " + provider.name + " failed (" + errMsg(e) + ")");
  }

  log("resolve: '" + slug + "' not found on " + provider.name + " — using its original site");
  migrationCache[key] = "";
  return null;
}

// Fetches a manga page for `url`, preferring the active provider.
// Returns { url, response } where url is the page actually used.
function fetchMangaPage(url) {
  var urlProvider = providerForUrl(url);
  if (urlProvider && urlProvider.retired) {
    var oldSlug = mangaSlug(url);
    var pageCache0 = {};
    var found = oldSlug ? resolveMangaOnProvider(activeProvider, oldSlug, pageCache0) : null;
    if (!found) {
      throw new ScriptException("[" + PLATFORM + "] " + urlProvider.name + " is offline and '" + oldSlug +
        "' was not found on " + activeProvider.name + ". Try the other site in the plugin settings, or re-subscribe from search.");
    }
    return { url: found, response: pageCache0.response || requestGET(found) };
  }
  if (urlProvider && urlProvider.key !== activeProvider.key) {
    var slug = mangaSlug(url);
    if (slug) {
      var pageCache = {};
      var resolved = resolveMangaOnProvider(activeProvider, slug, pageCache);
      if (resolved) {
        if (pageCache.response) return { url: resolved, response: pageCache.response };
        try {
          return { url: resolved, response: requestGET(resolved) };
        } catch (e) {
          if (isCaptchaError(e)) throw e;
          log("fetchMangaPage: " + resolved + " failed (" + errMsg(e) + "), trying original " + url);
        }
      }
    }
  }
  return { url: url, response: requestGET(url) };
}

// ===========================
// Home
// ===========================

function parseHomeItems(doc, provider) {
  var items = doc.querySelectorAll(".page-item-detail");
  var posts = [];
  if (!items) return posts;

  items.forEach(function (item, index) {
    try {
      var ctx = "getHome item[" + index + "]";
      var mangaAnchor = requireElement(item, ".post-title a", ctx);
      var chapterAnchor = firstElement(item, [".chapter-item .chapter a", ".list-chapter .chapter a", ".chapter a"]);
      if (!chapterAnchor) throw new ScriptException("no chapter link in " + ctx);

      var mangaTitle = requireText(mangaAnchor, ctx + " manga");
      var mangaUrl = toPrimaryUrl(requireAttr(mangaAnchor, "href", ctx + " manga href"));
      var chapterName = requireText(chapterAnchor, ctx + " chapter");
      var chapterUrl = toPrimaryUrl(requireAttr(chapterAnchor, "href", ctx + " chapter href"));

      var postOnEl = item.querySelector(".post-on");
      var postedTime = postOnEl ? extractTimestamp(requireText(postOnEl, ctx + " post-on")) : 0;

      var thumbUrl = imageSrc(item.querySelector("img"));

      var authorId = new PlatformID(PLATFORM, channelIdValue(mangaUrl, ctx), config.id, PLATFORM_CLAIMTYPE);
      var author = new PlatformAuthorLink(authorId, mangaTitle, mangaUrl, thumbUrl, 0, "");

      var postId = new PlatformID(PLATFORM, chapterUrl, config.id, PLATFORM_CLAIMTYPE);

      // IMPORTANT: url is intentionally empty so Grayjay doesn't route post-click as content URL.
      var postItem = new PlatformPost({
        id: postId,
        author: author,
        name: chapterName,
        datetime: postedTime,
        url: "",
        description: "Open chapter"
      });

      logContentItem(ctx, postItem);
      posts.push(postItem);
    } catch (e) {
      log("getHome item[" + index + "] skipped: " + errMsg(e));
    }
  });
  return posts;
}

source.getHome = function (continuationToken) {
  log("getHome called provider=" + activeProvider.name);
  var lastError = null;

  for (var i = 0; i < HOME_PATHS.length; i++) {
    var homeUrl = activeProvider.baseUrl + HOME_PATHS[i];
    try {
      var doc = parseHTML(requestGET(homeUrl).body, homeUrl);
      var posts = parseHomeItems(doc, activeProvider);
      log("getHome " + homeUrl + " parsed count=" + posts.length);
      if (posts.length > 0) return new ContentPager(posts, false, { continuationToken: continuationToken });
      lastError = new ScriptException("[" + PLATFORM + "] no chapters found on " + homeUrl);
    } catch (e) {
      if (isCaptchaError(e)) throw e;
      log("getHome " + homeUrl + " failed: " + errMsg(e));
      lastError = e;
    }
  }

  throw lastError;
};

// ===========================
// Search
// ===========================

source.searchSuggestions = function (query) { return []; };

source.getSearchCapabilities = function () {
  return {
    types: [Type.Feed.Mixed],
    sorts: [Type.Order.Chronological],
    filters: [],
  };
};

source.search = function (query, type, order, filters, continuationToken) {
  log("search called query=" + query);
  return new ContentPager([], false, { query: query, continuationToken: continuationToken });
};

// ===========================
// Channel search
// ===========================

source.searchChannels = function (query, continuationToken) {
  log("searchChannels query=" + query + " provider=" + activeProvider.name);
  var searchUrl = activeProvider.baseUrl + "/?s=" + encodeURIComponent(query) + "&post_type=wp-manga";
  var doc = parseHTML(requestGET(searchUrl).body, searchUrl);

  var anchors = doc.querySelectorAll(".post-title a");
  log("searchChannels found anchors=" + (anchors ? anchors.length : 0));

  var channels = [];
  var seen = {};
  if (anchors) {
    anchors.forEach(function (a, index) {
      try {
        var ctx = "searchChannels[" + index + "]";
        var url = toPrimaryUrl(requireAttr(a, "href", ctx + " href"));
        if (!REGEX_CHANNEL_URL.test(url) || seen[url]) return;
        seen[url] = true;

        var name = requireText(a, ctx + " text");
        var row = a.closest ? a.closest(".c-tabs-item__content, .row, .page-item-detail") : null;
        var thumb = row ? imageSrc(row.querySelector("img")) : "";

        channels.push(new PlatformChannel({
          id: new PlatformID(PLATFORM, channelIdValue(url, ctx), config.id, PLATFORM_CLAIMTYPE),
          name: name,
          thumbnail: thumb,
          banner: "",
          subscribers: 0,
          description: "",
          url: url,
          urlAlternatives: [],
          links: {},
        }));
      } catch (e) {
        log("searchChannels item[" + index + "] skipped: " + errMsg(e));
      }
    });
  }

  log("searchChannels returning count=" + channels.length);
  return new ChannelPager(channels, false, { query: query, continuationToken: continuationToken });
};

// ===========================
// Channel
// ===========================

source.isChannelUrl = function (url) {
  url = asUrl(url);
  var ok = REGEX_CHANNEL_URL.test(url);
  log("isChannelUrl url=" + url + " match=" + ok);
  return ok;
};

function readMangaHeader(doc, context) {
  var titleEl = firstElement(doc, [".post-title h1", ".post-title h3", "h1"]);
  if (!titleEl) throw new ScriptException("[" + PLATFORM + "] TITLE NOT FOUND in " + context);
  var title = requireText(titleEl, context + " title");
  // Madara puts badges like "HOT"/"NEW" in a <span> inside the heading
  var badge = titleEl.querySelector("span");
  if (badge) {
    var badgeText = String(badge.textContent || "").trim();
    if (badgeText && title.indexOf(badgeText) === 0) title = title.substring(badgeText.length).trim();
  }
  var img = firstElement(doc, [".summary_image img", ".tab-summary img"]);
  return { title: title, thumb: imageSrc(img) };
}

source.getChannel = function (url) {
  var originalUrl = toPrimaryUrl(asUrl(url));
  log("getChannel url=" + originalUrl);

  var page = fetchMangaPage(originalUrl);
  var ctx = "getChannel(" + page.url + ")";
  var header = readMangaHeader(parseHTML(page.response.body, page.url), ctx);

  // Identity stays on the URL Grayjay asked about so the subscription is stable
  var channel = new PlatformChannel({
    id: new PlatformID(PLATFORM, channelIdValue(originalUrl, ctx), config.id, PLATFORM_CLAIMTYPE),
    name: header.title,
    thumbnail: header.thumb,
    banner: "",
    subscribers: 0,
    description: "",
    url: originalUrl,
    urlAlternatives: page.url !== originalUrl ? [page.url] : [],
    links: {},
  });

  log("getChannel return name=" + header.title + " source=" + page.url);
  return channel;
};

source.getChannelCapabilities = function () {
  return {
    types: [Type.Feed.Mixed],
    sorts: [Type.Order.Chronological],
    filters: [],
  };
};

// ===========================
// Channel contents (chapters)
// ===========================

function chapterItems(doc) {
  var items = doc.querySelectorAll("li.wp-manga-chapter");
  if (items && items.length > 0) return items;
  return doc.querySelectorAll("li");
}

// Chapter list for a manga page. Madara serves it from POST <manga>/ajax/chapters/;
// older setups render it inline or use admin-ajax.php with the post id.
function loadChapterItems(mangaUrl, mangaDoc, context) {
  var xhrHeaders = { "X-Requested-With": "XMLHttpRequest" };

  try {
    var apiUrl = mangaUrl + (mangaUrl.endsWith("/") ? "" : "/") + "ajax/chapters/";
    log(context + " chapterApiUrl=" + apiUrl);
    var postDoc = parseHTML(requestPOST(apiUrl, "", xhrHeaders).body, apiUrl);
    var items = chapterItems(postDoc);
    if (items && items.length > 0) return items;
    log(context + " ajax/chapters returned no chapters");
  } catch (e) {
    if (isCaptchaError(e)) throw e;
    log(context + " ajax/chapters failed: " + errMsg(e));
  }

  var inline = mangaDoc.querySelectorAll("li.wp-manga-chapter");
  if (inline && inline.length > 0) {
    log(context + " using inline chapter list");
    return inline;
  }

  var holder = firstElement(mangaDoc, ["#manga-chapters-holder[data-id]", ".rating-post-id"]);
  var mangaId = holder ? (holder.getAttribute("data-id") || holder.getAttribute("value")) : null;
  if (mangaId) {
    var adminUrl = originOf(mangaUrl) + "/wp-admin/admin-ajax.php";
    log(context + " trying " + adminUrl + " manga=" + mangaId);
    var adminDoc = parseHTML(
      requestPOST(adminUrl, "action=manga_get_chapters&manga=" + encodeURIComponent(mangaId),
        Object.assign({ "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" }, xhrHeaders)).body,
      adminUrl);
    var adminItems = chapterItems(adminDoc);
    if (adminItems && adminItems.length > 0) return adminItems;
  }

  throw new ScriptException("[" + PLATFORM + "] NO CHAPTERS FOUND in " + context);
}

function rememberImages(chapterUrl, images) {
  if (!images || !images.length) return;
  if (!imageCache[chapterUrl]) imageCacheOrder.push(chapterUrl);
  imageCache[chapterUrl] = images;
  while (imageCacheOrder.length > IMAGE_CACHE_LIMIT) delete imageCache[imageCacheOrder.shift()];
}

// Reads a chapter page: { images, title, manga }. Caches the image list.
function readChapterPage(chapterUrl) {
  var doc = parseHTML(requestGET(chapterUrl).body, chapterUrl);
  var imgs = doc.querySelectorAll(".reading-content img");
  var list = [];
  for (var i = 0; imgs && i < imgs.length; i++) {
    var src = imageSrc(imgs[i]);
    if (src && /^https?:\/\//.test(src)) list.push(src);
  }
  log("readChapterPage " + chapterUrl + " -> " + list.length + " pages");
  rememberImages(chapterUrl, list);
  var crumbs = doc.querySelectorAll(".breadcrumb li a");
  var heading = firstElement(doc, ["#chapter-heading", ".breadcrumb li.active", "h1"]);
  return {
    images: list,
    title: heading ? String(heading.textContent || "").trim() : "",
    manga: crumbs && crumbs.length > 1 ? String(crumbs[1].textContent || "").trim() : "",
  };
}

// Page image URLs of a chapter (cached). Returns [] when they can't be read.
function chapterImages(chapterUrl) {
  if (imageCache[chapterUrl]) return imageCache[chapterUrl];
  try {
    return readChapterPage(chapterUrl).images;
  } catch (e) {
    if (isCaptchaError(e)) throw e;
    log("chapterImages " + chapterUrl + " failed: " + errMsg(e));
    return [];
  }
}

// Link that sends Grayjay's browser to the chapter's own page. Items never link
// to a chapter URL directly: the plugin claims those (isContentDetailsUrl), and
// Grayjay opens claimed links from the feed or a post in its video player.
function forwardUrl(chapterUrl) {
  return READER_URL + "#o=" + encodeURIComponent(chapterUrl);
}

function commonPrefix(list) {
  if (!list.length) return "";
  var prefix = list[0];
  for (var i = 1; i < list.length && prefix; i++) {
    while (list[i].indexOf(prefix) !== 0) prefix = prefix.substring(0, prefix.length - 1);
  }
  return prefix.substring(0, prefix.lastIndexOf("/") + 1);
}

// Reader link for `chapters` (newest first, each { name, url, images }),
// opening chapters[selected]. Previous/next switch between these chapters
// inside the reader; "Previous" on the oldest one goes to olderUrl (a site page).
function readerUrl(chapters, mangaTitle, selected, olderUrl) {
  var parts = ["m=" + encodeURIComponent(mangaTitle), "s=" + selected];
  if (olderUrl) parts.push("x=" + encodeURIComponent(olderUrl));
  chapters.forEach(function (ch, j) {
    var prefix = commonPrefix(ch.images);
    parts.push("t" + j + "=" + encodeURIComponent(ch.name));
    parts.push("o" + j + "=" + encodeURIComponent(ch.url));
    parts.push("p" + j + "=" + encodeURIComponent(prefix));
    parts.push("i" + j + "=" + ch.images.map(function (u) { return encodeURIComponent(u.substring(prefix.length)); }).join("|"));
  });
  return READER_URL + "#" + parts.join("&");
}

// Chapter list (newest first) from the ajax/inline chapter markup.
function parseChapters(listItems, context) {
  var chapters = [];
  listItems.forEach(function (li, index) {
    try {
      var a = requireElement(li, "a", "chapter[" + index + "]");
      var iEl = li.querySelector(".chapter-release-date i") || li.querySelector("i");
      chapters.push({
        name: requireText(a, "chapter[" + index + "] text"),
        url: toPrimaryUrl(requireAttr(a, "href", "chapter[" + index + "] href")),
        time: iEl ? extractTimestamp(requireText(iEl, "chapter[" + index + "] date")) : 0,
      });
    } catch (e) {
      log(context + " item[" + index + "] skipped: " + errMsg(e));
    }
  });
  return chapters;
}

source.getChannelContents = function (url, type, order, filters, continuationToken) {
  var originalUrl = toPrimaryUrl(asUrl(url));
  log("getChannelContents url=" + originalUrl);

  var page = fetchMangaPage(originalUrl);
  var ctx = "getChannelContents(" + page.url + ")";
  var mangaDoc = parseHTML(page.response.body, page.url);
  var header = readMangaHeader(mangaDoc, ctx);

  // Author link keeps the subscribed URL so the feed groups under the subscription
  var authorId = new PlatformID(PLATFORM, channelIdValue(originalUrl, ctx), config.id, PLATFORM_CLAIMTYPE);
  var author = new PlatformAuthorLink(authorId, header.title, originalUrl, header.thumb, 0, "");

  var listItems = loadChapterItems(page.url, mangaDoc, ctx);
  log(ctx + " chapter count=" + listItems.length);

  var chapters = parseChapters(listItems, ctx);
  var thumbs = new Thumbnails(header.thumb ? [new Thumbnail(header.thumb, 0)] : []);
  var posts = [];

  if (chapterStyle === CHAPTER_STYLE_READER) {
    // Image lists for the newest chapters (cached, so a refresh only fetches new ones)
    var pageProvider = providerForUrl(page.url);
    var canRead = !(pageProvider && pageProvider.readerImages === false);
    for (var n = 0; canRead && n < chapters.length && n < READER_PREFETCH; n++) {
      chapters[n].images = chapterImages(chapters[n].url);
    }
    // The newest chapters with pages share one reader link (selected index differs)
    var ready = [];
    while (ready.length < chapters.length && chapters[ready.length].images && chapters[ready.length].images.length > 0) {
      ready.push(chapters[ready.length]);
    }
    var older = chapters[ready.length] ? chapters[ready.length].url : null;
    chapters.forEach(function (ch, i) {
      ch.link = i < ready.length ? readerUrl(ready, header.title, i, older) : forwardUrl(ch.url);
    });
  } else {
    chapters.forEach(function (ch) { ch.link = forwardUrl(ch.url); });
  }

  chapters.forEach(function (ch, index) {
    var postId = new PlatformID(PLATFORM, ch.url, config.id, PLATFORM_CLAIMTYPE);
    var item;

    if (chapterStyle === CHAPTER_STYLE_READER) {
      // Opens ch.link in Grayjay's in-app browser (reader page or the chapter page)
      item = new PlatformNestedMediaContent({
        id: postId,
        author: author,
        name: ch.name,
        datetime: ch.time,
        url: ch.url,
        thumbnails: thumbs,
        contentUrl: ch.link,
        contentName: ch.name,
        contentThumbnails: thumbs,
      });
    } else {
      var htmlBody =
        '<div style="padding:12px;">' +
        '<p><a href="' + ch.link + '">Open chapter in browser</a></p>' +
        '<p></p>' +
        '</div>';
      item = new PlatformPostDetails({
        id: postId,
        author: author,
        name: ch.name,
        datetime: ch.time,
        url: ch.url,
        description: "",
        content: htmlBody,
        textType: Type.Text.HTML
      });
    }

    logContentItem(ctx + " item[" + index + "]", item);
    posts.push(item);
  });

  log(ctx + " returning count=" + posts.length);
  return new ContentPager(posts, false, { continuationToken: continuationToken });
};

// ===========================
// Content details (chapter URLs)
//
// Subscription items saved by older plugin versions are posts without their
// details; opening one makes Grayjay ask for the chapter URL. This answers
// with a post that links to the reader. After a Subscriptions refresh those
// items are replaced by in-app reader items.
// ===========================

source.isContentDetailsUrl = function (url) {
  return REGEX_CHAPTER_URL.test(asUrl(url));
};

source.getContentDetails = function (url) {
  var chapterUrl = toPrimaryUrl(asUrl(url));
  var m = REGEX_CHAPTER_URL.exec(chapterUrl);
  if (!m) throw new ScriptException("[" + PLATFORM + "] not a chapter URL: " + chapterUrl);
  var slug = m[1], chapterSlug = m[2];
  var mangaUrl = chapterUrl.substring(0, chapterUrl.indexOf("/manga/") + 7) + slug + "/";

  // A chapter from another (or retired) site is read from the selected site
  var fetchUrl = chapterUrl;
  var p = providerForUrl(chapterUrl);
  if (p && p.key !== activeProvider.key) {
    var resolved = resolveMangaOnProvider(activeProvider, slug);
    if (resolved) fetchUrl = resolved + chapterSlug + "/";
    else if (p.retired) {
      throw new ScriptException("[" + PLATFORM + "] " + p.name + " is offline and '" + slug + "' was not found on " + activeProvider.name);
    }
  }

  var fetchProvider = providerForUrl(fetchUrl);
  var page = fetchProvider && fetchProvider.readerImages === false
    ? { images: [], title: "", manga: "" }
    : readChapterPage(fetchUrl);
  var chapterName = page.title || chapterSlug.replace(/-/g, " ");
  if (page.manga && chapterName.indexOf(page.manga + " - ") === 0) chapterName = chapterName.substring(page.manga.length + 3);
  var mangaName = page.manga || slug.replace(/-/g, " ");
  var link = page.images.length > 0
    ? readerUrl([{ name: chapterName, url: fetchUrl, images: page.images }], mangaName, 0, null)
    : forwardUrl(fetchUrl);

  var author = new PlatformAuthorLink(
    new PlatformID(PLATFORM, channelIdValue(mangaUrl, "getContentDetails"), config.id, PLATFORM_CLAIMTYPE),
    mangaName, mangaUrl, "", 0, "");

  return new PlatformPostDetails({
    id: new PlatformID(PLATFORM, chapterUrl, config.id, PLATFORM_CLAIMTYPE),
    author: author,
    name: chapterName,
    datetime: 0,
    url: chapterUrl,
    description: "",
    content:
      '<div style="padding:12px;">' +
      '<p><a href="' + link + '">' + (page.images.length > 0 ? "Open chapter in reader</a> (" + page.images.length + " pages)" : "Open chapter</a>") + '</p>' +
      '<p>This item was saved by an older plugin version. Pull down to refresh Subscriptions; ' +
      'chapters then open inside Grayjay.</p>' +
      '</div>',
    textType: Type.Text.HTML
  });
};
