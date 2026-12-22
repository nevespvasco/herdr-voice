# hv model picker

A search box and a list for choosing which model [hv](https://github.com/nevespvasco/herdr-voice) talks to: Claude in the cloud, or an Ollama model on your own machine. The model in use has a dot next to it. It needs hv, a local voice program for Linux, installed at `~/.local/bin/hv`.

![hv model picker](preview.png)

## What you see

A popup 520px wide, 40px from the top of the window and at most 70% of its height, in the theme's popover color with 18px of padding. From top to bottom:

- A header: "hv model" at 15px semibold, and a small "Esc" button on the right.
- A 36px search box with 9px corners and a border in the accent color. Its placeholder is "Search for a model…".
- The list. Each row is 44px high with 8px corners: a 14px column for the accent-colored dot, the model's name in semibold, and under it, at 11px in the dim color, "cloud · Claude" or "on your machine · 4.1 GB".

## How it behaves

- Ctrl+Shift+J opens it, and closes it again. The search box has the focus.
- Typing filters by name. "ollama" or "local" shows the models on your machine, and "claude" the cloud ones.
- Up and Down move the highlight and wrap around. Enter or a click chooses the model. Esc closes the popup.
- A full name that is not in the list, such as `ollama:NAME` or `claude-…`, appears as a row that says "use this name".
- Choosing closes the popup, and a notification shows hv's answer, in red if it failed.
- While it loads it says "Looking for models…". Without hv installed it says so and gives the address.
- It does not show agent states, and nothing is animated.

## Built from

- `mods/hv-models/main.js` and `mod.json` (`kind: "popup"`, `at: "top"`, `offset: 40`, `width: 520`, `height: 0.7`), and `keys.json` with `ctrl-shift-j` set to `mod.open:hv-models`. There is no layout, there are no props and there is no art.
- `InputState` and `Input` from `gpui-base`. From `herdr`: `exec`, `notify`, `theme`, `props`, `closeOverlay`, `checking`, `home`.
- **Programs it runs:** `test` to see whether hv is installed, `~/.local/bin/hv models --json` for the list, `hv ctl status` for the model in use, and `hv model NAME` to change it, which saves the choice in hv's settings. The mod uses no network and reads no files itself.

## Watch out

- The running hv decides which model is marked. The saved setting only counts when hv is closed.
- The list does not scroll. With many models, type to narrow it down.
- Focus the search box again after 400 ms, or the first letters can be lost while the popup opens.
- The texts are in English. Set `UI` to `"pt"` at the top of `main.js` for Portuguese.
- hv has to be at `~/.local/bin/hv`. To use another place, change `HV` in the same file.

## Done when

- `herdr-app check` passes for `mods/hv-models`.
- Ctrl+Shift+J opens the popup with the search box focused, and Esc closes it.
- The model in use has the dot, and Ollama models show their size.
- Choosing another model shows a notification, and the dot is on it the next time you open the list.
- Without hv installed, the popup says "hv is not installed" instead of an empty list.
