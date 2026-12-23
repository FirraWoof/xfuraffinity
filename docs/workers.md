# Cloudflare Workers deployment

| Worker | Role |
| --- | --- |
| `xfuraffinity-dev` | Serves `dev.xfuraffinity.net` |
| `xfuraffinity-production` | Serves production after the routes are attached |
| `xfuraffinity-status-dev` | Runs an uncached embed check against dev every five minutes and logs the result |
| `xfuraffinity-status-production` | Checks production and can update the xFurAffinity Service component after publishing is enabled |

## Credentials and deployments

- Set the GitHub Actions variable `CLOUDFLARE_ACCOUNT_ID` and secret `CLOUDFLARE_API_TOKEN`. The token needs Workers Scripts Write on the Cloudflare account.
- Store `SESSION_A` and `SESSION_B` as Worker secrets on each application Worker. Set a separate random `EMBED_PROBE_TOKEN` for each environment, shared by that environment’s app and status Workers.
- Store `STATUSPAGE_API_TOKEN` as a Worker secret on the production status Worker before enabling publishing.

Pull requests run the existing checks, build all four Worker bundles, and smoke test the Worker runtime locally. Updates to `main` deploy and test dev. Run **Deploy Cloudflare Workers** from `main` with **publish_production** selected to deploy that same tested revision to the production Workers. The workflow publishes Worker versions. Manage hostnames and cron triggers in Cloudflare separately so a code release leaves routing and monitoring schedules intact.

## Before switching traffic

1. Run `node scripts/smoke-worker.mjs https://dev.xfuraffinity.net 61378430` and try a chat unfurl. Confirm the preview shows a real logged-in image and the oEmbed link points to dev.
2. In Workers Logs, check `EmbedHealthCheck` on the dev status Worker. Its authenticated probe fetches the sample and image directly from FurAffinity. When logged-out or failed fetches occur, the check records a failure after retrying. Review Workers Issues for unexpected errors. Use `SubmissionRequest.submissionResult` to track FurAffinity blocks, expired sessions, and upstream errors that render as HTTP 200 embeds.
3. Confirm both `xfuraffinity.net` and `www.xfuraffinity.net` have their proxied Tunnel CNAMEs and that Docker is healthy. Keep the Tunnel and the Docker build available for rollback.

## Cutover

1. In Cloudflare, attach the two Worker Routes `xfuraffinity.net/*` and `www.xfuraffinity.net/*` to `xfuraffinity-production`. Keep the Tunnel CNAMEs.
2. Run `node scripts/smoke-worker.mjs https://xfuraffinity.net 61378430` and
   `node scripts/smoke-worker.mjs https://www.xfuraffinity.net 61378430 https://xfuraffinity.net`.
   Watch `SubmissionRequest` outcomes and cache misses as the edge caches fill.
3. Enable the five-minute cron trigger on `xfuraffinity-status-production` with `STATUSPAGE_PUBLISH=false` first. Confirm the scheduled check reaches the production Worker and the uncached check passes.
4. After testing failure and recovery against a test component, set `STATUSPAGE_PUBLISH=true` for the production status Worker and retire the old automation for **xFurAffinity Service**. The monitor updates that component between Operational and Partial Outage. It pauses for active incidents or maintenance. The FurAffinity component and incident communications remain under their existing controls.

Use the production environment in `wrangler.status.jsonc` to record the live schedule and publishing setting. Run `pnpm exec wrangler triggers deploy --config wrangler.status.jsonc --env production` to apply the schedule from the configuration.

## Rollback

Pause the production status monitor if publishing is enabled. Remove the two Worker Routes so the existing DNS records send traffic through the Tunnel again. Verify both production hostnames, and re-enable the previous Statuspage automation if it was retired. Leave dev available for diagnosis.
