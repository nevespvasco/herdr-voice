<p align="center">
  <img src="docs/images/hero.png" alt="herdr-voice: talk to Claude Code out loud. A terminal shows a spoken conversation about ramen and a food day in Lisbon." width="100%">
</p>

# herdr-voice (`hv`)

`hv` lets you talk to [Claude Code](https://code.claude.com) instead of typing. You speak, a pause ends your sentence, Claude does the work, and the answer is read back to you. When it needs permission it asks out loud, and you say yes or no.

Speech recognition and the voices run on your machine, so your audio never leaves it. The text of the conversation, and the files Claude reads, go to the model through your existing Claude Code login.

- **Interrupt it.** Talk over the voice and it goes quiet. If Claude is mid-answer, it stops and listens.
- **English and Portuguese.** `hv` detects which one you speak and switches its voice, commands and replies to match.
- **Hands-free permissions.** Say "yes", "no", "always", "never" or "accept all".
- **Local models too.** Use Claude, or any Ollama model that supports tools.
- **Works in any terminal.** It also has an optional integration with the Herdr app.

![A conversation in hv: two spoken requests, the files Claude read and wrote, and its answers](docs/images/conversation.png)

## Requirements

- Linux with PipeWire (`pw-record` and `pw-play`)
- Node.js 22 or newer
- Claude Code, installed and logged in
- About 1.3 GB of disk space: 800 MB of speech models, the rest dependencies
- Optional: an NVIDIA GPU, for more accurate recognition with Whisper

## Install

```bash
git clone https://github.com/nevespvasco/herdr-voice.git
cd herdr-voice
npm install
npm run models                # voice detection, recognition and voices
npm run build
bash scripts/install-bin.sh   # creates ~/.local/bin/hv
hv doctor                     # checks models, audio and GPU
```

The speech models go to `~/.local/share/hv/models`.

This is enough to start: without Whisper, `hv` uses the Parakeet recognizer on the CPU.

<details>
<summary><b>Add Whisper on the GPU</b> (recommended if you have one)</summary>

`hv` looks for a Python environment at `~/whisper-env` and never downloads the Whisper model by itself, so fetch it once:

```bash
python3 -m venv ~/whisper-env
~/whisper-env/bin/pip install faster-whisper nvidia-cublas-cu12 nvidia-cudnn-cu12
~/whisper-env/bin/python -c "from faster_whisper import download_model; download_model('mobiuslabsgmbh/faster-whisper-large-v3-turbo')"
```

You can change the path, model and device under `[stt]` in `hv.config.toml`.

</details>

## Use

```bash
cd ~/my-project
hv                  # start talking
hv --continue       # pick up the last conversation in this folder
HV_LANG=en hv       # start in English and stay there
hv --text           # type instead of using the microphone
```

| Say | What happens |
| --- | --- |
| "Stop" | The voice goes quiet and Claude is interrupted |
| "Repeat that" | Reads the last answer again |
| "What are you doing?" | Tells you what it is working on, without interrupting |
| "Slower" / "faster", "louder" / "quieter" | Adjusts the voice, and remembers it |
| "New conversation" | Forgets this conversation and starts another |
| "Speak English" / "fala português" | Switches language |
| "Just do what I say" / "Ask me again" | Changes the permission mode |

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| `Space` | Voice on or off | `a` | Next permission mode |
| `m` | Mute the microphone | `l` | Switch language |
| `x` | Stop | `t` | Type a message |
| `p` | Repeat the answer | `r` | Open the session in Claude Code |
| `n` | Narration on or off | `q` | Quit |

A cough or an "okay" while it works does not interrupt it: the voice pauses and carries on where it was.

You can control a running `hv` from another terminal with `hv ctl`, for example `hv ctl voice` or `hv ctl stop`.

## Permissions

> [!WARNING]
> By default, `hv` runs commands and writes files **without asking**. It only stops for actions it recognizes as risky. This is a list of patterns, not a sandbox. To be asked about every change, start with `HV_PERMISSIONS=ask hv`.

![hv asking for permission before it runs rm -r on a folder](docs/images/permission.png)

| Mode | What it asks about |
| --- | --- |
| `ask` | Every write, command and app change. Reading files is free. |
| `do` (default) | Only what is hard to undo or leaves your machine: `rm -r`, `find -delete`, `sudo`, `git push --force`, `npm publish`, reading keys and `.env` files, sending messages and similar. |
| `auto` | Nothing, including risky actions. |

Switch at any time by voice, with the `a` key, or with `hv ctl allow ask|do|auto`. Turning on `auto` by voice asks you to confirm first. A tool you answered "never" to stays blocked in every mode until you quit or clear the rules. "Always" covers one command, such as `git add`, and never a risky one.

When a command is too long to say, `hv` tells you so, names the risky part, and shows all of it on screen.

## Choose a model

```bash
hv models                 # Claude models, plus the Ollama models you have
hv model opus
hv model ollama:mistral
```

## Herdr plugin (optional)

If you use [Herdr](https://herdr.dev) in the terminal (0.9.5 or newer), you can install `hv` as a plugin instead of cloning it:

```bash
herdr plugin install nevespvasco/herdr-voice
```

The first install downloads the speech models, so it takes a while. Then bind the actions you want in Herdr's `config.toml`:

```toml
[[keys.command]]
key = "prefix+m"
type = "plugin_action"
command = "nevespvasco.hv.voice"
description = "hv: voice on/off"

[[keys.command]]
key = "prefix+u"
type = "plugin_action"
command = "nevespvasco.hv.stop"
description = "hv: stop talking"
```

`voice` starts `hv` in a pane next to the one you are in, working in that pane's folder. After that it turns the voice on and off. There are also `mute`, `narrate`, `repeat` and `new`. Put your settings in `~/.config/hv/config.toml`, because updates replace the plugin's own files.

## Herdr app integration (optional)

If you use the Herdr desktop app, `hv` can open terminals and agents there, and you get a small button that shows what it is doing:

![The states of the hv button: off, listening, muted, thinking, working, speaking and asking](docs/images/button.png)

```bash
bash scripts/install-herdr-app.sh
```

The installer adds the button, keyboard shortcuts and settings to `~/.config/herdr-app`. It saves copies of the key and program files it changes, ending in `.bak-hv`.

You can also add only the parts you want. Once `hv` is installed, ask your agent in Herdr to add one of these folders. Each has a `RECIPE.md` that says what it does and which programs it runs:

- [hv-button](integrations/herdr-app/hv-button): the button above. Open it once with `herdr-app do mod.open '{"name":"hv-button"}'`.
- [hv-models](integrations/herdr-app/hv-models): choose the model from a list with Ctrl+Shift+J.

## How it works

```mermaid
flowchart LR
  mic([Microphone]) --> vad[Voice detection<br/>Silero]
  vad --> stt[Recognition<br/>Whisper or Parakeet]
  stt --> agent[Claude Agent SDK]
  agent --> split[Split into sentences]
  split --> tts[Voice<br/>Piper]
  tts --> out([Speaker])
  agent <--> gate{Permission<br/>gate}
  gate <-->|asks out loud| you([You])
```

The [reference](docs/reference.md) covers configuration, echo cancellation, direct mode, logs and the source layout.

## Good to know

- **Use headphones or echo cancellation.** Otherwise the microphone hears `hv` speaking. See [Echo](docs/reference.md#echo).
- **Conversations are logged as text on your disk** for 30 days, in `~/.local/state/hv/sessions`. Audio is never saved. You can change the period or turn it off under `[log]` in `hv.config.toml`.
- **Only start it in folders you trust.** An `hv.config.toml` there cannot loosen permissions or choose programs, but Claude Code still loads the project's own `.claude` settings, as it does in the terminal.
- **Most code comments are in Portuguese.** What `hv` says and prints is in both languages, except for a few rare error details.

## Development

```bash
npm test            # fake microphone, speaker and agent
npm run e2e         # real Claude, uses your subscription
```

## License

[MIT](LICENSE). The speech models are downloaded separately and have their own licenses.
