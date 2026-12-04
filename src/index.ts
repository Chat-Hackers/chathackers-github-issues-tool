import "dotenv/config";
import crypto from "crypto";
import * as fs from "fs";
import { createApp } from "./app";
import { Config } from "./types";

const env = process.env;
const port = Number(env.PORT || 5077);

const config: Config = {
    toolId: "github-issues",
    toolUrl: (env.tool_url || `http://localhost:${port}`).replace(/\/+$/, ""),
    hubUrl: env.hub_url?.replace(/\/+$/, ""),
    toolSecret: env.github_tool_secret,
    webhookSecret: env.GITHUB_WEBHOOK_SECRET,
    dashboardPassword: env.DASHBOARD_PASSWORD || undefined,
    issueActions: (env.GITHUB_ISSUE_ACTIONS || "opened").split(",").map(s => s.trim()).filter(Boolean),
    bodyPreview: Number(env.GITHUB_BODY_PREVIEW ?? 200),
    dataFile: env.DATA_FILE || "./data/links.json",
};

const toolRegistration = {
    id: config.toolId,
    uuid: crypto.randomUUID(),
    url: config.toolUrl,
    emoji: "🐙",
    introduction: "I post here whenever a linked GitHub repo gets a new issue. Send !github link owner/repo to start, or !github help for setup steps.",
    title: "GitHub Issues",
    description: "Posts a message in the group when a GitHub repo gets a new issue",
    secret: config.toolSecret,
    // The hub forwards only what's listed here. "active" respects a group's
    // admin-only mode, so there only admins can link and unlink repos.
    event_types: { active: ["m.room.message"], passive: [] as string[] },
};

function log(msg: string, extra?: object) {
    console.log(`[${new Date().toISOString()}] ${msg}`, extra ? JSON.stringify(extra) : "");
}

fs.writeFileSync(`./${toolRegistration.id}.json`, JSON.stringify(toolRegistration, null, 2));

createApp(config, log).listen(port, () => {
    log(`listening on port ${port}`);
    log("settings", {
        tool_url: env.tool_url || "NOT SET (hub and GitHub can't reach you)",
        webhook_url: `${config.toolUrl}/github`,
        hub_url: config.hubUrl || "NOT SET",
        github_tool_secret: config.toolSecret ? "set" : "NOT SET (can't post to groups)",
        GITHUB_WEBHOOK_SECRET: config.webhookSecret ? "set" : "NOT SET (webhooks refused)",
        DASHBOARD_PASSWORD: config.dashboardPassword ? "set" : "NOT SET (dashboard controls off)",
        issue_actions: config.issueActions,
    });
    log(`registration written to ./${toolRegistration.id}.json (paste it into the Registration JSONs tab)`);
});
