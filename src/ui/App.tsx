import { Box, Text, useApp, useInput, useStdout } from "ink";
import { useEffect, useState } from "react";
import type { Entry, Hv } from "../main.js";
import type { State } from "../fsm.js";
import { t, type Key, type Lang } from "../i18n.js";

const STATE_LABEL: Record<State, [Key, string]> = {
  idle: ["stIdle", "gray"],
  listening: ["stListening", "green"],
  thinking: ["stThinking", "yellow"],
  speaking: ["stSpeaking", "cyan"],
  working: ["stWorking", "blue"],
  awaiting_permission: ["stAwaiting", "magenta"],
};

const HINT: Record<string, Key> = {
  idle: "hintIdle",
  listening: "hintListening",
  thinking: "hintThinking",
  speaking: "hintSpeaking",
  working: "hintWorking",
  awaiting_permission: "hintAwaiting",
};

function useTick(hv: Hv): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    let scheduled = false;
    const on = () => {
      if (scheduled) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        setN((x) => x + 1);
      }, 50);
    };
    hv.on("change", on);
    hv.on("level", on);
    return () => {
      hv.off("change", on);
      hv.off("level", on);
    };
  }, [hv]);
  return n;
}

function Line({ e, width, lang }: { e: Entry; width: number; lang: Lang }) {
  const wrap = (s: string) => (s.length > width * 6 ? s.slice(0, width * 6) + "…" : s);
  switch (e.kind) {
    case "you":
      return (
        <Text>
          <Text color="green" bold>
            {t(lang, "uiYou")}{" "}
          </Text>
          {e.text}
        </Text>
      );
    case "claude":
      return (
        <Text>
          <Text color="cyan" bold>
            claude ›{" "}
          </Text>
          {wrap(e.text)}
        </Text>
      );
    case "tool":
      return <Text color="blue"> ⚙ {e.text}</Text>;
    case "permission":
      return (
        <Text color="magenta">
          {" "}
          ? {e.text}
          {e.answer ? <Text color={e.answer === "sim" ? "green" : "red"}> → {t(lang, e.answer === "sim" ? "uiYes" : "uiNo")}</Text> : null}
        </Text>
      );
    case "error":
      return <Text color="red"> ✖ {e.text}</Text>;
    default:
      return <Text dimColor> {e.text}</Text>;
  }
}

function Meter({ level }: { level: number }) {
  const n = Math.min(10, Math.round(Math.sqrt(level) * 25));
  return (
    <Text color={n > 6 ? "green" : "gray"}>
      {"▮".repeat(n)}
      <Text dimColor>{"▯".repeat(10 - n)}</Text>
    </Text>
  );
}

/** Dica do que podes fazer agora, conforme o estado. */
function hint(v: Hv["view"], compact: boolean): string {
  const l = v.language;
  if (!v.ready) return t(l, "uiStartingHint");
  if (!v.voice) return t(l, compact ? "hintOffCompact" : "hintOff");
  const base = HINT[v.state] ? t(l, HINT[v.state]) : "";
  if (compact) return base;
  return `${base}${t(l, "hintKeys")}`;
}

