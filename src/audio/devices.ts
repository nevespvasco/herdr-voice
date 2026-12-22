// Lista nós de áudio do PipeWire com pw-dump (não depende do pactl, que pode não estar instalado).
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const DUMP = { encoding: "utf8", timeout: 3000, maxBuffer: 64 * 1024 * 1024 } as const;
const nodeId = (kind: "source" | "sink") => (kind === "source" ? "@DEFAULT_AUDIO_SOURCE@" : "@DEFAULT_AUDIO_SINK@");
const nodeName = (out: string) => out.match(/node\.name = "([^"]+)"/)?.[1] ?? "";

export interface AudioNode {
  kind: "source" | "sink";
  name: string;
  description: string;
}

function parseNodes(out: string): AudioNode[] {
  const nodes: AudioNode[] = [];
  for (const o of JSON.parse(out)) {
    const p = o?.info?.props;
    const cls = String(p?.["media.class"] ?? "");
    if (o.type !== "PipeWire:Interface:Node" || !/^Audio\/(Source|Sink)$/.test(cls)) continue;
    nodes.push({
      kind: cls.endsWith("Source") ? "source" : "sink",
      name: String(p["node.name"] ?? ""),
      description: String(p["node.description"] ?? ""),
    });
  }
  return nodes;
}

export function listAudioNodes(): AudioNode[] {
  try {
    return parseNodes(execFileSync("pw-dump", [], DUMP));
  } catch {
    return [];
  }
}

/** Os sinks e o que está por omissão, sem parar o resto do hv (o pw-dump demora ~200 ms). */
export async function readSinks(): Promise<{ sinks: AudioNode[]; def: string }> {
  const [dump, def] = await Promise.all([
    run("pw-dump", [], DUMP).then((r) => parseNodes(r.stdout)).catch(() => []),
    run("wpctl", ["inspect", nodeId("sink")], { encoding: "utf8", timeout: 2000 }).then((r) => nodeName(r.stdout)).catch(() => ""),
  ]);
  return { sinks: dump.filter((n) => n.kind === "sink"), def };
}

export function defaultNode(kind: "source" | "sink"): string {
  try {
    return nodeName(execFileSync("wpctl", ["inspect", nodeId(kind)], { encoding: "utf8", timeout: 2000 }));
  } catch {
    return "";
  }
}

export function findEchoCancelSource(): string {
  return listAudioNodes().find((n) => n.kind === "source" && /echo.?cancel/i.test(n.name + n.description))?.name ?? "";
}
