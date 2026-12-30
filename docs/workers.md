# Cloudflare Workers deployment

| Worker | Role |
| --- | --- |
| `xfuraffinity-dev` | Serves `dev.xfuraffinity.net` |
| `xfuraffinity-production` | Serves `xfuraffinity.net` and `www.xfuraffinity.net` |
| `xfuraffinity-status-dev` | Logs FurAffinity outcomes from real preview requests |
| `xfuraffinity-status-production` | Receives FurAffinity outcomes from real production requests and can update the FurAffinity component |

## Credentials and deployments

- Set the GitHub Actions variable `CLOUDFLARE_ACCOUNT_ID` and secret `CLOUDFLARE_API_TOKEN`. The token needs Workers Scripts Write on the Cloudflare account.
- Store `SESSION_A` and `SESSION_B` as Worker secrets on each application Worker.
- Store `STATUSPAGE_API_TOKEN` as a Worker secret on the production status Worker before enabling publishing.

Pull requests run the existing checks, build all four Worker bundles, and smoke test the Worker runtime locally. Updates to `main` deploy and test dev. Run **Deploy Cloudflare Workers** from `main` with **publish_production** selected to deploy that same tested revision to the production Workers. Manage hostnames and routes in Cloudflare separately from version deployments.

## Verify a release

1. Run `node scripts/smoke-worker.mjs https://dev.xfuraffinity.net 61378430` and try a chat unfurl. Confirm the preview shows a real logged-in image and the oEmbed link points to dev.
2. After the production deploy succeeds, run `node scripts/smoke-worker.mjs https://xfuraffinity.net 61378430` and
   `node scripts/smoke-worker.mjs https://www.xfuraffinity.net 61378430 https://xfuraffinity.net`.
3. Review Workers Issues and `SubmissionRequest` outcomes. FurAffinity blocks, expired sessions, and upstream errors can render as HTTP 200 embeds.

## Statuspage

When an embed request misses the cache, check `FurAffinityObservation` on the app Worker or `StatusObservation` on the status Worker. Browser redirects and cache hits provide no fresh upstream signal. During idle periods the page keeps its last published state.

With `STATUSPAGE_PUBLISH=true` in the production environment in `wrangler.status.jsonc`, two matching observations within five minutes can change **FurAffinity** between Operational and Partial Outage. Publishing pauses during active incidents or maintenance. **xFurAffinity Service** represents the embed service itself and is managed separately from these upstream observations.

## Investigating parser alerts

In Workers Logs for `xfuraffinity-production`, filter for `event = SubmissionRequest`, `submissionResult = error`, and entries with `parseFailure`. Use the alert time as the starting point and include the preceding few minutes for alert delivery lag. The `submissionId` and `route` fields identify the submission and whether the request was for a preview or oEmbed.

`parseFailure` identifies the missing fields or other validation failure. `upstreamStatus`, `upstreamHost`, `upstreamContentType`, `upstreamCfRay`, `upstreamChallenge`, and `upstreamBodyLength` describe the response at the time of the error. `upstreamSystemNotice` contains up to 240 characters of redacted text when FurAffinity returned a recognized system-message layout. Use the invocation's Ray ID to match the request in Workers Logs and `upstreamCfRay` to identify the separate request to FurAffinity.

## Rollback

In the Cloudflare dashboard, open **Workers & Pages** and select **Deployments** for the affected Worker. Choose the last known-good version and use **Rollback**. If both Workers need rolling back, restore `xfuraffinity-status-production` first and then `xfuraffinity-production`, using versions with the same release tag. Leave the production routes attached and rerun both production smoke checks. [Cloudflare rollback documentation](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
