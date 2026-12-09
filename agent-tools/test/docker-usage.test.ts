import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { made } from "../src/docker-usage/command.ts";
import { bytes, items, type Item } from "../src/docker-usage/docker.ts";
import { note } from "../src/docker-usage/hook.ts";
import { makerOf, title } from "../src/docker-usage/makers.ts";
import { growers, report, shouldWarn } from "../src/docker-usage/report.ts";
import { append, type Entry, read, type Snapshot, type Started } from "../src/docker-usage/state.ts";

const start = (over: Partial<Started> = {}): Started => ({
  phase: "start", at: "2026-12-29T10:00:00Z", id: "a", session: "s1", transcript: "", cwd: "/code/grove",
  verbs: ["build"], names: [], background: false, ...over,
});
const end = (id: string, at: string): Entry => ({ phase: "end", id, at });
const image = (at: string, names: string[] = ["scan:test"]): Item => ({
  kind: "image", owner: "built scan", name: names.join(), bytes: 2e9, made: new Date(at), use: "no", names,
});
const snap = (at: string, percent: number, owners = {}, warned = false): Snapshot => ({
  at, owners, warned, disk: { used: percent, size: 100, percent },
});

describe("which commands count", () => {
  it.each([
    ["docker build -t scan:test .", ["build"], ["scan:test"]],
    ["cd x && DOCKER_BUILDKIT=1 docker buildx build --tag=a:1 -t b .", ["buildx build"], ["b", "a:1"]],
    ["docker compose -f a.yml -p grove up -d", ["compose up"], []],
    ["docker-compose -f a.yml build", ["compose build"], []],
    ["docker --context desktop-linux run --name db mysql", ["run"], ["db"]],
    ["docker volume create data", ["volume create"], ["data"]],
    ["(docker pull mysql:8.4)", ["pull"], ["mysql:8.4"]],
    ["echo x | xargs docker pull", ["pull"], []],
    ["if true; then docker build .; fi", ["build"], []],
  ])("%s", (command, verbs, names) => {
    const found = made(command);
    expect(found?.verbs).toEqual(verbs);
    expect([...(found?.names ?? [])].sort()).toEqual([...names].sort());
  });
  it.each([
    "docker ps -a", "docker system df", "docker exec mysql df -h", "docker compose logs run",
    "grep 'docker build' README.md", "echo docker build", "cat <<E\ndocker build .\nE",
  ])("not %s", (command) => expect(made(command)).toBeNull());
});

describe("the log", () => {
  it("keeps names but not the command, which can hold a password", () => {
    const dir = mkdtempSync(join(tmpdir(), "docker-usage-"));
    const payload = {
      tool_name: "Bash", tool_use_id: "a", session_id: "s1", cwd: "/x",
      tool_input: { command: "docker run --name db -e MYSQL_ROOT_PASSWORD=hunter2 mysql" },
    };
    expect(note("start", payload, new Date(), dir)).toBe(true);
    expect(note("end", payload, new Date(), dir)).toBe(true);
    expect(note("start", { ...payload, tool_input: { command: "docker ps" } }, new Date(), dir)).toBe(false);
    expect(readFileSync(join(dir, "commands.jsonl"), "utf8")).not.toContain("hunter2");
    expect(read<Entry>("commands.jsonl", dir).map((e) => e.phase)).toEqual(["start", "end"]);
  });
  it("skips a broken line", () => {
    const dir = mkdtempSync(join(tmpdir(), "docker-usage-"));
    writeFileSync(join(dir, "commands.jsonl"), "{half\n");
    append("commands.jsonl", start(), dir);
    expect(read("commands.jsonl", dir)).toHaveLength(1);
  });
});

describe("who made it", () => {
  const log = [
    start({ names: ["scan:test"] }), end("a", "2026-12-29T10:05:00Z"),
    start({ id: "b", session: "s2" }), end("b", "2026-12-29T10:06:00Z"),
  ];
  const who = (item: Item, entries: ReadonlyArray<Entry> = log) => {
    const maker = makerOf(item, entries);
    return maker && [maker.sure, ...maker.sessions.map((s) => s.session)];
  };
  it("takes the session that named it over one that ran at the same time", () =>
    expect(who(image("2026-12-29T10:04:00Z"))).toEqual([true, "s1"]));
  it("names both when neither named it", () =>
    expect(who(image("2026-12-29T10:04:00Z", ["other:1"]))).toEqual([false, "s1", "s2"]));
  it("adds :latest", () =>
    expect(who(image("2026-12-29T10:04:00Z", ["x:latest"]), [start({ names: ["x"] })])).toEqual([true, "s1"]));
  it("leaves out what was made outside the command", () =>
    expect(who(image("2026-12-29T11:04:00Z"))).toBeNull());
  it("gives a background command half an hour", () => {
    const background = [start({ background: true }), end("a", "2026-12-29T10:00:01Z")];
    expect(who(image("2026-12-29T10:20:00Z"), background)).toEqual([false, "s1"]);
    expect(who(image("2026-12-29T10:40:00Z"), background)).toBeNull();
  });
  it("uses the session's last title", () => {
    const transcript = join(mkdtempSync(join(tmpdir(), "docker-usage-")), "t.jsonl");
    writeFileSync(transcript, '{"type":"ai-title","aiTitle":"Old"}\n{"type":"custom-title","customTitle":"New"}\n');
    expect(title(start({ transcript }))).toBe("New");
    expect(title(start({ session: "12345678-9" }))).toBe("code/grove (12345678)");
  });
});

