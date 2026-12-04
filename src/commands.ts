import { parseRepo } from "./github";
import { LinkStore } from "./store";
import { Config, MatrixEvent } from "./types";

export const PREFIX = "!github";

export function isCommand(event: MatrixEvent) {
    const body = event.content?.body;
    return typeof body === "string" && body.trim().toLowerCase().startsWith(PREFIX);
}

function help(config: Config) {
    return [
        "🐙 GitHub Issues",
        "I post here when a linked GitHub repo gets a new issue.",
        "",
        "!github link owner/repo  – post this repo's issues here",
        "!github unlink owner/repo  – stop",
        "!github list  – repos linked to this group",
        "",
        "The repo also needs a webhook (Settings → Webhooks → Add webhook):",
        `Payload URL: ${config.toolUrl}/github`,
        "Content type: application/json",
        "Secret: ask whoever runs this tool",
        "Events: Issues only",
    ].join("\n");
}

export function handleCommand(event: MatrixEvent, store: LinkStore, config: Config): string {
    const [, sub = "help", arg = ""] = event.content.body.trim().split(/\s+/);
    const room = event.room_id;

    switch (sub.toLowerCase()) {
        case "link":
        case "add": {
            const repo = parseRepo(arg);
            if (!repo) return "Which repo? Send e.g. !github link CampaignLab/my-repo";
            const isNew = store.link(repo, room);
            return isNew
                ? `👍 Linked ${repo}. New issues will be posted here once the repo's webhook points to ${config.toolUrl}/github (send !github help for the steps).`
                : `${repo} is already linked to this group.`;
        }
        case "unlink":
        case "remove": {
            const repo = parseRepo(arg);
            if (!repo) return "Which repo? Send e.g. !github unlink CampaignLab/my-repo";
            return store.unlink(repo, room) ? `👋 Unlinked ${repo}.` : `${repo} wasn't linked to this group.`;
        }
        case "list": {
            const repos = store.reposFor(room);
            return repos.length ? `Linked repos:\n${repos.map(r => `• ${r}`).join("\n")}` : "No repos linked yet. Send !github link owner/repo";
        }
        default:
            return help(config);
    }
}
