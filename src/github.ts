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

const ACTION_TEXT: Record<string, string> = {
    opened: "🐙 New issue",
    reopened: "🔁 Issue reopened",
    closed: "✅ Issue closed",
    edited: "✏️ Issue edited",
    assigned: "👤 Issue assigned",
    labeled: "🏷️ Issue labelled",
};

export function formatIssueMessage(payload: any, bodyPreview: number) {
    const { action, issue, repository, sender } = payload;
    const lines = [
        `${ACTION_TEXT[action] ?? `Issue ${action}`} in ${repository.full_name}`,
        `#${issue.number} ${issue.title}`,
    ];

    const who = action === "opened" ? issue.user?.login : sender?.login;
    if (who) lines.push(`by ${who}`);

    const labels = (issue.labels ?? []).map((l: any) => l.name).filter(Boolean);
    if (labels.length) lines.push(`Labels: ${labels.join(", ")}`);

    if (action === "opened" && bodyPreview > 0 && issue.body?.trim()) {
        const body = issue.body.replace(/\s+/g, " ").trim();
        lines.push("", body.length > bodyPreview ? body.slice(0, bodyPreview).trimEnd() + "…" : body);
    }

    lines.push("", issue.html_url);
    return lines.join("\n");
}

// A new comment that starts with the configured prefix (see GITHUB_COMMENT_PREFIX).
export function formatCommentMessage(payload: any, prefix: string, preview: number) {
    const { issue, comment, repository } = payload;
    const lines = [`${prefix} Comment on #${issue.number} ${issue.title} in ${repository.full_name}`];
    if (comment.user?.login) lines.push(`by ${comment.user.login}`);
    const body = String(comment.body ?? "").trim().slice(prefix.length).replace(/\s+/g, " ").trim();
    if (preview > 0 && body) lines.push("", body.length > preview ? body.slice(0, preview).trimEnd() + "…" : body);
    lines.push("", comment.html_url);
    return lines.join("\n");
}
