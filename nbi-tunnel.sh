#!/usr/bin/env bash
# Tunnel JupyterLab (with NBI) from this machine to your laptop.
# Usage: ./nbi-tunnel.sh [user@host]      then open http://localhost:8888/lab
#        EXTRAS=1 ./nbi-tunnel.sh         also forwards the speech services
set -euo pipefail

HOST="${1:-guido@100.119.31.7}"   # the machine's Tailscale address
LOCAL_JUPYTER="${LOCAL_JUPYTER:-8888}"

forwards=(-L "${LOCAL_JUPYTER}:127.0.0.1:8888")   # JupyterLab; NBI chat, voice and settings all go through it

if [[ "${EXTRAS:-0}" == "1" ]]; then
  forwards+=(
    -L 8880:127.0.0.1:8880   # TTS bridge (BlueTTS)
    -L 8910:127.0.0.1:8910   # whisper-server STT (what NBI uses)
    -L 2022:127.0.0.1:2022   # voice bridge (voicemode CLI STT)
  )
fi

echo "Open http://localhost:${LOCAL_JUPYTER}/lab (Ctrl-C to close the tunnel)"
exec ssh -N -o ServerAliveInterval=30 -o ExitOnForwardFailure=yes "${forwards[@]}" "$HOST"
