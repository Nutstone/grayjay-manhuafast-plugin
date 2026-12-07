# Grayjay manhua plugin (ManhuaFast / ManhuaUS / ManhuaPlus)

Follow manhua in [Grayjay](https://grayjay.app): subscribe to a manga and its new
chapters appear in your Subscriptions feed.

## Install

In Grayjay, add a source from this URL:

```
https://nutstone.github.io/grayjay-manhuafast-plugin/ManhuaFastConfig.json
```

## Providers

Pick the site under the plugin's settings → **Provider**:

| Provider   | Site                   | Notes                                        |
|------------|------------------------|----------------------------------------------|
| ManhuaFast | manhuafast.com / .net  | Cloudflare check (see below)                 |
| ManhuaUS   | manhuaus.com           | Cloudflare check (see below)                 |
| ManhuaPlus | manhuaplus.com         | Default, works without a check               |

Subscriptions follow the selected provider: a manga you subscribed to on one
site is looked up on the selected one (same name, then search). If it isn't
there, it keeps loading from its original site.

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
node live-test.js            # all providers
node live-test.js ManhuaPlus # one provider
```

Sites that answer with a Cloudflare check from your network are reported as
blocked, and the test checks that the plugin asks Grayjay for a captcha there.
