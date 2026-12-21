// Lista nós de áudio do PipeWire com pw-dump (não depende do pactl, que pode não estar instalado).
import { execFileSync } from "node:child_process";

export interface AudioNode {
  kind: "source" | "sink";
  name: string;
  description: string;
}

export function listAudioNodes(): AudioNode[] {
  try {
    const out = execFileSync("pw-dump", [], { encoding: "utf8", timeout: 3000, maxBuffer: 64 * 1024 * 1024 });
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
  } catch {
    return [];
  }
}

export function defaultNode(kind: "source" | "sink"): string {
  try {
    const out = execFileSync("wpctl", ["inspect", kind === "source" ? "@DEFAULT_AUDIO_SOURCE@" : "@DEFAULT_AUDIO_SINK@"], {
      encoding: "utf8",
      timeout: 2000,
    });
    return out.match(/node\.name = "([^"]+)"/)?.[1] ?? "";
  } catch {
    return "";
  }
}

export function findEchoCancelSource(): string {
  return listAudioNodes().find((n) => n.kind === "source" && /echo.?cancel/i.test(n.name + n.description))?.name ?? "";
}