export function App({ hv }: { hv: Hv }) {
  useTick(hv);
  const { exit } = useApp();
  const stdout = useStdout().stdout as NodeJS.WriteStream;
  const [typing, setTyping] = useState(hv.view.textMode);
  const [input, setInput] = useState("");
  const v = hv.view;
  const rows = stdout?.rows ?? 30;
  const cols = stdout?.columns ?? 80;

  useInput((ch, key) => {
    if (key.ctrl && ch === "c") {
      exit();
      return;
    }
    if (typing) {
      if (key.return) {
        if (input.trim()) hv.handleUtterance(input);
        setInput("");
        if (!v.textMode) setTyping(false);
      } else if (key.escape) {
        setInput("");
        if (!v.textMode) setTyping(false);
      } else if (key.backspace || key.delete) setInput((s) => s.slice(0, -1));
      else if (ch && !key.ctrl && !key.meta) setInput((s) => s + ch);
      return;
    }
    if (v.pendingQuestion && (ch === "y" || ch === "s")) return hv.answerPermission(true);
    if (v.pendingQuestion && ch === "n") return hv.answerPermission(false);
    if (ch === " ") hv.toggleVoice();
    else if (ch === "m") hv.toggleMute();
    else if (ch === "x") void hv.stop();
    else if (ch === "n") hv.toggleNarrate();
    else if (ch === "a") hv.setPermMode(({ ask: "do", do: "auto", auto: "ask" } as const)[hv.permMode], "tecla", true);
    else if (ch === "r") hv.resumeTui();
    else if (ch === "p") void hv.control("repeat", "");
    else if (ch === "l") void hv.setLanguage(hv.lang === "pt" ? "en" : "pt");
    else if (ch === "t" || key.return) setTyping(true);
    else if (ch === "q") exit();
  });

  const [labelKey, color] = STATE_LABEL[v.state];
  const label = t(v.language, labelKey);
  const compact = cols < 60;
  const visible = Math.max(3, rows - (compact ? 7 : 9));
  const entries = v.entries.slice(-visible);

  return (
    <Box flexDirection="column" height={rows - 1}>
      <Box justifyContent="space-between" borderStyle="round" borderColor={v.voice ? color : "gray"} paddingX={1}>
        <Text>
          <Text bold>hv</Text> {v.voice ? <Text color={color}>{label}</Text> : <Text color="gray">{t(v.language, "uiVoiceOff")}</Text>}
          {v.muted && v.voice ? <Text color="red">{t(v.language, "uiMuted")}</Text> : null}
          {!compact && !v.narrate ? <Text dimColor>{t(v.language, "uiNoNarration")}</Text> : null}
          {v.autonomous ? <Text color="yellow" bold>{t(v.language, "uiAutonomous")}</Text> : v.trust ? <Text color="cyan">{t(v.language, "uiTrust")}</Text> : null}
        </Text>
        {compact ? null : (
          <Text dimColor>
            {v.textMode ? t(v.language, "uiText") : <Meter level={v.muted || !v.voice ? 0 : v.micLevel} />} · {t(v.language, "uiEcho")} {v.echo} ·{" "}
            {v.auto ? `auto·${v.language.toUpperCase()}` : v.language.toUpperCase()}
            {v.direct ? ` · → ${v.direct.name}` : ""}
            {v.model ? ` · ${v.model}` : ""}
            {v.sessionId ? ` · ${v.sessionId.slice(0, 8)}` : ""}
          </Text>
        )}
      </Box>

      <Box flexDirection="column" flexGrow={1} paddingX={1} overflow="hidden">
        {!v.ready ? <Text dimColor>{t(v.language, "uiStarting")}</Text> : null}
        {entries.map((e, i) => (
          <Line key={`${e.at}-${i}`} e={e} width={cols} lang={v.language} />
        ))}
        {v.partial ? (
          <Text>
            <Text color="cyan" bold>
              claude ›{" "}
            </Text>
            {v.partial.slice(-cols * 4)}
            <Text color="cyan">▍</Text>
          </Text>
        ) : null}
      </Box>

      {v.pendingQuestion ? (
        <Box borderStyle="round" borderColor="magenta" paddingX={1}>
          <Text color="magenta">
            {v.pendingQuestion} <Text bold>{t(v.language, "uiSayYesNo")}</Text> {t(v.language, "uiOrYN")}
          </Text>
        </Box>
      ) : null}

      {typing ? (
        <Box paddingX={1}>
          <Text color="green">› </Text>
          <Text>{input}</Text>
          <Text color="green">▍</Text>
        </Box>
      ) : (
        <Box paddingX={1}>
          <Text dimColor>{hint(v, compact)}</Text>
        </Box>
      )}
    </Box>
  );
}
