import express, { NextFunction, Request, Response } from "express";
import { adminRoutes } from "./admin";
import { handleCommand, isCommand } from "./commands";
import { DASHBOARD_HTML } from "./dashboard.generated";
import { formatCommentMessage, formatIssueMessage, verifySignature } from "./github";
import { sendToGroup } from "./hub";
import { Store } from "./store";
import { Config, MatrixEvent } from "./types";

export type Log = (msg: string, extra?: object) => void;

export function createApp(config: Config, store: Store, log: Log = () => {}) {
    const app = express();

    // ---- GitHub webhook: needs the raw body to check the signature ----
    app.post("/github", express.raw({ type: "*/*", limit: "5mb" }), async (req, res) => {
        const raw: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
        const event = req.header("x-github-event");
        const delivery = req.header("x-github-delivery");

        // Read which repo it claims to be from, then check the signature with
        // that repo's own secret. Nothing is trusted until the signature passes.
        let payload: any;
        try { payload = JSON.parse(raw.toString("utf8")); }
        catch { return res.status(400).send({ success: false, message: "body is not JSON (set content type to application/json)" }); }

        const claimedRepo = String(payload?.repository?.full_name ?? "");
        const secret = claimedRepo && await store.secretFor(claimedRepo);
        if (!secret) {
            log("webhook refused: repo has no secret (not linked yet)", { repo: claimedRepo, event, delivery });
            return res.status(404).send({ success: false, message: `${claimedRepo || "this repo"} isn't linked to any group yet. Link it first, then use the webhook secret it was given.` });
        }
        if (!verifySignature(secret, raw, req.header("x-hub-signature-256"))) {
            log("webhook refused: bad signature", { repo: claimedRepo, event, delivery });
            return res.status(401).send({ success: false, message: "bad signature: check this repo's webhook secret" });
        }

        if (event === "ping") {
            log("GitHub ping", { repo: payload.repository?.full_name });
            return res.send({ success: true, message: "pong" });
        }
        let message: string;
        if (event === "issue_comment") {
            // Only new comments on issues that start with the prefix: a repo opts in by
            // writing them (e.g. a scheduled reminder), and ordinary discussion stays out of the group.
            const body = String(payload.comment?.body ?? "").trim();
            if (!config.commentPrefix || payload.action !== "created" || !body.startsWith(config.commentPrefix))
                return res.send({ success: true, message: "ignored comment" });
            if (payload.issue?.pull_request) return res.send({ success: true, message: "ignored pull request" });
            message = formatCommentMessage(payload, config.commentPrefix, config.commentPreview, config.showDetails !== false);
        } else if (event === "issues") {
            if (!config.issueActions.includes(payload.action))
                return res.send({ success: true, message: `ignored issue action ${payload.action}` });
            if (payload.issue?.pull_request) return res.send({ success: true, message: "ignored pull request" });
            message = formatIssueMessage(payload, config.bodyPreview, config.showDetails !== false);
        } else return res.send({ success: true, message: `ignored ${event} event` });

        // GitHub retries deliveries it thinks failed; don't post the same one twice.
        if (delivery && !await store.claimDelivery(delivery))
            return res.send({ success: true, message: "already delivered" });

        const repo = payload.repository?.full_name ?? "";
        const rooms = await store.roomsFor(repo);
        log(`${event} event`, { repo, action: payload.action, number: payload.issue?.number, groups: rooms.length });
        if (!rooms.length) return res.send({ success: true, message: `no groups linked to ${repo}`, sent: 0 });

        const results = await Promise.all(rooms.map(room => sendToGroup(config, room, message)));
        results.forEach((r, i) => { if (!r.success) log("  posting FAILED", { room: rooms[i], error: r.message }); });
        const sent = results.filter(r => r.success).length;
        res.send({ success: true, sent, failed: rooms.length - sent });
    });

    // ---- Tool hub: chat events in, replies out ----
    app.post("/", express.json(), async (req, res) => {
        const event: MatrixEvent | undefined = req.body?.event;
        const botUserId: string | undefined = req.body?.botUserId;
        if (!event?.room_id) return res.status(400).send({ success: false, message: "no event" });

        await store.seen(event.room_id);
        if (event.type !== "m.room.message" || event.sender === botUserId || !isCommand(event))
            return res.send({ success: true });

        log("command", { room: event.room_id, body: event.content.body });
        const message = await handleCommand(event, store, config);
        res.send({ success: true, response: [{ message }] });
    });

    // ---- Dashboard ----
    app.get("/api/status", (_req, res) => {
        res.send({
            webhookUrl: `${config.toolUrl}/github`,
            issueActions: config.issueActions,
            commentPrefix: config.commentPrefix || null,
            hubConfigured: Boolean(config.hubUrl && config.toolSecret),
            dashboardPasswordSet: Boolean(config.dashboardPassword),
        });
    });

    app.use("/api/admin", express.json(), adminRoutes(config, store, log));
    app.get("/", (_req, res) => res.type("html").send(DASHBOARD_HTML));

    app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
        log("FAILED handling request", { error: err.message });
        res.status(500).send({ success: false, message: "Something went wrong" });
    });

    return app;
}
