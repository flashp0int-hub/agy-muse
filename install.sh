#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_DEST="${HOME}/.gemini/config/plugins/muse"
RULE_DEST="${HOME}/.gemini/config/rules/muse.md"

echo "Installing agy-muse plugin to ${PLUGIN_DEST} ..."
mkdir -p "${PLUGIN_DEST}" "$(dirname "${RULE_DEST}")"

for item in plugin.json README.md LICENSE assets rules agents skills lib scripts; do
  if [ -e "${REPO_DIR}/${item}" ]; then
    rm -rf "${PLUGIN_DEST:?}/${item}"
    cp -R "${REPO_DIR}/${item}" "${PLUGIN_DEST}/${item}"
  fi
done

if [ -f "${REPO_DIR}/companion-rules/muse.md" ]; then
  cp "${REPO_DIR}/companion-rules/muse.md" "${RULE_DEST}"
  echo "Installed manual @muse rule to ${RULE_DEST}"
fi

chmod +x "${PLUGIN_DEST}/scripts/muse.mjs" 2>/dev/null || true

echo ""
echo "Checking runtime prerequisites..."
if command -v node >/dev/null 2>&1; then
  NODE_VER="$(node --version)"
  NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
  if [ "${NODE_MAJOR}" -ge 20 ] 2>/dev/null; then
    echo "  node: ${NODE_VER} ($(command -v node))"
  else
    echo "  [WARN] node ${NODE_VER} found, but Node.js >= 20 is required."
  fi
else
  echo "  [WARN] node not found. Please install Node.js >= 20."
fi

if command -v ego-browser >/dev/null 2>&1; then
  echo "  ego-browser: $(command -v ego-browser)"
elif [ -x "${HOME}/.local/bin/ego-browser" ]; then
  echo "  ego-browser: ${HOME}/.local/bin/ego-browser (consider adding ~/.local/bin to PATH)"
elif [ -x "/opt/homebrew/bin/ego-browser" ]; then
  echo "  ego-browser: /opt/homebrew/bin/ego-browser"
elif [ -x "/usr/local/bin/ego-browser" ]; then
  echo "  ego-browser: /usr/local/bin/ego-browser"
else
  echo "  [WARN] ego-browser not found. Install Ego Lite and complete onboarding first."
fi

echo ""
echo "Done! Next step: run doctor to verify https://muse.ai/ login and DOM selectors:"
echo "  node \"${PLUGIN_DEST}/scripts/muse.mjs\" doctor"
