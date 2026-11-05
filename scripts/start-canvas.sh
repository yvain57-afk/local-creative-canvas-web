#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${COWART_PORT:-43217}"
PROJECT_DIR="${COWART_PROJECT_DIR:-${1:-}}"
CANVAS_DIR="${COWART_CANVAS_DIR:-}"

if [ -z "$PROJECT_DIR" ] && [ -z "$CANVAS_DIR" ]; then
  echo "Usage: COWART_PROJECT_DIR=/path/to/project $0" >&2
  echo "   or: $0 /path/to/project" >&2
  exit 2
fi

if [ -z "$PROJECT_DIR" ]; then
  PROJECT_DIR="$(dirname "$CANVAS_DIR")"
fi
if [ -z "$CANVAS_DIR" ]; then
  CANVAS_DIR="$PROJECT_DIR/canvas"
fi

export COWART_PROJECT_DIR="$PROJECT_DIR"
export COWART_CANVAS_DIR="$CANVAS_DIR"

cd "$ROOT_DIR"

if [ ! -d node_modules ] || [ ! -x node_modules/.bin/vite ]; then
  echo "Cowart dependencies are missing. Run 'npm install' in $ROOT_DIR, then retry." >&2
  exit 1
fi

echo "Cowart canvas: http://127.0.0.1:${PORT}"
echo "Cowart canvas data: ${CANVAS_DIR}/pages/<page-id>/cowart-canvas.json"
echo "Cowart page assets: ${CANVAS_DIR}/pages/<page-id>/assets -> http://127.0.0.1:${PORT}/page-assets/<page-id>/"
exec npm run dev -- --host 127.0.0.1 --port "$PORT"
