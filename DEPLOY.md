# Deploying Boston Site GIS

A public, free-to-run deployment: the React map on **Vercel**, the Bun API and the MCP server as
one **AWS Lambda** behind a Function URL, and Postgres + PostGIS on **Neon**. Everyone can use it
without a key; the guards below keep an open endpoint from running up a bill.

```
Browser (Vercel) ──GET /api/...──▶ Lambda: Bun API ──▶ Neon Postgres + PostGIS
Claude / MCP clients ──POST /mcp──▶   └─ MCP server (same process, calls the API on loopback)
```

| Piece | Host | Free allowance |
| --- | --- | --- |
| React + Mapbox UI | Vercel (Hobby) | Free for personal projects |
| Bun API + MCP server | AWS Lambda (container image) + Function URL | 1M requests and 400,000 GB-seconds a month, always free |
| Postgres + PostGIS | Neon (Free) | 1 GB storage and 100 CU-hours a month per project; stops at its limits instead of billing |
| Daily caps' counts | DynamoDB (provisioned, 20 write units) | 25 read and 25 write units, always free |

You need: Bun, the [AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html)
and [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html)
(signed in with `aws configure`), Docker Desktop, `psql`, and accounts on Neon, Vercel and Mapbox.

## 1. Database on Neon

1. Create a Neon project `boston-site-gis`: Postgres 17, region **AWS US East 2 (Ohio)**
   (the same region as the Lambda; any region works if you deploy both there), database `neondb`.
2. Check the data fits in 1 GB, on your local database: `bun run db:psql -c "SELECT pg_size_pretty(pg_database_size(current_database()));"`
3. Copy Neon's **direct** (not pooled) connection string for the owner role, then from `server/`:

   ```sh
   export NEON_OWNER_URL='postgres://neondb_owner:...@ep-....us-east-2.aws.neon.tech/neondb?sslmode=require'
   DATABASE_URL="$NEON_OWNER_URL" bun run migrate     # PostGIS, tables and indexes
   ```

4. Load the data. Either copy it from your local Docker database (fastest):

   ```sh
   docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --data-only --no-owner -Fc \
     -t street_segments -t parcels -t utilities' > /tmp/boston.dump
   pg_restore --data-only --no-owner -d "$NEON_OWNER_URL" /tmp/boston.dump
   ```

   or re-run the seed against Neon: `DATABASE_URL="$NEON_OWNER_URL" bun run seed`.
5. Refresh statistics and create the read-only role the API uses (pick a long random password):

   ```sh
   psql "$NEON_OWNER_URL" -c 'ANALYZE;'
   psql "$NEON_OWNER_URL" -v password='a-long-random-password' -f ../deploy/readonly-role.sql
   ```

6. Build the app's connection string from Neon's **pooled** host (it has `-pooler` in the name)
   with the new role: `postgres://app_readonly:PASSWORD@ep-...-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require`.
   Replace `PASSWORD` with the role's password and `ep-...-pooler…` with the host from your Neon
   connection string; don't paste Neon's whole string into it. The result is one URL with one `@`
   and the user `app_readonly`, never `neondb_owner`. If the password has `@ / ? #` in it, URL-encode them.
   Check it before deploying (input hidden): `read -rs DATABASE_URL && export DATABASE_URL && bun run src/scripts/check-database-url.ts`.
   Optional check: point your local API at it (`DATABASE_URL=... DB_PREPARE=false bun run dev`)
   and search for a street in the local web app.

Neon pauses compute after 5 minutes idle, so the first request after a quiet spell takes a moment.

## 2. API and MCP server on AWS Lambda

