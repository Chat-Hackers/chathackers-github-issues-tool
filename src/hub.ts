import { Config } from "./types";

// Posts into a group outside of a reply to a chat event. The hub only accepts
// it while the tool is switched on in that room.
export async function sendToGroup(config: Config, roomId: string, message: string) {
    if (!config.hubUrl || !config.toolSecret)
        return { success: false, message: "hub_url or github_tool_secret not set" };

    const params = new URLSearchParams({ roomId, toolId: config.toolId, secret: config.toolSecret });
    try {
        const response = await fetch(`${config.hubUrl}/api/send?${params}`, {
            method: "POST",
            body: JSON.stringify({ message }),
            headers: { "Content-type": "application/json" },
        });
        return await response.json().catch(() => ({ success: response.ok, message: `hub replied ${response.status}` })) as { success: boolean; message?: string };
    } catch (err) {
        return { success: false, message: `couldn't reach the hub: ${(err as Error).message}` };
    }
}
