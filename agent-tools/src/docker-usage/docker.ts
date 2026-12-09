// Reads what Docker holds. Every command here only reads.
import { execFileSync } from "node:child_process";
import type { Disk } from "./state.ts";

export type Docker = (args: ReadonlyArray<string>) => string;

export const docker: Docker = (args) =>
  execFileSync("docker", [...args], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });

export type Kind = "image" | "volume" | "container" | "cache" | "shared layers";
export type Use = "running" | "stopped" | "no";
export interface Item {
  readonly kind: Kind;
  readonly owner: string;
  readonly name: string;
  /** what deleting only this would free */
  readonly bytes: number;
  readonly made: Date | null;
  readonly use: Use;
  /** every name a command could have given it */
  readonly names: ReadonlyArray<string>;
}

const PROJECT = "com.docker.compose.project";
const UNITS: Record<string, number> = { B: 1, kB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 };

export const bytes = (size: string): number => {
  const parts = /^([\d.]+)\s*([kMGT]?B)/.exec(size);
  return parts ? Math.round(Number(parts[1]) * (UNITS[parts[2]!] ?? 1)) : 0;
};

const date = (text: string | undefined): Date | null => {
  const at = new Date(text ?? "");
  return Number.isNaN(at.getTime()) || at.getUTCFullYear() < 2000 ? null : at;
};

interface Container {
  readonly Id: string;
  readonly Name: string;
  readonly Created: string;
  readonly Image: string;
  readonly State: { readonly Running: boolean };
  readonly Config: { readonly Labels: Record<string, string> | null };
  readonly Mounts: ReadonlyArray<{ readonly Type: string; readonly Name?: string }>;
}
interface Image {
  readonly Id: string;
  readonly RepoTags: ReadonlyArray<string> | null;
  readonly RepoDigests: ReadonlyArray<string> | null;
  readonly Created: string;
  readonly Config: { readonly Labels?: Record<string, string> | null } | null;
  readonly Metadata?: { readonly LastTagTime?: string };
}
interface Volume {
  readonly Name: string;
  readonly CreatedAt?: string;
  readonly Labels: Record<string, string> | null;
}
interface Sizes {
  readonly Images: ReadonlyArray<{ readonly ID: string; readonly UniqueSize: string }> | null;
  readonly Containers: ReadonlyArray<{ readonly ID: string; readonly Size: string }> | null;
  readonly Volumes: ReadonlyArray<{ readonly Name: string; readonly Size: string }> | null;
  readonly BuildCache: ReadonlyArray<{ readonly Size: string; readonly Shared: string }> | null;
}

const lines = (text: string) => [...new Set(text.split("\n").filter(Boolean))];
const ownerOf = (container: Container) =>
  container.Config.Labels?.[PROJECT] ?? `container ${container.Name.replace(/^\//, "")}`;
const useOf = (containers: ReadonlyArray<Container>): Use =>
  containers.some((c) => c.State.Running) ? "running" : containers.length ? "stopped" : "no";

export const items = (ask: Docker): Item[] => {
  const inspect = <Row>(kind: string, list: ReadonlyArray<string>): Row[] =>
    list.length ? (JSON.parse(ask([kind, "inspect", ...list])) as Row[]) : [];
  const containers = inspect<Container>("container", lines(ask(["ps", "-aq", "--no-trunc"])));
  const images = inspect<Image>("image", lines(ask(["images", "-q", "--no-trunc"])));
  const volumes = inspect<Volume>("volume", lines(ask(["volume", "ls", "-q"])));
  const sizes = JSON.parse(ask(["system", "df", "-v", "--format", "json"])) as Sizes;

  const imageSize = new Map(sizes.Images?.map((i) => [i.ID, bytes(i.UniqueSize)]));
  const volumeSize = new Map(sizes.Volumes?.map((v) => [v.Name, bytes(v.Size)]));
  const containerSize = new Map(sizes.Containers?.map((c) => [c.ID, bytes(c.Size)]));
  const out: Item[] = [];

  for (const c of containers)
    out.push({
      kind: "container",
      owner: ownerOf(c),
      name: c.Name.replace(/^\//, ""),
      bytes: containerSize.get(c.Id) ?? 0,
      made: date(c.Created),
      use: c.State.Running ? "running" : "stopped",
      names: [c.Name.replace(/^\//, "")],
    });
  for (const v of volumes) {
    const users = containers.filter((c) => c.Mounts.some((m) => m.Type === "volume" && m.Name === v.Name));
    const unnamed = /^[0-9a-f]{64}$/.test(v.Name);
    out.push({
      kind: "volume",
      owner:
        v.Labels?.[PROJECT] ?? (users[0] ? ownerOf(users[0]) : unnamed ? "unnamed volumes" : `volume ${v.Name}`),
      name: unnamed ? `${v.Name.slice(0, 12)} (unnamed${users[0] ? `, ${users[0].Name.slice(1)}` : ""})` : v.Name,
      bytes: volumeSize.get(v.Name) ?? 0,
      made: date(v.CreatedAt),
      use: useOf(users),
      names: [v.Name],
    });
  }
  for (const i of images) {
    const users = containers.filter((c) => c.Image === i.Id);
    const tags = i.RepoTags ?? [];
    const pulled = (i.RepoDigests ?? []).length > 0;
    out.push({
      kind: "image",
      owner:
        i.Config?.Labels?.[PROJECT] ??
        (pulled ? "pulled images" : tags[0] ? `built ${tags[0].replace(/:[^:/]*$/, "")}` : "untagged images"),
      name: tags.join(", ") || i.Id.slice(7, 19),
      bytes: imageSize.get(i.Id) ?? 0,
      // a rebuilt or pulled image keeps its first build date, so the tag's date comes first
      made: date(i.Metadata?.LastTagTime) ?? date(i.Created),
      use: useOf(users),
      names: tags,
    });
  }

  const loose = (kind: Kind, name: string, size: number) =>
    out.push({ kind, owner: name, name, bytes: size, made: null, use: "no", names: [] });
  loose(
    "cache",
    "build cache",
    (sizes.BuildCache ?? []).filter((c) => c.Shared !== "true").reduce((sum, c) => sum + bytes(c.Size), 0),
  );
  const allImages = ask(["system", "df", "--format", "{{.Type}}\t{{.Size}}"])
    .split("\n")
    .find((line) => line.startsWith("Images\t"));
  const unique = out.filter((i) => i.kind === "image").reduce((sum, i) => sum + i.bytes, 0);
  loose("shared layers", "layers shared by images", Math.max(0, bytes(allImages?.split("\t")[1] ?? "") - unique));
  return out;
};

/** Docker's own disk, seen from inside a running container; null when none can tell */
export const disk = (ask: Docker): Disk | null => {
  for (const id of lines(ask(["ps", "-q"]))) {
    try {
      const row = ask(["exec", id, "df", "-Pk", "/"]).trim().split("\n").at(-1)?.split(/\s+/);
      const [size, used, free] = [Number(row?.[1]), Number(row?.[2]), Number(row?.[3])];
      if (size > 0 && used >= 0)
        return { size: size * 1024, used: used * 1024, percent: Math.ceil((100 * used) / (used + free)) };
    } catch {
      // no df in that image: ask the next container
    }
  }
  return null;
};
