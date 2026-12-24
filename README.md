# xfuraffinity

Like fxtwitter, but for furaffinity. Fix embeds on chat platforms, and display mature content by default.

[![](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2F06g33ycs8qmy.statuspage.io%2Fapi%2Fv2%2Fstatus.json&query=status.description&label=xFurAffinity&link=https%3A%2F%2Fxfuraffinity.statuspage.io%2F)](https://firrawoof.github.io/xfuraffinity/)

## Cloudflare Workers preview

The [preview Worker](https://dev.xfuraffinity.net/health) shares the FurAffinity client and embed rendering with
the Docker app. It caches parsed submissions for up to seven days in each Cloudflare data center and records
request events in Workers Logs.

For local development, set `SESSION_A` and `SESSION_B` in the ignored `.dev.vars` file and run
`pnpm exec wrangler dev --config wrangler.jsonc --config wrangler.status.jsonc --var PUBLIC_URL:http://localhost:8787`.

Check `/health` and `/oembed?id=<submission-id>` in a browser. Open `/view/<submission-id>` for the normal
FurAffinity redirect, or request that URL with a bot user agent to inspect the embed HTML.

See the [Workers deployment and cutover runbook](docs/workers.md) for GitHub Actions, monitoring, and rollback.

## GIFs in Telegram

Telegram seems to have a funny way of handling GIFs in embeds. It would seem that `og:video` properties need to be
included, but not only that, the `og:video:type` also needs to be `video/mp4` (as opposed to, say, `video/gif`, which
doesn't necessarily make sense, but hey, it _is_ a gif).

Hopefully this can be useful to others trying to embed GIFs in Telegram!

Another option is to convert GIFs to MP4s, which is very easy with `ffmpeg`, but not always possible.
