# hv voice button

A small icon that floats over the Herdr window and lets you talk to Claude Code. One click starts the voice, and the icon then shows whether it is listening, thinking, working or speaking. When Claude needs permission, the icon turns into a no and a yes. It needs [hv](https://github.com/nevespvasco/herdr-voice), a local voice program for Linux, installed at `~/.local/bin/hv`.

![hv voice button](preview.png)

## What you see

A window without a frame or a background, first placed at x 1190, y 706 and sized by its content. It holds one 34px square button with 10px corners and an icon in the middle. Hovering fills the square with the icon's color at `30` (hex) opacity and shows a tooltip.

| hv | Icon | Size | Color |
|---|---|---|---|
| not running, or voice off | sound waves | 16px | `#6e7681` |
| starting | three dots | 26px | `#d29922` |
| listening or idle | sound waves | 16px | `#3fb950` |
| microphone muted | crossed microphone | 26px | `#f85149` |
| thinking | rounded square | 26px | `#d29922` |
| working | rounded square | 26px | `#1f6feb` |
| speaking | rounded square | 26px | `#0e9aa7` |
| asking permission | a cross and a check, 8px apart | 26px | `#da3633` and `#3fb950` |

## How it behaves

- **Click, hv not running:** starts hv in a pane to the right, or in a new space when no pane is open. The icon shows the dots for up to 15 seconds. If hv is not installed, a notification says so and gives the address.
- **Click, voice off or listening:** turns the voice on or off.
- **Click, muted:** unmutes the microphone.
- **Click, thinking, working or speaking:** stops it.
- **Asking permission:** the cross answers no and the check answers yes. Their tooltips show what Claude wants to do.
- **Right click:** opens the `hv-models` mod, if it is installed.
- **Drag:** moves the button. Herdr remembers the place and opens the button again on the next start.
- Tooltips are in English or Portuguese, following the language hv is using.
- Nothing is animated. The icon follows hv within about a second.

## Built from

- `mods/hv-button/main.js`, `mod.json` and its SVG icons (`waves`, `dots`, `mic-off`, `stop`, `x`, `check`). There is no layout and there are no props.
- `mod.json` opens it as an overlay: `kind: "window"`, `frame: "none"`, `key: "hv-button"`, `keep: true`.
- From `herdr`: `exec`, `readTextFile`, `writeTextFile`, `notify`, `run` (`pane.split`, `space.new`, `mod.open`), `panes`, `placement`, `layoutOptions`, `appHome`, `home`, `checking`.
- **Programs it runs:** `~/.local/bin/hv` to start it, `hv ctl <command>` for clicks, `sh` to find the runtime folder and to start hv in the background, and `test` to see whether hv is installed. The mod itself uses no network. hv sends what you say, as text, to the chosen model: Claude in the cloud, or Ollama on your machine.
- **Files it reads:** every 900 ms, `$XDG_RUNTIME_DIR/hv.sock.status`, a small JSON file that hv rewrites every 2 seconds: `ts`, `ready`, `state`, `voice`, `muted`, `lang`, `pending`, `direct`, `mode`, `narrate`, `auto`, `model`, `background`, `sessionId`.
- **File it reads and writes:** Herdr's `settings.json`, and only when the current layout has the `hv_*` options that hv's own installer adds (`scripts/install-herdr-app.sh`). It then keeps those options and hv the same. With any other layout it leaves the file alone.

## Watch out

- Copying the files does not show the button. Open it once with `herdr-app do mod.open '{"name":"hv-button"}'`. After that, Herdr opens it on every start.
- The place is fixed from the top left and does not follow the window's size. In a window smaller than 1280 × 800, choose a smaller `at` in `mod.json`.
- Leave `width` and `height` out of `mod.json`. A fixed 40px window hides the check when hv asks for permission.
- hv is off when the status file is missing, is more than 6 seconds old or has `ready: false`. A crash leaves an old file behind.
- `mod.open:hv-button` closes the button when it is already open.
- Clicks go through `hv ctl`, so hv has to be at `~/.local/bin/hv`. To use another place, change `HV` at the top of `main.js`.
- hv runs on Linux only.

## Done when

- `herdr-app check` passes for `mods/hv-button`.
- After `mod.open`, the button is in the window.
- With hv closed, the icon is grey, and a click opens a pane that runs hv.
- Without hv installed, a click shows "hv is not installed" and the icon goes back to grey.
- With hv open, the icon turns green, and changes while Claude thinks, works and speaks.
- When hv asks for permission, both the cross and the check are fully visible.
- After a restart of Herdr, the button is back where you left it.
