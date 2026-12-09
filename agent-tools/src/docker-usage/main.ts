import { execFileSync } from "node:child_process";

const HELP = `docker-usage                who fills Docker's disk
docker-usage --all          the small ones too
docker-usage items <owner>  what one owner holds
docker-usage snapshot       record sizes, and notify when the disk is 80% full
docker-usage hook start|end the Claude Code hook (reads its JSON from stdin)

It only reads from Docker.`;

const [verb, ...rest] = process.argv.slice(2);

const notify = (text: string) =>
  execFileSync("osascript", [
    "-e", "on run argv", "-e", 'display notification (item 1 of argv) with title "Docker disk is filling up"', "-e", "end run", text,
  ]);

if (verb === "hook") {
  // loaded alone, so the hook stays quick
  (await import("./hook.ts")).hook(rest[0] ?? "");
} else if (verb === "--help" || verb === "-h") {
  console.log(HELP);
} else {
  const { disk, docker, items } = await import("./docker.ts");
  const state = await import("./state.ts");
  const { before, byOwner, gb, growers, list, report, shouldWarn } = await import("./report.ts");
  const up = (() => {
    try {
      docker(["version", "--format", "{{.Server.Version}}"]);
      return true;
    } catch {
      return false;
    }
  })();
  if (!up) {
    console.error("Docker isn't running.");
    process.exitCode = verb === "snapshot" ? 0 : 1;
  } else {
    const now = new Date();
    const snapshots = state.read<import("./state.ts").Snapshot>(state.SNAPSHOTS);
    const seen = {
      items: items(docker),
      disk: disk(docker),
      log: state.read<import("./state.ts").Entry>(state.COMMANDS),
      snapshots,
      now,
    };
    if (verb === "snapshot") {
      const owners = byOwner(seen.items);
      const warned = shouldWarn(seen.disk, snapshots, now);
      state.append(state.SNAPSHOTS, { at: now.toISOString(), disk: seen.disk, owners, warned });
      if (warned && seen.disk) {
        const top = growers(owners, before(snapshots, now)).map((g) => `${g.owner} +${gb(g.grew)}`);
        notify(`${seen.disk.percent}% full. ${top.length ? `Grew most: ${top.join(", ")}.` : ""} Run docker-usage.`);
      }
    } else if (verb === "items" && rest.length) console.log(list(seen, rest.join(" ")));
    else if (verb === undefined || verb === "--all") console.log(report(seen, verb === "--all"));
    else {
      console.error(HELP);
      process.exitCode = 2;
    }
  }
}
