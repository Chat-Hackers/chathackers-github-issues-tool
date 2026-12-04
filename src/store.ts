import { neon } from "@neondatabase/serverless";
import crypto from "crypto";
import * as fs from "fs";
import path from "path";

export type Group = { roomId: string; name?: string; lastSeen: number };
export type GroupWithRepos = Group & { repos: string[] };

// links: repo ("owner/name", lower case) -> group room ids that want its issues.
// groups: every group the tool has heard from, so the dashboard can list them.
// secrets: each repo's own webhook secret, made when it's first linked, so a
//   secret given to one repo's owner can't be used to post as another repo.
// deliveries: GitHub delivery ids already handled, since GitHub retries.
export interface Store {
    seen(roomId: string): Promise<void>;
    hasGroup(roomId: string): Promise<boolean>;
    rename(roomId: string, name: string): Promise<void>;
    forget(roomId: string): Promise<void>;
    link(repo: string, roomId: string): Promise<boolean>;
    unlink(repo: string, roomId: string): Promise<boolean>;
    roomsFor(repo: string): Promise<string[]>;
    reposFor(roomId: string): Promise<string[]>;
    listGroups(): Promise<GroupWithRepos[]>;
    /** the repo's webhook secret, if it has one */
    secretFor(repo: string): Promise<string | undefined>;
    /** replace the repo's webhook secret (GitHub must then be given the new one) */
    rotateSecret(repo: string): Promise<string>;
    /** true the first time an id is seen, false for a repeat */
    claimDelivery(id: string): Promise<boolean>;
}

const HOUR = 60 * 60 * 1000;
const cleanName = (name: string) => name.trim().slice(0, 80) || undefined;
const newSecret = () => crypto.randomBytes(20).toString("hex");

export function createStore(options: { databaseUrl?: string; dataFile: string }): Store {
    return options.databaseUrl ? new PostgresStore(options.databaseUrl) : new FileStore(options.dataFile);
}

// ---------- Postgres (Neon), used when DATABASE_URL is set, e.g. on Vercel ----------

export class PostgresStore implements Store {
    private sql;
    private ready: Promise<unknown>;

    constructor(url: string) {
        this.sql = neon(url);
        this.ready = this.sql.transaction([
            this.sql`create table if not exists gh_groups (room_id text primary key, name text, last_seen bigint not null default 0)`,
            this.sql`create table if not exists gh_links (repo text not null, room_id text not null references gh_groups(room_id) on delete cascade, primary key (repo, room_id))`,
            this.sql`create table if not exists gh_deliveries (id text primary key, at timestamptz not null default now())`,
            this.sql`create table if not exists gh_repo_secrets (repo text primary key, secret text not null, created_at timestamptz not null default now())`,
        ]);
    }

    async seen(roomId: string) {
        await this.ready;
        const now = Date.now();
        await this.sql`insert into gh_groups (room_id, last_seen) values (${roomId}, ${now})
            on conflict (room_id) do update set last_seen = excluded.last_seen
            where gh_groups.last_seen < ${now - HOUR}`;
    }

    async hasGroup(roomId: string) {
        await this.ready;
        return (await this.sql`select 1 from gh_groups where room_id = ${roomId}`).length > 0;
    }

    async rename(roomId: string, name: string) {
        await this.ready;
        await this.sql`update gh_groups set name = ${cleanName(name) ?? null} where room_id = ${roomId}`;
    }

    async forget(roomId: string) {
        await this.ready;
        await this.sql`delete from gh_groups where room_id = ${roomId}`;
    }

    async link(repo: string, roomId: string) {
        await this.ready;
        const [, inserted] = await this.sql.transaction([
            this.sql`insert into gh_groups (room_id, last_seen) values (${roomId}, ${Date.now()}) on conflict do nothing`,
            this.sql`insert into gh_links (repo, room_id) values (${repo.toLowerCase()}, ${roomId}) on conflict do nothing returning repo`,
            this.sql`insert into gh_repo_secrets (repo, secret) values (${repo.toLowerCase()}, ${newSecret()}) on conflict do nothing`,
        ]);
        return inserted.length > 0;
    }

    async unlink(repo: string, roomId: string) {
        await this.ready;
        return (await this.sql`delete from gh_links where repo = ${repo.toLowerCase()} and room_id = ${roomId} returning repo`).length > 0;
    }

    async roomsFor(repo: string) {
        await this.ready;
        return (await this.sql`select room_id from gh_links where repo = ${repo.toLowerCase()}`).map(r => r.room_id as string);
    }

    async reposFor(roomId: string) {
        await this.ready;
        return (await this.sql`select repo from gh_links where room_id = ${roomId} order by repo`).map(r => r.repo as string);
    }

    async listGroups() {
        await this.ready;
        const rows = await this.sql`
            select g.room_id, g.name, g.last_seen,
                   coalesce(array_agg(l.repo order by l.repo) filter (where l.repo is not null), '{}') as repos
            from gh_groups g left join gh_links l on l.room_id = g.room_id
            group by g.room_id order by g.last_seen desc`;
        return rows.map(r => ({ roomId: r.room_id, name: r.name ?? undefined, lastSeen: Number(r.last_seen), repos: r.repos }));
    }

