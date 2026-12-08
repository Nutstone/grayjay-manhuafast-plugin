# Grayjay manhua plugin (ManhuaUS / ManhuaPlus)

Follow manhua in [Grayjay](https://grayjay.app): subscribe to a manga and its new
chapters appear in your Subscriptions feed. Tapping a chapter opens the site's
chapter page inside Grayjay.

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

Grayjay draws chapters with a "missing plugin" overlay in the feed. That is how it
shows the one item type that opens a link in its in-app browser; tapping works.

Cloudflare also guards ManhuaUS's images, and Grayjay's image loader cannot pass the
check. For that site the plugin downloads the cover itself and hands it to Grayjay
directly, for the manga's icon and its 10 newest chapters. A subscription made from
the search list gets its icon once the manga's page has been opened.

Grayjay has no "read" marker for chapters: its watched state and the Watched filter
in Subscriptions apply to videos only.

## Cloudflare

When a site answers the plugin with a Cloudflare check, Grayjay shows
**"Captcha required"**. Confirm and pass the check once in the window that opens.

After the window closes, repeat the search or refresh: Grayjay does not retry by
itself. When the last check is still valid the window only flashes and closes.

How it works:

- Cloudflare ties its clearance cookie to the browser identity (User-Agent) that
  passed the check. The config sets no captcha User-Agent, so the captcha window and
  Grayjay's in-app browser share one, and the plugin sends that one
  (`bridge.captchaUserAgent`).
- Grayjay's captcha window closes as soon as it sees a clearance cookie, including an
  expired one left from an earlier check. So the plugin gives the window a small page
  of its own that shows the site in a frame and, once the site really answers,
  requests the address the window waits for (`completionUrl`).

An ad blocker that filters Grayjay (AdGuard, for example) can stop Cloudflare's check
from loading: "Incompatible browser extension or network configuration". Pause it for
the check, or allow `challenges.cloudflare.com`.

## Files

- `ManhuaFastConfig.json`, `ManhuaFastScript.js`: the plugin.
- `reader.html`: forwards chapters saved by plugin versions 9–12 to the chapter page.
- `test/live-test.js`: runs the real script against the live sites.

```
cd test
npm install
node live-test.js
```
