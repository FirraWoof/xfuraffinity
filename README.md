# xfuraffinity

Like fxtwitter, but for furaffinity. Fix embeds on chat platforms, and display mature content by default.

[![](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2F06g33ycs8qmy.statuspage.io%2Fapi%2Fv2%2Fstatus.json&query=status.description&label=xFurAffinity&link=https%3A%2F%2Fxfuraffinity.statuspage.io%2F)](https://firrawoof.github.io/xfuraffinity/)

## Cloudflare Workers

The [preview Worker](https://dev.xfuraffinity.net/health) runs the same service as production. The app caches parsed
submissions for up to seven days in each Cloudflare data center and records request events in Workers Logs.

For local development, copy `.env.example` to `.dev.vars`, set `SESSION_A` and `SESSION_B`, and run `pnpm dev`.

Check `/health` and `/oembed?id=<submission-id>` in a browser. Open `/view/<submission-id>` for the normal
FurAffinity redirect, or request that URL with a bot user agent to inspect the embed HTML.

See the [Workers runbook](docs/workers.md) for deployment, monitoring, and rollback.

## GIFs in Telegram

Telegram seems to have a funny way of handling GIFs in embeds. It would seem that `og:video` properties need to be
included, but not only that, the `og:video:type` also needs to be `video/mp4` (as opposed to, say, `video/gif`, which
doesn't necessarily make sense, but hey, it _is_ a gif).

Hopefully this can be useful to others trying to embed GIFs in Telegram!

Another option is to convert GIFs to MP4s, which is very easy with `ffmpeg`, but not always possible.
