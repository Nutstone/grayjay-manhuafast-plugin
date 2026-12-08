# Grayjay manhua plugin (ManhuaUS / ManhuaPlus)

Follow manhua in [Grayjay](https://grayjay.app): subscribe to a manga and its new
chapters appear in your Subscriptions feed. Tap a chapter, then **Open chapter in
browser**: the chapter opens in your phone's browser.

Chapters deliberately do not open inside Grayjay. Its built-in browser cannot be
filtered by an ad blocker such as AdGuard (Grayjay does not accept the blocker's
certificate, so only DNS blocking applies there), and these sites are unusable
without one.

## Install

In Grayjay, add a source from this URL:

```
https://nutstone.github.io/grayjay-manhuafast-plugin/ManhuaFastConfig.json
```

## Sites

| Site       | Address        | Notes                          |
|------------|----------------|--------------------------------|
| ManhuaUS   | manhuaus.com   | Cloudflare check (see below)   |
| ManhuaPlus | manhuaplus.com | Default, works without a check |

The **Site** setting chooses which site Home and manga search use. A subscription
always loads from the site it was made on.

ManhuaFast is offline and was removed. Subscriptions made there show "ManhuaFast is
offline": search for the manga again and re-subscribe.

## Cloudflare

When a site answers the plugin with a Cloudflare check, Grayjay shows
**"Captcha required"**. Confirm and pass the check once in the window that opens.

Cloudflare ties its clearance cookie to the browser identity (User-Agent) that passed
the check, so the plugin sends the one the captcha window used
(`bridge.captchaUserAgent`). This check is separate from the one your own browser may
show when a chapter opens there.

## Files

- `ManhuaFastConfig.json`, `ManhuaFastScript.js`: the plugin.
- `reader.html`: forwards chapters saved by plugin versions 9–12 to the chapter page.
- `test/live-test.js`: runs the real script against the live sites.

```
cd test
npm install
node live-test.js
```
