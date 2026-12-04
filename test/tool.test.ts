import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { createApp } from "../src/routes";
import { DASHBOARD_HTML } from "../src/dashboard.generated";
import { formatCommentMessage, formatIssueMessage, parseRepo } from "../src/github";
import { FileStore, PostgresStore } from "../src/store";
import { Config } from "../src/types";

const ROOM = "!room:matrix.example";
const sentToHub: { query: URLSearchParams; body: any }[] = [];

let hub: http.Server, tool: http.Server, toolUrl = "";
let repoSecret = ""; // CampaignLab/Chat-Tool's own secret, read from the dashboard once linked

function listen(server: http.Server) {
    return new Promise<number>(resolve => server.listen(0, () => resolve((server.address() as any).port)));
}

before(async () => {
    hub = http.createServer((req, res) => {
        let data = "";
        req.on("data", c => data += c);
        req.on("end", () => {
            const url = new URL(req.url!, "http://x");
            sentToHub.push({ query: url.searchParams, body: JSON.parse(data) });
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ success: true }));
        });
    });
    const hubPort = await listen(hub);

    const config: Config = {
        toolId: "github-issues",
        toolUrl: "https://tool.example",
        hubUrl: `http://localhost:${hubPort}`,
        toolSecret: "tool-secret",
        dashboardPassword: "dash-pw",
        issueActions: ["opened"],
        bodyPreview: 40,
        commentPrefix: "📣",
        commentPreview: 60,
        dataFile: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gh-tool-")), "links.json"),
    };
    // TEST_DATABASE_URL runs the same tests against Postgres (needs an empty database)
    const store = process.env.TEST_DATABASE_URL ? new PostgresStore(process.env.TEST_DATABASE_URL) : new FileStore(config.dataFile);
    tool = http.createServer(createApp(config, store));
    toolUrl = `http://localhost:${await listen(tool)}`;
});

after(async () => {
    await admin("forget", { roomId: ROOM });
    tool.close(); hub.close();
});

function chat(body: string) {
    return fetch(toolUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event: { type: "m.room.message", room_id: ROOM, sender: "@noam:x", event_id: "$1", origin_server_ts: 0, content: { body, msgtype: "m.text" } } }),
    }).then(r => r.json() as any);
}

function webhook(payload: object, { event = "issues", secret = repoSecret, delivery = crypto.randomUUID() as string } = {}) {
    const body = JSON.stringify(payload);
    const sig = "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex");
    return fetch(`${toolUrl}/github`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-GitHub-Event": event, "X-GitHub-Delivery": delivery, "X-Hub-Signature-256": sig },
        body,
    });
}

const issuePayload = (action = "opened") => ({
    action,
    repository: { full_name: "CampaignLab/Chat-Tool" },
    sender: { login: "octocat" },
    issue: {
        number: 42, title: "Bot double-posts", html_url: "https://github.com/CampaignLab/Chat-Tool/issues/42",
        user: { login: "octocat" }, labels: [{ name: "bug" }],
        body: "When two people react at once the bot posts the same message twice in the group.",
    },
});

test("parseRepo accepts owner/repo and URLs", () => {
    assert.equal(parseRepo("CampaignLab/chat-tool"), "CampaignLab/chat-tool");
    assert.equal(parseRepo("https://github.com/CampaignLab/chat-tool.git"), "CampaignLab/chat-tool");
    assert.equal(parseRepo("https://github.com/CampaignLab/chat-tool/issues/3"), "CampaignLab/chat-tool");
    assert.equal(parseRepo("not a repo"), undefined);
});

test("ignores ordinary chat messages", async () => {
    const res = await chat("hello everyone");
    assert.equal(res.response, undefined);
});

test("webhook for a repo that was never linked is refused", async () => {
    const neverLinked = { ...issuePayload(), repository: { full_name: `nobody/never-linked-${crypto.randomUUID()}` } };
    const res = await webhook(neverLinked, { secret: "anything" });
    assert.equal(res.status, 404);
    assert.equal(sentToHub.length, 0);
});

test("!github link then list, and the repo gets its own secret", async () => {
    const linked = await chat("!github link https://github.com/campaignlab/chat-tool");
    assert.match(linked.response[0].message, /Linked campaignlab\/chat-tool/);
    assert.doesNotMatch(linked.response[0].message, /[0-9a-f]{40}/, "secret must never be posted in the group");
    const list = await chat("!github list");
    assert.match(list.response[0].message, /campaignlab\/chat-tool/);

    const res = await (await admin("secret", { repo: "CampaignLab/Chat-Tool" })).json() as any;
    assert.match(res.secret, /^[0-9a-f]{40}$/);
    repoSecret = res.secret;
});