`deploy/api.Dockerfile` packages the server with the
[AWS Lambda Web Adapter](https://github.com/awslabs/aws-lambda-web-adapter), which turns each
invocation into an ordinary HTTP request, so `Bun.serve`, its routes and `Bun.SQL` run unchanged.
`deploy/template.yaml` adds the Function URL, the guards and a $1 budget alert. From the repository root:

```sh
sam build -t deploy/template.yaml
sam deploy --guided --stack-name boston-site-gis --region us-east-2 --resolve-image-repos --capabilities CAPABILITY_IAM
```

Answer the prompts:

| Prompt | Value |
| --- | --- |
| DatabaseUrl | the pooled `app_readonly` string from step 1.6 |
| AllowedOrigins | your Vercel URL, e.g. `https://boston-site-gis.vercel.app` (fill in after step 3 and redeploy, or guess the name now) |
| AlertEmail | your email (confirm the AWS Budgets email) |
| PublicAccess | `true` |
| MapboxStaticToken | leave empty; set it afterwards with `deploy/set-mapbox-token.sh` (see below) |
| ReservedConcurrency | `5` (use `0` if the deploy fails because your account can't reserve concurrency) |

The output **ApiUrl** is the API's public address; the MCP endpoint is that address plus `/mcp`.
Check it:

```sh
curl "$API_URL/api/health"                    # {"status":"ok","postgis":"3.x..."}
curl "$API_URL/api/streets?q=boylston"
```

Later changes: `sam build -t deploy/template.yaml && sam deploy`. The answers are saved in
`samconfig.toml`, except the two `NoEcho` secrets, `DatabaseUrl` and `MapboxStaticToken`. For any
parameter missing from `samconfig.toml`, `sam deploy` asks CloudFormation to keep its current value
(UsePreviousValue), so a code deploy keeps the connection string and the token as they are. Keep it
that way: never put either in `samconfig.toml` or `--parameter-overrides`, where an old value
would replace the current one.

To change only a secret, without a build, use the scripts in `deploy/`. Each asks for the value
without echoing it, checks it, updates that one parameter (the others keep their values) and calls
`/api/health`:

- `deploy/set-database-url.sh`: checks the connection string by connecting as that role.
- `deploy/set-mapbox-token.sh`: checks the token with one small Mapbox request.

### Map pictures for the MCP server (optional)

The MCP tool `map_snapshot` draws a street with the Mapbox Static Images API, which needs a token
on the server. Without one, the tool answers that it isn't set up and everything else works.

1. In your Mapbox account, create a **public** token (`pk.…`) with the default scopes and **no URL
   restrictions**. The server sends no page address, so a token restricted to your site's URLs
   is refused. Use a separate token from the web app's (that one is restricted to your site).
2. After the first deploy (the stack needs the `MapboxStaticToken` parameter), run
   `deploy/set-mapbox-token.sh` from the repository root.
3. In Mapbox, turn on usage alerts. Each picture is one Static Images request; the rate limit and
   the concurrency cap below apply to `/mcp` too, so they cap these requests as well.

`map_link` needs no token: it links to `https://bostongis.vipin.lambat.org` unless the function sets
`BOSTON_SITE_GIS_SITE_URL`.

## 3. Front end on Vercel

1. Import the GitHub repo in Vercel and set **Root Directory** to `web` (`web/vercel.json` sets the
   build: Bun, Vite, `dist`).
2. Environment variables:
   - `VITE_API_URL`: the ApiUrl from step 2, no trailing slash.
   - `VITE_MAPBOX_TOKEN`: a **public** Mapbox token (`pk.…`).
3. Deploy. Then in your Mapbox account, restrict the token to your Vercel URL and turn on usage alerts.
4. If the Vercel URL differs from what you gave AllowedOrigins, redeploy the API with the right one.

## 4. Connect the MCP server to Claude

The MCP server speaks Streamable HTTP, stateless, at `$API_URL/mcp`. Test it with the
[MCP Inspector](https://modelcontextprotocol.io/docs/tools/inspector) (transport: Streamable HTTP),
then add it to Claude as a custom connector with the same URL and ask, for example:
*"Which utilities are within 100 m of Boylston St?"* or *"Show me Boylston St with its parcels and
utilities."* (`map_snapshot`, a picture, and `map_link`, a link to the live map). For local use,
`.mcp.json` still runs the stdio version for Claude Code.

## Open but safe: the guards

The API is read-only, so the risks of an open endpoint are a surprise bill and downtime. These cap both:

| Guard | Where | Setting |
| --- | --- | --- |
| Off switch: every request answers 503 | `server/src/guard.ts` | `PUBLIC_ACCESS=false` (Lambda console → Configuration → Environment variables, or redeploy with `PublicAccess=false`) |
| Per-IP rate limit, 429 with Retry-After (also for `/mcp`, so for `map_snapshot`'s Mapbox requests) | `server/src/guard.ts` | `RATE_LIMIT_PER_MIN=60` |
| Daily caps per client IP and for everyone together, reset at midnight Boston time (see below) | `server/src/dailyCaps.ts` | `DAILY_*` in `deploy/template.yaml` |
| CORS for the deployed front end only | `server/src/guard.ts` | `ALLOWED_ORIGINS` |
| Browser caching of results | `server/src/guard.ts` | `CACHE_MAX_AGE_S=300` |
| Input limits (distance ≤ 200 m, ≤ 100 m for utilities, capped results) | `server/src/app.ts`, `mcp/src/server.ts` | in code |
| Read-only database role, 3 s statement timeout | `deploy/readonly-role.sql` | in the database |
| The Mapbox Static Images token stays on the server, never in a reply or a log | `mcp/src/snapshot.ts` | `MapboxStaticToken` (`NoEcho`) |
| At most 5 copies running at once | `deploy/template.yaml` | `ReservedConcurrency` |
| Email when spend passes $0.50 or is forecast above $1 | `deploy/template.yaml` | `AlertEmail` |
| Neon stops at its free limits instead of billing | Neon Free plan | — |

All guard settings are off unless set, so local development is unchanged.

### Daily caps

The per-minute limit stops bursts; the daily caps put a ceiling on a whole day:

| What | Per client IP per day | Everyone together per day |
| --- | --- | --- |
| Website requests (`GET /api/...`, not `/api/health`) | 5,000 | no cap |
| MCP tool calls, map pictures included | 500 | 5,000 |
| `map_snapshot` pictures | 25 | 300 |

- **Why these numbers.** A heavy visit to the site makes a few hundred requests, and a question to
  the MCP server takes two to four tool calls. Each picture is a paid Mapbox request: 300 a day is
  about 9,300 a month, well inside Mapbox's free allowance for static images. The website has no
  shared cap, because one client could then take the map down for everyone, and its requests
  cost next to nothing.
- **Claude connectors share addresses.** Requests through a Claude connector come from Anthropic's
  servers, so for them a per-IP cap is per Claude server, not per person; the shared caps are what
  bound use. The per-IP caps still limit clients that connect directly.
- **What a client sees.** The website gets a 429 with the reason and `Retry-After`; an MCP tool call
  gets a tool error the assistant can read, such as *"Today's limit of 300 map pictures for
  everyone is reached. It resets at midnight Boston time, in 5 h 12 min. map_link and the other
  tools still work."* Only accepted requests are counted.
- **Where the counts live.** A DynamoDB table, `DailyCapsTable`, shared by every copy of the
  function. Each count is one item, deleted two days later by DynamoDB's TTL, and client IPs are
  stored hashed with the day. If the table can't be reached, the website and the free tools keep
  working and map pictures pause.
- **Changing a number.** Edit `DAILY_*` in `deploy/template.yaml` (0 means no cap) and run
  `sam build -t deploy/template.yaml && sam deploy`.

## Troubleshooting

- **Function URL answers 403 Forbidden**: the function's resource policy must allow public
  invocation (`lambda:InvokeFunctionUrl` and `lambda:InvokeFunction` for Function URL calls).
  In the Lambda console, open Configuration → Function URL, edit it, and save with auth type NONE
  to have AWS add the permissions.
- **Browser shows a CORS error**: `ALLOWED_ORIGINS` must match the site's origin exactly
  (`https://…vercel.app`, no trailing slash). Preview deployments have other URLs; add them comma-separated if needed.
- **`/api/health` answers Internal Server Error**: the function failed at start-up. Read the reason with
  `aws logs tail /aws/lambda/boston-site-gis-api --region us-east-2 --since 10m`. `DATABASE_URL is malformed: …`
  or `password authentication failed` means the connection string is wrong: fix it with `deploy/set-database-url.sh`.
- **`map_snapshot` says it isn't set up**: `MAPBOX_STATIC_TOKEN` is empty; run `deploy/set-mapbox-token.sh`.
  **Mapbox refused the map image request (HTTP 401 or 403)**: the token is wrong, revoked or restricted
  to certain URLs; run the script again with a token without URL restrictions.
- **`prepared statement … does not exist`**: keep `DB_PREPARE=false` with Neon's pooled endpoint.
- **Slow first request**: Neon and Lambda were both idle; open the app once before a demo.
