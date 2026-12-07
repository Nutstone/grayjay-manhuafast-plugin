# Grayjay manhua plugin (ManhuaUS / ManhuaPlus)

Follow manhua in [Grayjay](https://grayjay.app): subscribe to a manga and its new
chapters appear in your Subscriptions feed.

## Install

In Grayjay, add a source from this URL:

```
https://nutstone.github.io/grayjay-manhuafast-plugin/ManhuaFastConfig.json
```

## Sites

Pick the site under the plugin's settings → **Site**:

| Site       | Address        | Notes                                |
|------------|----------------|--------------------------------------|
| ManhuaUS   | manhuaus.com   | Cloudflare check (see below)         |
| ManhuaPlus | manhuaplus.com | Default, works without a check       |

Subscriptions follow the selected site: a manga you subscribed to on one site is
looked up on the selected one (same name, then search).

ManhuaFast is offline and was removed. Existing ManhuaFast subscriptions keep
working: each manga is looked up on the selected site. If it isn't there, the
subscription shows an error; re-subscribe from search.

## Reading chapters

Plugin settings → **Open chapters**:

- **In-app reader** (default): tapping a chapter in Subscriptions or on a manga page
  opens it inside Grayjay. The newest 3 chapters of each manga open in
  [`reader.html`](reader.html): all pages stacked, tap the lower part of the screen
  to scroll down, the top part to scroll up, next/previous chapter at the bottom.
  Older chapters open the site's own page.
  ManhuaUS always opens its own page (no tap-to-scroll): Cloudflare guards its
  images too, and only the site's page can pass that check. Grayjay draws these items with a
  "missing plugin" overlay in the feed; tapping them still works.
- **Post (external browser)**: the previous style; the chapter link opens your browser.

## Cloudflare

When a site answers with a Cloudflare check, Grayjay shows **"Captcha required"**.
Confirm, pass the check once in the window that opens, and the plugin works again
until the site asks for a new check.

The plugin sends the same User-Agent as Grayjay's captcha browser
(`USER_AGENT` in `ManhuaFastScript.js` and `captcha.userAgent` in
`ManhuaFastConfig.json` must stay identical), because Cloudflare ties its
clearance cookie to it.

## Live test

`test/live-test.js` runs the real plugin script against the live sites in a small
Grayjay-like runtime (home feed, manga page, chapter list, search, opening a
chapter, old ManhuaFast subscriptions, captcha handling):

```
cd test
npm install
node live-test.js            # all sites
node live-test.js ManhuaPlus # one site
```

Sites that answer with a Cloudflare check from your network are reported as
blocked, and the test checks that the plugin asks Grayjay for a captcha there.
