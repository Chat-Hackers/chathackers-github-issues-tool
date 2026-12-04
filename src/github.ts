import crypto from "crypto";

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// Accepts "owner/repo" or a github.com URL, returns "owner/repo" or undefined.
export function parseRepo(input: string) {
    const cleaned = input.trim()
        .replace(/^<|>$/g, "")
        .replace(/^https?:\/\/(www\.)?github\.com\//i, "")
        .replace(/\.git$/i, "")
        .replace(/\/+$/, "")
        .split("/").slice(0, 2).join("/");
    return REPO.test(cleaned) ? cleaned : undefined;
}

// GitHub signs the raw body with the webhook secret (X-Hub-Signature-256).
export function verifySignature(secret: string, rawBody: Buffer, header: string | undefined) {
    if (!header?.startsWith("sha256=")) return false;
    const expected = Buffer.from("sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex"));
    const given = Buffer.from(header);
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// GitHub markdown reads badly in WhatsApp/Signal: drop backslash escapes (\. \* …),
// turn **bold** into chat *bold*, unwrap <links>, drop --- rules, turn list dashes into •,
// and keep paragraphs but squeeze runs of blank lines.
export function chatText(md: string) {
    return md
        .replace(/\r\n?/g, "\n")
        .replace(/\\([\\`*_{}\[\]()#+\-.!|>~<])/g, "$1")
        .replace(/\*\*(.+?)\*\*/g, "*$1*")
        .replace(/<(https?:\/\/[^>\s]+)>/g, "$1")
        .replace(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm, "")
        .replace(/^([ \t]*)[-*+][ \t]+/gm, "$1• ")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

function preview(text: string, max: number) {
    return text.length > max ? text.slice(0, max).trimEnd() + "…" : text;
}

const ACTION_TEXT: Record<string, [string, string]> = {
    opened: ["🐙", "New issue"],
    reopened: ["🔁", "Issue reopened"],
    closed: ["✅", "Issue closed"],
    edited: ["✏️", "Issue edited"],
    assigned: ["👤", "Issue assigned"],
    labeled: ["🏷️", "Issue labelled"],
};

// First line: the issue itself, in bold. Second (unless GITHUB_SHOW_DETAILS=false): what happened, where, by whom, labels.
export function formatIssueMessage(payload: any, bodyPreview: number, details = true) {
    const { action, issue, repository, sender } = payload;
    const [emoji, verb] = ACTION_TEXT[action] ?? ["🐙", `Issue ${action}`];
    const meta = [`${verb} in ${repository.full_name}`];
    const who = action === "opened" ? issue.user?.login : sender?.login;
    if (who) meta.push(`by ${who}`);
    const labels = (issue.labels ?? []).map((l: any) => l.name).filter(Boolean);
    if (labels.length) meta.push(labels.join(", "));
    const lines = [`${emoji} *#${issue.number} ${issue.title}*`];
    if (details) lines.push(meta.join(" · "));

    if (action === "opened" && bodyPreview > 0 && issue.body?.trim()) {
        const body = chatText(issue.body);
        if (body) lines.push("", preview(body, bodyPreview));
    }

    lines.push("", issue.html_url);
    return lines.join("\n");
}

// A new comment that starts with the configured prefix (see GITHUB_COMMENT_PREFIX).
export function formatCommentMessage(payload: any, prefix: string, max: number, details = true) {
    const { issue, comment, repository } = payload;
    const meta = [`Comment in ${repository.full_name}`];
    if (comment.user?.login) meta.push(`by ${comment.user.login}`);
    const lines = [`${prefix} *#${issue.number} ${issue.title}*`];
    if (details) lines.push(meta.join(" · "));
    const body = chatText(String(comment.body ?? "").trim().slice(prefix.length));
    if (max > 0 && body) lines.push("", preview(body, max));
    lines.push("", comment.html_url);
    return lines.join("\n");
}
