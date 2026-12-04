import "dotenv/config";
import crypto from "crypto";
import express from "express";
import * as fs from "fs";
import { createApp } from "./routes";
import { createStore } from "./store";
import { Config } from "./types";

const env = process.env;
const port = Number(env.PORT || 5077);
const onVercel = Boolean(env.VERCEL);

// On Vercel the production address is known, so tool_url can be left unset there.
const defaultUrl = env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : `http://localhost:${port}`;

const config: Config = {
    toolId: "github-issues",
    toolUrl: (env.tool_url || defaultUrl).replace(/\/+$/, ""),
    hubUrl: env.hub_url?.replace(/\/+$/, "") || undefined,
    toolSecret: env.github_tool_secret || undefined,
    dashboardPassword: env.DASHBOARD_PASSWORD || undefined,
    issueActions: (env.GITHUB_ISSUE_ACTIONS || "opened").split(",").map(s => s.trim()).filter(Boolean),
    bodyPreview: Number(env.GITHUB_BODY_PREVIEW ?? 200),
    commentPrefix: (env.GITHUB_COMMENT_PREFIX || "").trim(),
    commentPreview: Number(env.GITHUB_COMMENT_PREVIEW ?? 500),
    showDetails: env.GITHUB_SHOW_DETAILS !== "false",
    dataFile: env.DATA_FILE || "./data/links.json",
};

function log(msg: string, extra?: object) {
    console.log(`[${new Date().toISOString()}] ${msg}`, extra ? JSON.stringify(extra) : "");
}

const store = createStore({ databaseUrl: env.DATABASE_URL, dataFile: config.dataFile });
// Vercel runs the default export (and wants the entry file to use express
// directly); locally we listen on a port.
const app = express();
app.use(createApp(config, store, log));
export default app;

if (!onVercel) {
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
    fs.writeFileSync(`./${toolRegistration.id}.json`, JSON.stringify(toolRegistration, null, 2));

    app.listen(port, () => {
        log(`listening on port ${port}`);
        log("settings", {
            tool_url: env.tool_url || "NOT SET (hub and GitHub can't reach you)",
            webhook_url: `${config.toolUrl}/github`,
            storage: env.DATABASE_URL ? "Postgres (DATABASE_URL)" : config.dataFile,
            hub_url: config.hubUrl || "NOT SET",
            github_tool_secret: config.toolSecret ? "set" : "NOT SET (can't post to groups)",
            DASHBOARD_PASSWORD: config.dashboardPassword ? "set" : "NOT SET (dashboard controls off)",
            issue_actions: config.issueActions,
        });
        log(`registration written to ./${toolRegistration.id}.json (paste it into the Registration JSONs tab)`);
    });
}
