# AGENTS.md

## What this is

A **Chat Hackers tool** (the hub calls tools "modules"). When a GitHub repo gets a new issue, it posts
a short message into the WhatsApp or Signal groups that have linked that repo.

Chat Hackers setup: WhatsApp/Signal ⇄ mautrix bridges ⇄ Matrix ⇄ **Tool Hub** ⇄ tools. A tool is
just an HTTP server. The hub forwards chat events to tools that are switched on in a group, and tools
reply or post back through the hub. Hub source: https://github.com/Chat-Hackers/tool-hub

## How it works

```
GitHub webhook ──POST /github──▶ tool ──POST {hub_url}/api/send──▶ Tool Hub ──▶ group
Tool Hub ──POST / (chat event)──▶ tool ──{ response: [{ message }] }──▶ group
browser ──GET / + /api/admin/*──▶ tool  (dashboard)
```

| Endpoint | Purpose |
|---|---|
| `POST /github` | GitHub `issues` webhook (and `issue_comment`: only new comments on issues that start with `GITHUB_COMMENT_PREFIX`, when it is set). Reads `repository.full_name`, checks the HMAC (`X-Hub-Signature-256`) against **that repo's own secret** (404 if it has none), filters by `GITHUB_ISSUE_ACTIONS`, skips PRs and repeat deliveries, then posts to every linked group. |
| `POST /` | Chat events from the hub (`{ event, botUserId }`). Records the group as seen and handles `!github link/unlink/list/help`. |
| `GET /` | Dashboard ([web/index.html](web/index.html), built into `src/dashboard.generated.ts` by `scripts/embed-dashboard.mjs`). |
| `GET /api/status` | Public status: which settings are present, never their values. |
| `/api/admin/*` | Dashboard controls: `groups`, `link`, `unlink`, `rename`, `forget`, `test`, `secret`, `rotate-secret`. Need `Authorization: Bearer $DASHBOARD_PASSWORD`. |

## Files

- [src/index.ts](src/index.ts): the entry point (Vercel runs its default export). Reads `.env`, writes `github-issues.json` (the hub registration) and starts the server
- [src/routes.ts](src/routes.ts): Express routes for the webhook and hub events
- [src/admin.ts](src/admin.ts): password-protected dashboard API
- [src/store.ts](src/store.ts): links, known groups, per-repo webhook secrets and handled deliveries: Postgres when `DATABASE_URL` is set, otherwise `data/links.json`
- [src/github.ts](src/github.ts): repo parsing, signature check, message format
- [src/hub.ts](src/hub.ts): `sendToGroup` via the hub's `/api/send?roomId&toolId&secret`
- [src/commands.ts](src/commands.ts): the `!github` chat commands
- [test/tool.test.ts](test/tool.test.ts): end-to-end tests against a fake hub

## Running and testing

```bash
npm install
cp .env.example .env   # tool_url, hub_url, github_tool_secret, DASHBOARD_PASSWORD (+ DATABASE_URL for Postgres)
npm run dev            # build + start on PORT (5077)
npm test               # build + node --test
```

Expose the tool with `ngrok http 5077`, set `tool_url` and restart. Then send the generated
`github-issues.json` to whoever runs the hub. Setup steps for users are in [README.md](README.md).

## Hosting

Vercel project `chathackers-github-issues-tool` (Campaign Lab team, region lhr1) at
https://chathackers-github-issues-tool.vercel.app, Postgres on Neon (project
`chathackers-github-issues-tool`, London). Vercel runs the default export of `src/index.ts`: keep
it the only `app`/`index`/`server` file in `src/`, and keep it importing `express` itself, or
Vercel picks the wrong entry or refuses to build. Deploy with `vercel deploy --prod --scope campaign-lab`.

## Things to keep in mind

- **Registration format:** the hub reads `event_types` as `{ active: [...], passive: [...] }`. A flat
  array means the hub forwards nothing. Listing a type in both makes the hub forward each event twice.
  `m.room.message` is **active**, so in admin-only groups only admins can run commands.
- **`id` is `github-issues`** and is the hub's routing key. Change it if you fork this.
- The hub only accepts `/api/send` while the tool is switched on in that room.
- **Never commit** `.env`, `github-issues.json` (it holds the hub secret) or `data/`. All three are in `.gitignore`.
- **Webhook secrets are per repo.** One is made when a repo is first linked (`store.link`) and kept
  after unlinking, so relinking doesn't break an existing webhook. Never post a secret in a group;
  the only way to read one is the password-protected dashboard API.
- Matrix events don't carry the group name, so the dashboard lets you name groups.
- No message text is stored. Only room ids, the time each group was last seen, and links.
- Keep it dependency-light (express and dotenv only). If you change behaviour, add a test in
  `test/tool.test.ts` and run `npm test`.