test("rejects a webhook with a bad signature", async () => {
    const res = await webhook(issuePayload(), { secret: "wrong" });
    assert.equal(res.status, 401);
    assert.equal(sentToHub.length, 0);
});

test("new issue is posted to the linked group via the hub (case-insensitive repo)", async () => {
    const res = await webhook(issuePayload());
    assert.equal(res.status, 200);
    assert.equal((await res.json() as any).sent, 1);
    assert.equal(sentToHub.length, 1);
    const { query, body } = sentToHub[0];
    assert.equal(query.get("roomId"), ROOM);
    assert.equal(query.get("toolId"), "github-issues");
    assert.equal(query.get("secret"), "tool-secret");
    console.log("\n--- message posted to the group ---\n" + body.message + "\n---");
    assert.match(body.message, /^🐙 \*#42 Bot double-posts\*\nNew issue in CampaignLab\/Chat-Tool · by octocat · bug\n/);
    assert.match(body.message, /#42 Bot double-posts/);
    assert.doesNotMatch(body.message, /Labels:/);
    assert.match(body.message, /…/);
    assert.match(body.message, /issues\/42$/);
});

test("same delivery twice is posted once; other actions and events ignored", async () => {
    const before = sentToHub.length;
    const dup = `dup-${crypto.randomUUID()}`; // fresh each run: Postgres remembers deliveries for 7 days
    await webhook(issuePayload(), { delivery: dup });
    await webhook(issuePayload(), { delivery: dup });
    await webhook(issuePayload("closed"));
    await webhook({ zen: "hi", repository: { full_name: "CampaignLab/Chat-Tool" } }, { event: "ping" });
    assert.equal(sentToHub.length, before + 1);
});

const commentPayload = (body: string, { action = "created", pr = false } = {}) => ({
    action,
    repository: { full_name: "CampaignLab/Chat-Tool" },
    sender: { login: "reminder-bot" },
    issue: {
        number: 42, title: "Bot double-posts", html_url: "https://github.com/CampaignLab/Chat-Tool/issues/42",
        user: { login: "octocat" }, labels: [], ...(pr ? { pull_request: { url: "x" } } : {}),
    },
    comment: { body, user: { login: "reminder-bot" }, html_url: "https://github.com/CampaignLab/Chat-Tool/issues/42#issuecomment-7" },
});

test("a new comment starting with the prefix is posted; other comments are not", async () => {
    const before = sentToHub.length;
    const res = await webhook(commentPayload("📣 Reminder: it's been a week. Has the onboarding call happened yet? Label this call-done when it has."), { event: "issue_comment" });
    assert.equal(res.status, 200);
    assert.equal((await res.json() as any).sent, 1);
    assert.equal(sentToHub.length, before + 1);
    const message = sentToHub.at(-1)!.body.message;
    console.log("\n--- comment posted to the group ---\n" + message + "\n---");
    assert.match(message, /^📣 \*#42 Bot double-posts\*\nComment in CampaignLab\/Chat-Tool · by reminder-bot\n/);
    assert.match(message, /Reminder: it's been a week/);
    assert.doesNotMatch(message, /📣 📣|\n📣 Reminder/, "the prefix is not repeated in the body");
    assert.match(message, /…/, "long comments are cut to commentPreview");
    assert.match(message, /issuecomment-7$/);

    await webhook(commentPayload("Thanks, I'll call them tomorrow"), { event: "issue_comment" });
    await webhook(commentPayload("📣 edited"), { event: "issue_comment", });
    await webhook(commentPayload("📣 edited", { action: "edited" }), { event: "issue_comment" });
    await webhook(commentPayload("📣 on a pull request", { pr: true }), { event: "issue_comment" });
    assert.equal(sentToHub.length, before + 2, "only the two created, prefixed, non-PR comments are posted");
});

test("GitHub markdown escapes and bold are turned into chat-friendly text, keeping paragraphs", async () => {
    const before = sentToHub.length;
    const payload = issuePayload();
    payload.issue.body = "**Message**\n\nHi\\. See example\\.org\n\n\n\n---";
    const res = await webhook(payload);
    assert.equal(res.status, 200);
    const message = sentToHub.at(-1)!.body.message;
    assert.equal(sentToHub.length, before + 1);
    assert.match(message, /\*Message\*\n\nHi\. See example\.org/);
    assert.doesNotMatch(message, /\\|\*\*/, "no backslash escapes or double asterisks reach the chat");
    assert.doesNotMatch(message, /\n\n\n/, "runs of blank lines are squeezed to one");
});

test("rules, angle-bracket links and list dashes are tidied for chat", async () => {
    const payload = issuePayload();
    payload.issue.body = "- <https://a.io>\n- <https://b.io>\n\n---\nJo";
    await webhook(payload);
    const message = sentToHub.at(-1)!.body.message;
    assert.match(message, /\n• https:\/\/a\.io\n• https:\/\/b\.io\n\nJo\n/);
    assert.doesNotMatch(message, /<https|^---$|\n---\n/m);
});

test("GITHUB_SHOW_DETAILS=false drops the second line (what, where, who, labels)", () => {
    const issue = formatIssueMessage(issuePayload(), 40, false);
    assert.match(issue, /^🐙 \*#42 Bot double-posts\*\n\nWhen two/);
    assert.doesNotMatch(issue, /New issue in|by octocat/);
    const comment = formatCommentMessage(commentPayload("📣 Reminder"), "📣", 60, false);
    assert.match(comment, /^📣 \*#42 Bot double-posts\*\n\nReminder\n/);
    assert.doesNotMatch(comment, /Comment in/);
});

test("one repo's secret can't be used to post as another repo", async () => {
    await chat("!github link other-org/other-repo");
    const other = await (await admin("secret", { repo: "other-org/other-repo" })).json() as any;
    assert.notEqual(other.secret, repoSecret);
    const res = await webhook(issuePayload(), { secret: other.secret });
    assert.equal(res.status, 401);
    await chat("!github unlink other-org/other-repo");
});

test("a new secret stops the old one working", async () => {
    const rotated = await (await admin("rotate-secret", { repo: "campaignlab/chat-tool" })).json() as any;
    assert.notEqual(rotated.secret, repoSecret);
    assert.equal((await webhook(issuePayload(), { secret: repoSecret })).status, 401);
    repoSecret = rotated.secret;
    assert.equal((await webhook(issuePayload("closed"))).status, 200);
    assert.equal((await admin("secret", { repo: "never/linked" })).status, 404);
    assert.equal((await admin("secret", { repo: "campaignlab/chat-tool" }, "wrong")).status, 401);
});

test("!github unlink stops posts", async () => {
    const res = await chat("!github unlink campaignlab/chat-tool");
    assert.match(res.response[0].message, /Unlinked/);
    const before = sentToHub.length;
    const hook = await webhook(issuePayload());
    assert.equal((await hook.json() as any).sent, 0);
    assert.equal(sentToHub.length, before);
});

function admin(path: string, body?: object, password = "dash-pw") {
    return fetch(`${toolUrl}/api/admin/${path}`, {
        method: body ? "POST" : "GET",
        headers: { Authorization: `Bearer ${password}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
}

test("dashboard controls need the password", async () => {
    assert.equal((await admin("groups", undefined, "wrong")).status, 401);
    assert.equal((await fetch(`${toolUrl}/api/admin/groups`)).status, 401);
});

test("dashboard lists groups the tool has heard from", async () => {
    const data = await (await admin("groups")).json() as any;
    assert.equal(data.groups.length, 1);
    assert.equal(data.groups[0].roomId, ROOM);
    assert.deepEqual(data.groups[0].repos, []);
});

test("dashboard link posts issues there and tells the group; unlink stops it", async () => {
    let before = sentToHub.length;
    const linked = await (await admin("link", { roomId: ROOM, repo: "CampaignLab/Chat-Tool" })).json() as any;
    assert.equal(linked.isNew, true);
    assert.equal(linked.announced, true);
    assert.match(sentToHub.at(-1)!.body.message, /will now be posted in this group/);
    assert.deepEqual(linked.groups[0].repos, ["campaignlab/chat-tool"]);

    before = sentToHub.length;
    assert.equal((await (await webhook(issuePayload())).json() as any).sent, 1);
    assert.equal(sentToHub.length, before + 1);

    const unlinked = await (await admin("unlink", { roomId: ROOM, repo: "campaignlab/chat-tool" })).json() as any;
    assert.equal(unlinked.removed, true);
    assert.deepEqual(unlinked.groups[0].repos, []);
    assert.equal((await (await webhook(issuePayload())).json() as any).sent, 0);
});

test("dashboard rename, test message, bad input and unknown group", async () => {
    const renamed = await (await admin("rename", { roomId: ROOM, name: "Organisers" })).json() as any;
    assert.equal(renamed.groups[0].name, "Organisers");
    assert.equal((await admin("test", { roomId: ROOM })).status, 200);
    assert.match(sentToHub.at(-1)!.body.message, /Test message/);
    assert.equal((await admin("link", { roomId: ROOM, repo: "not a repo" })).status, 400);
    assert.equal((await admin("link", { roomId: "!nope:x", repo: "a/b" })).status, 404);
});

test("dashboard page is served", async () => {
    const html = await (await fetch(toolUrl)).text();
    assert.match(html, /Link repo/);
});

test("built-in dashboard matches web/index.html (run node scripts/embed-dashboard.mjs after editing it)", () => {
    const html = fs.readFileSync(path.join(__dirname, "../../web/index.html"), "utf8");
    assert.equal(DASHBOARD_HTML, html);
});
