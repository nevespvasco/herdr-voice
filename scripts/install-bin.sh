#!/usr/bin/env bash
# Instala ~/.local/bin/hv com o caminho absoluto do Node. O herdr corre os keybindings e o
# resume sem o nvm no PATH, por isso `npm link` não chega.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$(command -v node)"
mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/hv" <<EOT
#!/bin/sh
# hv (herdr-voice): wrapper com caminho absoluto do Node, para funcionar sem o nvm no PATH (herdr).
exec "$NODE" "$ROOT/dist/bin/hv.js" "\$@"
EOT
chmod +x "$HOME/.local/bin/hv"
echo "instalado: $HOME/.local/bin/hv → $ROOT/dist/bin/hv.js"
