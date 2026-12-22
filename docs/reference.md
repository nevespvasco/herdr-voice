# Reference

[Back to the README](../README.md)

## Configuration

`hv` uses the first file it finds:

1. the path in `HV_CONFIG`
2. `~/.config/hv/config.toml`
3. `hv.config.toml` in this repository

An `hv.config.toml` in the folder where you start `hv` is read on top of that, but it can only tune the conversation: `[ui]`, `[vad]`, `[narration]`, `[tts]` and the `[stt]` vocabulary. It can also make permissions stricter (`mode = "ask"`, `readOnlyAuto = false`). Anything else in it is ignored, and `hv` tells you which keys.

| Setting | Default | Purpose |
| --- | --- | --- |
| `[agent] model` | `sonnet` | `sonnet`, `opus`, `haiku` or `ollama:NAME` |
| `[permissions] mode` | `do` | `ask`, `do` or `auto` |
| `[permissions] readOnlyAuto` | `true` | Let Claude read files without asking |
| `[ui] language` | `auto` | `auto`, `en` or `pt` |
| `[vad] minSilence` | `1.0` | Seconds of silence that always end a sentence |
| `[vad] earlySilence` | `0.4` | Silence after which it starts transcribing; `0` turns this off. See [When a sentence ends](#when-a-sentence-ends) |
| `[vad] threshold` | `0.4` | Lower picks up quieter speech |
| `[stt] engine` | `whisper` | `whisper`, or `parakeet` for CPU only |
| `[stt] vocabularyEn`, `vocabulary` | | Words to help Whisper with, in English and Portuguese |
| `[narration] waitSound` | `true` | A soft sound now and then during long silent work |
| `[log] enabled`, `keepDays` | `true`, `30` | Session logs; `keepDays = 0` keeps them forever |
| `[echo] mode` | `auto` | See [Echo](#echo) |
| `[audio] mic`, `speaker` | automatic | PipeWire node names; `hv mics` lists them |
| `[app] control` | `true` | Let Claude control the Herdr app |
| `[substitutions]` | | Fixes for words that are often misheard |

Environment variables override some of these for one run: `HV_LANG`, `HV_PERMISSIONS`, `HV_STT`. Set `HV_DEBUG=1` to see timings.

## Commands

| Command | Purpose |
| --- | --- |
| `hv` | Start. Options: `--text`, `--silent`, `--no-ui`, `--cwd DIR`, `--continue` (`-c`), `--resume ID` |
| `hv doctor` | Check models, audio, GPU and Herdr |
| `hv say "text"` | Speak a phrase, to test the audio output |
| `hv mics` | List microphones and outputs |
| `hv log [n]` | Show the latest session, or an earlier one |
| `hv models` / `hv model NAME` | List or choose models |
| `hv ctl COMMAND` | Control a running `hv`: `voice`, `mute`, `stop`, `narrate`, `repeat`, `language`, `direct`, `allow`, `model`, `new`, `speed`, `volume`, `yes`, `no`, `say`, `status`, `resume-tui`, `quit` |

Messages follow `HV_LANG`, then the language `hv` last used, then your system language. `hv ctl` exits with code 3 when `hv` is not running.

When the Herdr app starts `hv` in the background, `hv` quits about 12 seconds after you close the app. Restarting the app within 10 seconds keeps it running. An `hv` in a terminal is not affected.

## When a sentence ends

`hv` starts transcribing after a short pause (`earlySilence`). If the text looks like a complete sentence, it goes on after about 0.6 seconds of silence. If it ends in a word like "and" or "for", or has no final punctuation, `hv` waits for the full `minSilence`.

While a question is open, "no" counts at once, but "yes" always waits for the full pause, in case you change your mind. A "yes" that you started to say before the question appeared does not count.

## Permission answers

- **"Yes" / "no"** answers this question. If `hv` does not understand, it asks again; the third unclear answer counts as no.
- **"Always" / "never"** is remembered for that tool until you quit. For shell commands, "always" covers one program and subcommand, such as `git add`. Chained commands, programs that run other programs (`bash -c`, `python`) and risky actions can only be approved once. "Never" also blocks the command inside a chain.
- **"Accept all"** switches to `auto` mode.
- **"Cancel"** refuses and drops anything you said while the question was open.

If you keep talking instead of answering, `hv` holds your sentence, repeats the question, and sends the sentence on afterwards. `hv ctl allow` lists the current rules and `hv ctl allow off` clears them.

Reading is free, with exceptions. Paths that usually hold secrets (`.ssh`, `.env`, `.aws`, `*.pem`) and recursive searches of your whole home folder still ask in `ask` mode. The rules are in [`src/agent/readonly.ts`](../src/agent/readonly.ts) and [`src/risk.ts`](../src/risk.ts). Claude Code's own permission mode still applies underneath.

## Echo

Without echo cancellation, the microphone hears the voice of `hv` and interrupts it.

| `echo.mode` | Behavior |
| --- | --- |
| `auto` | Uses a PipeWire echo-cancel source if there is one, no protection with Bluetooth headphones, and otherwise `duck` |
| `aec` | Trusts the echo-cancelled source |
| `duck` | While speaking, only loud speech interrupts |
| `headphones` | No protection |
| `mute` | Ignores the microphone while speaking |

To add echo cancellation in PipeWire, create `~/.config/pipewire/pipewire.conf.d/echo-cancel.conf`:

```
context.modules = [
  { name = libpipewire-module-echo-cancel
    args = {
      library.name = aec/libspa-aec-webrtc
      capture.props = { node.passive = true }
      source.props = { node.name = "echo-cancel-source" node.description = "Echo Cancel Source" }
      sink.props = { node.name = "echo-cancel-sink" node.description = "Echo Cancel Sink" }
    }
  }
]
```

```bash
systemctl --user restart pipewire pipewire-pulse wireplumber
```

Then choose "Echo Cancel Sink" as your output, and run `hv doctor` to check that `hv` finds the source.

## No sound?

If the system output is digital or HDMI with nothing connected, the voice plays but nobody hears it. `hv` switches to a Bluetooth or analog output when there is one, and warns you when there is not. If the output changes while it runs, the echo protection changes with it. Run `hv doctor` to see which output it chose. To choose it yourself, set `audio.speaker`, or use `"default"` to always follow the system.

## Direct mode

Say "talk to the docs terminal" and your words go straight to the agent in that Herdr terminal. `hv` waits for the answer and reads it to you. Say "back" to leave.

It only works with coding agents. `hv` refuses plain shells, where each sentence would run as a command. If the terminal is waiting for an approval, `hv` types nothing and tells you.

## Herdr app

| Shortcut | Action |
| --- | --- |
| `Ctrl+Shift+M` | Voice on or off; starts `hv` if needed |
| `Ctrl+Shift+S` | Stop |
| `Ctrl+Shift+Y` | Narration |
| `Ctrl+Shift+U` | Open the session in Claude Code |
| `Ctrl+Shift+J` | Choose a model |

The installer also creates a layout called `main-hv`, a copy of your main layout with the `hv` options. Select it in **Settings > Look** to see them.

Opening and showing things in the app never asks. Closing tabs, writing in terminals and running unknown commands ask in `ask` mode. The policy is in [`src/app/policy.ts`](../src/app/policy.ts), not in the prompt, so the model cannot talk its way around it.

## Session logs

Each session is a JSON Lines file in `~/.local/state/hv/sessions`, readable only by your user, and deleted after 30 days (`[log] keepDays`). It holds what was heard, what was spoken, and each permission question with its answer. Set `HV_LOG_DIR` to store it elsewhere.

## Source layout

| Path | Contents |
| --- | --- |
| `bin/hv.ts` | Command line |
| `src/main.ts` | Connects everything: turns, interruptions, state |
| `src/permissions.ts` | The permission gate: modes, rules and the question queue |
| `src/agent/` | Claude Agent SDK session, tool requests, narration |
| `src/audio/`, `src/voice/` | Microphone, speaker, voice detection, recognition, voices |
| `src/speech/` | Voice commands, noise filter, sentence splitting |
| `src/app/`, `src/direct.ts` | Herdr app control and direct mode |
| `src/ui/` | Terminal interface (Ink) |
| `integrations/herdr-app/` | The button and the model picker |
| `test/` | Tests, with fakes in `test/helpers` |

`sherpa-onnx-node` is pinned to 1.13.8 because version 2 dropped espeak-ng, which the Piper voices need.
