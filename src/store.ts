import * as fs from "fs";
import path from "path";

export type Group = { roomId: string; name?: string; lastSeen: number };

type Saved = { links: Record<string, string[]>; groups: Record<string, Omit<Group, "roomId">> };

// links: repo ("owner/name", lower case) -> group room ids that want its issues.
// groups: every group the tool has heard from, so the dashboard can list them.
// Small enough to keep in memory and write to one JSON file on every change.
export class LinkStore {
    private links = new Map<string, Set<string>>();
    private groups = new Map<string, Group>();

    constructor(private file: string) {
        if (!fs.existsSync(file)) return;
        const saved = JSON.parse(fs.readFileSync(file, "utf8"));
        // first version saved only the links, as a flat object
        const data: Saved = saved.links ? saved : { links: saved, groups: {} };
        for (const [repo, rooms] of Object.entries(data.links)) this.links.set(repo, new Set(rooms));
        for (const [roomId, g] of Object.entries(data.groups)) this.groups.set(roomId, { roomId, ...g });
        for (const rooms of this.links.values())
            for (const roomId of rooms) if (!this.groups.has(roomId)) this.groups.set(roomId, { roomId, lastSeen: 0 });
    }

    // Called for every chat event; only writes to disk for a new group or once an hour.
    seen(roomId: string) {
        const g = this.groups.get(roomId);
        const now = Date.now();
        if (g && now - g.lastSeen < 60 * 60 * 1000) return;
        this.groups.set(roomId, { ...g, roomId, lastSeen: now });
        this.save();
    }

    hasGroup(roomId: string) {
        return this.groups.has(roomId);
    }

    rename(roomId: string, name: string) {
        const g = this.groups.get(roomId);
        if (!g) return false;
        g.name = name.trim().slice(0, 80) || undefined;
        this.save();
        return true;
    }

    forget(roomId: string) {
        for (const repo of this.reposFor(roomId)) this.unlink(repo, roomId);
        const removed = this.groups.delete(roomId);
        this.save();
        return removed;
    }

    link(repo: string, roomId: string) {
        const key = repo.toLowerCase();
        const rooms = this.links.get(key) ?? new Set<string>();
        const isNew = !rooms.has(roomId);
        rooms.add(roomId);
        this.links.set(key, rooms);
        if (!this.groups.has(roomId)) this.groups.set(roomId, { roomId, lastSeen: Date.now() });
        this.save();
        return isNew;
    }

    unlink(repo: string, roomId: string) {
        const key = repo.toLowerCase();
        const removed = this.links.get(key)?.delete(roomId) ?? false;
        if (this.links.get(key)?.size === 0) this.links.delete(key);
        if (removed) this.save();
        return removed;
    }

    roomsFor(repo: string) {
        return [...(this.links.get(repo.toLowerCase()) ?? [])];
    }

    reposFor(roomId: string) {
        return [...this.links].filter(([, rooms]) => rooms.has(roomId)).map(([repo]) => repo).sort();
    }

    summary() {
        return [...this.links].map(([repo, rooms]) => ({ repo, groups: rooms.size }));
    }

    listGroups() {
        return [...this.groups.values()]
            .map(g => ({ ...g, repos: this.reposFor(g.roomId) }))
            .sort((a, b) => b.lastSeen - a.lastSeen);
    }

    private save() {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        const out: Saved = {
            links: Object.fromEntries([...this.links].map(([repo, rooms]) => [repo, [...rooms]])),
            groups: Object.fromEntries([...this.groups].map(([roomId, { name, lastSeen }]) => [roomId, { name, lastSeen }])),
        };
        fs.writeFileSync(this.file, JSON.stringify(out, null, 2));
    }
}
