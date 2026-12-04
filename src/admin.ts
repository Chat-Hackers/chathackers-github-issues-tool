import crypto from "crypto";
import express, { NextFunction, Request, Response } from "express";
import { parseRepo } from "./github";
import { sendToGroup } from "./hub";
import { Store } from "./store";
import { Config } from "./types";

function sameSecret(a: string, b: string) {
    const ha = crypto.createHash("sha256").update(a).digest();
    const hb = crypto.createHash("sha256").update(b).digest();
    return crypto.timingSafeEqual(ha, hb);
}

// Dashboard controls. Everything here needs DASHBOARD_PASSWORD as a bearer token,
// because the tool's URL is public (ngrok) and these change where posts go.
export function adminRoutes(config: Config, store: Store, log: (msg: string, extra?: object) => void) {
    const router = express.Router();

    // slow down password guessing: after 10 wrong tries, wait a minute
    let failures = 0, lockedUntil = 0;

    router.use((req: Request, res: Response, next: NextFunction) => {
        if (!config.dashboardPassword)
            return res.status(503).send({ success: false, message: "DASHBOARD_PASSWORD isn't set, so the controls are off" });
        if (Date.now() < lockedUntil)
            return res.status(429).send({ success: false, message: "Too many wrong passwords, try again in a minute" });

        const given = (req.header("authorization") ?? "").replace(/^Bearer\s+/i, "");
        if (!given || !sameSecret(given, config.dashboardPassword)) {
            if (++failures >= 10) { lockedUntil = Date.now() + 60_000; failures = 0; }
            return res.status(401).send({ success: false, message: "Wrong password" });
        }
        failures = 0;
        next();
    });

    const groupOr404 = async (req: Request, res: Response) => {
        const roomId = String(req.body?.roomId ?? "");
        if (await store.hasGroup(roomId)) return roomId;
        res.status(404).send({ success: false, message: "Unknown group" });
    };

    // Tell the group, so its members know what changed. Best effort: the link
    // still counts if the hub can't deliver (e.g. tool switched off there).
    const announce = (roomId: string, message: string) =>
        sendToGroup(config, roomId, message).then(r => {
            if (!r.success) log("  announcement FAILED", { room: roomId, error: r.message });
            return r.success;
        });

    router.get("/groups", async (_req, res) => {
        res.send({ success: true, groups: await store.listGroups() });
    });

    router.post("/link", async (req, res) => {
        const roomId = await groupOr404(req, res); if (!roomId) return;
        const repo = parseRepo(String(req.body?.repo ?? ""));
        if (!repo) return res.status(400).send({ success: false, message: "Use owner/repo or a github.com link" });

        const isNew = await store.link(repo, roomId);
        log("dashboard: linked", { repo, room: roomId });
        const announced = isNew && await announce(roomId, `🐙 New issues from ${repo} will now be posted in this group.`);
        res.send({ success: true, repo: repo.toLowerCase(), isNew, announced, groups: await store.listGroups() });
    });

    router.post("/unlink", async (req, res) => {
        const roomId = await groupOr404(req, res); if (!roomId) return;
        const repo = parseRepo(String(req.body?.repo ?? ""));
        if (!repo) return res.status(400).send({ success: false, message: "Use owner/repo" });

        const removed = await store.unlink(repo, roomId);
        log("dashboard: unlinked", { repo, room: roomId });
        const announced = removed && await announce(roomId, `👋 Issues from ${repo} will no longer be posted here.`);
        res.send({ success: true, removed, announced, groups: await store.listGroups() });
    });

    router.post("/rename", async (req, res) => {
        const roomId = await groupOr404(req, res); if (!roomId) return;
        await store.rename(roomId, String(req.body?.name ?? ""));
        res.send({ success: true, groups: await store.listGroups() });
    });

    router.post("/forget", async (req, res) => {
        const roomId = await groupOr404(req, res); if (!roomId) return;
        await store.forget(roomId);
        log("dashboard: forgot group", { room: roomId });
        res.send({ success: true, groups: await store.listGroups() });
    });

    // Secrets are only ever shown here, never posted in a group.
    router.post("/secret", async (req, res) => {
        const repo = parseRepo(String(req.body?.repo ?? ""));
        const secret = repo && await store.secretFor(repo);
        if (!secret) return res.status(404).send({ success: false, message: "That repo has no secret yet. Link it to a group first." });
        res.send({ success: true, repo: repo!.toLowerCase(), secret });
    });

    router.post("/rotate-secret", async (req, res) => {
        const repo = parseRepo(String(req.body?.repo ?? ""));
        if (!repo || !await store.secretFor(repo)) return res.status(404).send({ success: false, message: "That repo has no secret yet. Link it to a group first." });
        const secret = await store.rotateSecret(repo);
        log("dashboard: replaced webhook secret", { repo });
        res.send({ success: true, repo: repo.toLowerCase(), secret });
    });

    router.post("/test", async (req, res) => {
        const roomId = await groupOr404(req, res); if (!roomId) return;
        const result = await sendToGroup(config, roomId, "👋 Test message from the GitHub Issues dashboard.");
        res.status(result.success ? 200 : 502).send(result);
    });

    return router;
}