    async secretFor(repo: string) {
        await this.ready;
        const [row] = await this.sql`select secret from gh_repo_secrets where repo = ${repo.toLowerCase()}`;
        return row?.secret as string | undefined;
    }

    async rotateSecret(repo: string) {
        await this.ready;
        const secret = newSecret();
        await this.sql`insert into gh_repo_secrets (repo, secret) values (${repo.toLowerCase()}, ${secret})
            on conflict (repo) do update set secret = excluded.secret, created_at = now()`;
        return secret;
    }

    async claimDelivery(id: string) {
        await this.ready;
        const [inserted] = await this.sql.transaction([
            this.sql`insert into gh_deliveries (id) values (${id}) on conflict do nothing returning id`,
            this.sql`delete from gh_deliveries where at < now() - interval '7 days'`,
        ]);
        return inserted.length > 0;
    }
}

// ---------- JSON file, used locally and in tests ----------

type Saved = { links: Record<string, string[]>; groups: Record<string, Omit<Group, "roomId">>; secrets?: Record<string, string> };

export class FileStore implements Store {
    private links = new Map<string, Set<string>>();
    private groups = new Map<string, Group>();
    private deliveries = new Set<string>();
    private secrets = new Map<string, string>();

    constructor(private file: string) {
        if (!fs.existsSync(file)) return;
        const saved = JSON.parse(fs.readFileSync(file, "utf8"));
        // first version saved only the links, as a flat object
        const data: Saved = saved.links ? saved : { links: saved, groups: {} };
        for (const [repo, rooms] of Object.entries(data.links)) this.links.set(repo, new Set(rooms));
        for (const [roomId, g] of Object.entries(data.groups)) this.groups.set(roomId, { roomId, ...g });
        for (const [repo, secret] of Object.entries(data.secrets ?? {})) this.secrets.set(repo, secret);
        for (const rooms of this.links.values())
            for (const roomId of rooms) if (!this.groups.has(roomId)) this.groups.set(roomId, { roomId, lastSeen: 0 });
    }

    async seen(roomId: string) {
        const g = this.groups.get(roomId);
        const now = Date.now();
        if (g && now - g.lastSeen < HOUR) return;
        this.groups.set(roomId, { ...g, roomId, lastSeen: now });
        this.save();
    }

    async hasGroup(roomId: string) {
        return this.groups.has(roomId);
    }

    async rename(roomId: string, name: string) {
        const g = this.groups.get(roomId);
        if (!g) return;
        g.name = cleanName(name);
        this.save();
    }

    async forget(roomId: string) {
        for (const repo of await this.reposFor(roomId)) await this.unlink(repo, roomId);
        this.groups.delete(roomId);
        this.save();
    }

    async link(repo: string, roomId: string) {
        const key = repo.toLowerCase();
        const rooms = this.links.get(key) ?? new Set<string>();
        const isNew = !rooms.has(roomId);
        rooms.add(roomId);
        this.links.set(key, rooms);
        if (!this.groups.has(roomId)) this.groups.set(roomId, { roomId, lastSeen: Date.now() });
        if (!this.secrets.has(key)) this.secrets.set(key, newSecret());
        this.save();
        return isNew;
    }

    async unlink(repo: string, roomId: string) {
        const key = repo.toLowerCase();
        const removed = this.links.get(key)?.delete(roomId) ?? false;
        if (this.links.get(key)?.size === 0) this.links.delete(key);
        if (removed) this.save();
        return removed;
    }

    async roomsFor(repo: string) {
        return [...(this.links.get(repo.toLowerCase()) ?? [])];
    }

    async reposFor(roomId: string) {
        return [...this.links].filter(([, rooms]) => rooms.has(roomId)).map(([repo]) => repo).sort();
    }

    async listGroups() {
        return Promise.all([...this.groups.values()].map(async g => ({ ...g, repos: await this.reposFor(g.roomId) })))
            .then(groups => groups.sort((a, b) => b.lastSeen - a.lastSeen));
    }

    async secretFor(repo: string) {
        return this.secrets.get(repo.toLowerCase());
    }

    async rotateSecret(repo: string) {
        const secret = newSecret();
        this.secrets.set(repo.toLowerCase(), secret);
        this.save();
        return secret;
    }

    async claimDelivery(id: string) {
        if (this.deliveries.has(id)) return false;
        this.deliveries.add(id);
        if (this.deliveries.size > 1000) this.deliveries.delete(this.deliveries.values().next().value!);
        return true;
    }

    private save() {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        const out: Saved = {
            links: Object.fromEntries([...this.links].map(([repo, rooms]) => [repo, [...rooms]])),
            groups: Object.fromEntries([...this.groups].map(([roomId, { name, lastSeen }]) => [roomId, { name, lastSeen }])),
            secrets: Object.fromEntries(this.secrets),
        };
        fs.writeFileSync(this.file, JSON.stringify(out, null, 2));
    }
}
