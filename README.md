# 🐙 GitHub Issues: a Chat Hackers tool

Posts a message in a WhatsApp or Signal group whenever a linked GitHub repo gets a new issue.

```
🐙 New issue in CampaignLab/Chat-Tool
#42 Bot double-posts
by octocat
Labels: bug

When two people react at once the bot po…

https://github.com/CampaignLab/Chat-Tool/issues/42
```

## How it works

```
GitHub repo ──webhook──▶ this tool (/github) ──/api/send──▶ Tool Hub ──▶ Matrix ──▶ WhatsApp/Signal group
group chat ──"!github link owner/repo"──▶ Tool Hub ──▶ this tool (POST /)
```

- **GitHub → tool:** the repo has a webhook pointing at `<tool_url>/github`. The tool checks
  GitHub's signature (`X-Hub-Signature-256`) against **that repo's own secret**, so nobody else can
  make it post, and a secret given to one repo's owner can't be used to post as another repo.
- **Tool → group:** it posts through the Tool Hub's `/api/send` with the tool's `secret`, the same
  way the Catch-Up Summariser does. The hub only delivers while the tool is switched on in that group.
- **Which group?** A group links a repo by sending `!github link owner/repo`. Links are kept in
  `data/links.json`. One repo can post to several groups, and one group can follow several repos.

## Dashboard

Open the tool's URL in a browser and sign in with `DASHBOARD_PASSWORD`. For every group the tool
is switched on in, you can:

- **link and unlink repos** (the group gets a short message saying what changed),
- **see, copy or replace each repo's webhook secret** (🔑). Each repo gets its own secret the first
  time it's linked. Secrets are only shown here, never in a group. Replacing one stops the old one at
  once, so the repo's GitHub webhook must then be updated,
- **name the group**, since Matrix only gives the tool an id like `!abc:matrix.campaignlab.uk`,
- **send a test message**, handy for working out which group is which.

A group shows up once the tool is on there and someone has sent a message. If `DASHBOARD_PASSWORD`
is empty the controls are off and the page only shows status. After 10 wrong passwords it locks for a minute.

## In the group

You can also do the linking from the chat:

| Command | |
|---|---|
| `!github link owner/repo` | post this repo's new issues here (a github.com URL works too) |
| `!github unlink owner/repo` | stop |
| `!github list` | repos linked to this group |
| `!github help` | setup steps, including the webhook URL |

## Hosting

It runs on **Vercel** (project `chathackers-github-issues-tool` in the Campaign Lab team) at
https://chathackers-github-issues-tool.vercel.app, with its data in a **Neon** Postgres database.
Settings live in the Vercel project's environment variables (the same names as `.env`, plus
`DATABASE_URL`). `tool_url` isn't needed there because Vercel supplies the address.

Deploy from a checkout with `vercel deploy --prod --scope campaign-lab`. To make every push to
`main` deploy by itself, give Vercel's GitHub app access to the Chat-Hackers org and connect the repo
in the project's Git settings.

## Running it locally

```bash
npm install
cp .env.example .env    # fill in the four values at the top
npm run dev             # builds, starts on port 5077, writes github-issues.json
```

1. **Expose it**: `ngrok http 5077`, and put the https URL in `.env` as `tool_url`. Restart.
2. **Register it**: paste `github-issues.json` into the *Registration JSONs* tab of the hack sheet
   and ask John to add it to the Tool Hub. It includes `secret`, which is what lets the tool post
   by itself.
3. **Switch it on** in your group (⚙️, then react to GitHub Issues), send any message, then link a
   repo from the dashboard (or send `!github link owner/repo`).
4. **Add the webhook on GitHub**: repo **Settings → Webhooks → Add webhook**
   - Payload URL: `<tool_url>/github`
   - Content type: `application/json`
   - Secret: the repo's own secret. Press 🔑 next to the repo in the dashboard to see or copy it.
   - Events: *Let me select individual events* → **Issues** only (add **Issue comments** too if the
     tool has `GITHUB_COMMENT_PREFIX` set and you want those comments posted; see below)

   GitHub sends a ping straight away; a green tick in *Recent Deliveries* means it reached the tool.
5. Open an issue. It should appear in the group within a few seconds.

If ngrok restarts and the URL changes, update `tool_url`, the registration JSON, **and** the GitHub
webhook's Payload URL.

### Settings (`.env`)

| | |
|---|---|
| `tool_url` | public URL of this tool (ngrok / cloudflare) |
| `hub_url` | base URL of the Tool Hub |
| `github_tool_secret` | the `secret` in the registration JSON |
| `DASHBOARD_PASSWORD` | password for the dashboard controls; empty turns them off |
| `GITHUB_ISSUE_ACTIONS` | which actions to post, default `opened` (e.g. `opened,reopened,closed`) |
| `GITHUB_BODY_PREVIEW` | characters of the issue text to include, default `200`, `0` for none. The text keeps its paragraphs; GitHub's backslash escapes are dropped and `**bold**` becomes chat `*bold*` |
| `GITHUB_COMMENT_PREFIX` | also post **new comments that start with this** (e.g. `📣`), default empty: comments are never posted |
| `GITHUB_SHOW_DETAILS` | `false` hides the second line of each message (what happened, repo, author, labels), leaving the bold title, the text and the link; default shown |
| `GITHUB_COMMENT_PREVIEW` | characters of such a comment to include, default `500` |
| `PORT` | default `5077` |

## Posting comments too

Set `GITHUB_COMMENT_PREFIX` (for example `📣`) and tick **Issue comments** on a repo's webhook. The tool then
also posts any **new** comment on an issue that **starts with the prefix**, so a repo can send the group a
message on an existing issue, for example a scheduled reminder. Everything else is left out: ordinary
replies, edits, deletions and comments on pull requests.

```
📣 *#12 Application: Jane Doe*
Comment in owner/repo · by github-actions[bot]

Reminder: it's been a week. Has the onboarding call happened?

https://github.com/owner/repo/issues/12#issuecomment-123
```

## Notes

- The registration uses `event_types: { active: [...], passive: [...] }`, which is what the current
  Tool Hub reads (`src/index.ts`, `handleToolEvent`). A flat list means the hub forwards nothing.
  Commands are *active*, so in a group set to admin-only only admins can link repos from the chat.
- Pull requests aren't posted (GitHub sometimes sends them as issue events).
- GitHub retries deliveries; the same delivery is never posted twice.
- The dashboard at `GET /` shows whether the hub and webhook secrets are set and which repos are linked.
- Anyone in a group where the tool is on can link a repo there. That only controls *where* posts go;
  a repo still needs its admin to add the webhook before anything is posted.

## Tests

`npm test` runs the tool against a fake Tool Hub and sends it signed GitHub webhooks.
