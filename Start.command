#!/bin/zsh
cd "${0:A:h}" || exit 1
if ! command -v node >/dev/null; then
  export PATH="$HOME/.nvm/versions/node/v24.24.0/bin:$PATH"
fi
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
mkdir -p movies
exec caffeinate -i node server.mjs