describe("reading docker", () => {
  const volume = "a".repeat(64);
  const answers: Record<string, unknown> = {
    "ps -aq --no-trunc": "c1",
    "images -q --no-trunc": "sha256:i1\nsha256:i1",
    "volume ls -q": `${volume}\nloose`,
    "container inspect c1": [{
      Id: "c1", Name: "/db", Created: "2026-12-01T00:00:00Z", Image: "sha256:i1", State: { Running: false },
      Config: { Labels: { "com.docker.compose.project": "grove" } }, Mounts: [{ Type: "volume", Name: volume }],
    }],
    "image inspect sha256:i1": [{
      Id: "sha256:i1", RepoTags: ["scan:test"], RepoDigests: [], Created: "2020-01-01T00:00:00Z",
      Config: null, Metadata: { LastTagTime: "2026-12-29T10:00:00Z" },
    }],
    [`volume inspect ${volume} loose`]: [
      { Name: volume, CreatedAt: "2026-12-01T00:00:00Z", Labels: null }, { Name: "loose", Labels: null },
    ],
    "system df -v --format json": {
      Images: [{ ID: "sha256:i1", UniqueSize: "1.5GB" }], Containers: [{ ID: "c1", Size: "10kB" }],
      Volumes: [{ Name: volume, Size: "800MB" }, { Name: "loose", Size: "0B" }],
      BuildCache: [{ Size: "1GB", Shared: "true" }, { Size: "300MB", Shared: "false" }],
    },
    "system df --format {{.Type}}\t{{.Size}}": "Images\t2GB\nContainers\t10kB",
  };
  const seen = items((args) => {
    const answer = answers[args.join(" ")];
    if (answer === undefined) throw new Error(`unexpected: ${args.join(" ")}`);
    return typeof answer === "string" ? answer : JSON.stringify(answer);
  });
  const get = (kind: string) => seen.filter((i) => i.kind === kind);

  it("gives an unnamed volume to its container's project", () =>
    expect(get("volume")[0]).toMatchObject({ owner: "grove", bytes: 8e8, use: "stopped" }));
  it("dates a built image by its tag, counts it once", () => {
    expect(get("image")).toHaveLength(1);
    expect(get("image")[0]).toMatchObject({ owner: "built scan", made: new Date("2026-12-29T10:00:00Z") });
  });
  it("counts shared bytes apart, not twice", () => {
    expect(get("cache")[0]?.bytes).toBe(3e8);
    expect(get("shared layers")[0]?.bytes).toBe(5e8);
  });
  it("reads sizes", () => expect([bytes("4.937GB"), bytes("0B"), bytes("N/A")]).toEqual([4.937e9, 0, 0]));
});

describe("warning and growth", () => {
  const now = new Date("2026-12-29T12:00:00Z");
  const disk = (percent: number) => ({ used: percent, size: 100, percent });
  it("warns at 80%, then once a day, or 5 points fuller", () => {
    const warned = [snap("2026-12-29T09:00:00Z", 81, {}, true)];
    expect(shouldWarn(disk(79), [], now)).toBe(false);
    expect(shouldWarn(null, [], now)).toBe(false);
    expect(shouldWarn(disk(80), [], now)).toBe(true);
    expect(shouldWarn(disk(85), warned, now)).toBe(false);
    expect(shouldWarn(disk(86), warned, now)).toBe(true);
    expect(shouldWarn(disk(81), [snap("2026-12-28T12:00:00Z", 81, {}, true)], now)).toBe(true);
  });
  it("lists the three that grew most", () =>
    expect(growers({ a: 5e9, b: 3e9, c: 1e9, d: 2e9, e: 1 }, snap("2026-12-20T00:00:00Z", 1, { a: 5e9 })).map((g) => g.owner))
      .toEqual(["b", "d", "c"]));
  it("shows growth and the session", () => {
    const text = report({
      items: [image("2026-12-29T10:04:00Z")], disk: disk(84), log: [start({ names: ["scan:test"] })],
      snapshots: [snap("2026-12-20T00:00:00Z", 1, { "built scan": 5e8 })], now, name: () => "Improve CI",
    });
    expect(text).toMatch(/built scan\s+2\.0 GB\s+\+1\.5 GB\s+no\s+Improve CI/);
  });
});
