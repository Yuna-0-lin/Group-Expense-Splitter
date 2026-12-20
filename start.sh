#!/usr/bin/env bash
# One command to run the app in a container.
#   ./start.sh          build (first time) and start, then print the URL
#   ./start.sh stop     stop it (your data is kept; ./start.sh brings it back)
#   ./start.sh status   show whether it is running
#   ./start.sh logs     follow the logs
#   ./start.sh clean    stop it and DELETE its data and built image (asks first; -y skips the question)
#   PORT=8080 ./start.sh   use another port
set -euo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-3000}"
export PORT

# Docker is the supported runtime; Podman works with the same files, so use it if Docker is missing.
if command -v docker >/dev/null 2>&1; then
  ENGINE=docker
elif command -v podman >/dev/null 2>&1; then
  ENGINE=podman
else
  echo "Docker is not installed. Get it from https://docs.docker.com/get-docker/ and run this again." >&2
  exit 1
fi

if ! $ENGINE info >/dev/null 2>&1; then
  echo "$ENGINE is installed but not running. Start Docker Desktop (or the $ENGINE service) and run this again." >&2
  exit 1
fi

if ! $ENGINE compose version >/dev/null 2>&1; then
  echo "'$ENGINE compose' is missing. Update Docker Desktop, or install the Compose plugin." >&2
  exit 1
fi

case "${1:-start}" in
  start)
    $ENGINE compose up -d --build
    printf "Waiting for the app"
    for _ in $(seq 1 60); do
      if curl -fs "http://localhost:${PORT}/api/openapi.json" >/dev/null 2>&1; then
        printf "\n\nReady: http://localhost:%s\n" "$PORT"
        echo "Stop:  ./start.sh stop     Logs: ./start.sh logs"
        exit 0
      fi
      printf "."
      sleep 1
    done
    echo
    echo "The app did not answer within 60 seconds. Check: ./start.sh logs" >&2
    exit 1
    ;;
  stop) $ENGINE compose down ;;
  status) $ENGINE compose ps ;;
  logs) $ENGINE compose logs -f ;;
  clean)
    echo "This stops the app and permanently deletes ALL its data (every group and expense) and the built image."
    if [ "${2:-}" != "-y" ]; then
      read -r -p "Type 'yes' to continue: " answer
      [ "$answer" = "yes" ] || { echo "Cancelled. Nothing was deleted."; exit 1; }
    fi
    $ENGINE compose down --volumes --rmi all
    echo "Cleaned. ./start.sh will rebuild from scratch with an empty database."
    ;;
  *) echo "Usage: ./start.sh [start|stop|status|logs|clean]" >&2; exit 2 ;;
esac
