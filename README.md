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

## Cloudflare

When a site answers the plugin with a Cloudflare check, Grayjay shows
**"Captcha required"**. Confirm and pass the check once in the window that opens.

`USER_AGENT` in `ManhuaFastScript.js` and `captcha.userAgent` in
`ManhuaFastConfig.json` must stay identical: Cloudflare ties its clearance cookie
to the User-Agent that passed the check.

## Files

- `ManhuaFastConfig.json`, `ManhuaFastScript.js`: the plugin.
- `reader.html`: forwards chapters saved by plugin versions 9–12 to the chapter page.
- `test/live-test.js`: runs the real script against the live sites.

```
cd test
npm install
node live-test.js
```
