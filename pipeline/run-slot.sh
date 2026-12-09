#!/bin/bash
set -euo pipefail
[[ ${1:-} =~ ^[0-9]{13}$ ]] || exit 2
[[ $# -le 2 ]] || exit 2
[[ -z ${2:-} || $2 =~ ^[a-f0-9]{32}$ ]] || exit 2
cd "/data/job-finder/app"
exec 9>"/data/job-finder/round.lock"
flock -n 9 || exit 75
# The DB lease fences writes too; this lock also avoids duplicate browser processes.
receipt="/data/job-finder/snapshots/latest.json"
if [[ -n ${2:-} ]]; then
  receipt="/data/job-finder/snapshots/round-$2.json"
fi
if ./bin/node -e '
const fs=require("fs"),path=require("path");
const [receipt,slot,roundId,latest]=process.argv.slice(1);
const matches=r=>r.slot===slot&&(roundId?r.roundId===roundId:r.complete);
try {
  let bytes;
  try { bytes=fs.readFileSync(receipt); }
  catch(error) {
    if(error.code!=="ENOENT"||!roundId)throw error;
    bytes=fs.readFileSync(latest);
    if(!matches(JSON.parse(bytes)))process.exit(1);
    const temporary=receipt+"."+process.pid+".tmp";
    try {
      const fd=fs.openSync(temporary,"wx",0o600);
      try {fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
      fs.renameSync(temporary,receipt);
      if(process.platform!=="win32") {
        const directory=fs.openSync(path.dirname(receipt),"r");
        try {fs.fsyncSync(directory);} finally {fs.closeSync(directory);}
      }
    } finally {fs.rmSync(temporary,{force:true});}
  }
  process.exit(matches(JSON.parse(bytes))?0:roundId?2:1);
} catch(error) {process.exit(roundId&&error.code!=="ENOENT"?2:1);}
' "$receipt" "$1" "${2:-}" "/data/job-finder/snapshots/latest.json"; then
  cat "$receipt"
  exit 0
else
  receipt_status=$?
  [[ $receipt_status -eq 1 ]] || exit "$receipt_status"
fi
export JOBFINDER_SLOT="$1"
if [[ -n ${2:-} ]]; then export JOBFINDER_ROUND_ID="$2"; else unset JOBFINDER_ROUND_ID; fi
EGRESS_TUNNEL_ENV="/data/job-finder/egress-tunnel.env"
if [[ ! -e $EGRESS_TUNNEL_ENV ]]; then
  exec ./bin/node --env-file="/data/job-finder/postgres.env" --env-file="/data/job-finder/runtime.env" --import tsx pipeline/run-round.ts
fi
if [[ ! -r $EGRESS_TUNNEL_ENV ]]; then
  echo "egress-tunnel.env exists but is unreadable: $EGRESS_TUNNEL_ENV" >&2
  exit 1
fi

set -a
source "$EGRESS_TUNNEL_ENV"
set +a
: "${JOBFINDER_EGRESS_TUNNEL_HOST:?}"
: "${JOBFINDER_EGRESS_TUNNEL_USER:?}"
: "${JOBFINDER_EGRESS_TUNNEL_KEY:?}"
: "${JOBFINDER_EGRESS_LOCAL_PORT:=18080}"
: "${JOBFINDER_EGRESS_REMOTE_PORT:=18080}"
: "${JOBFINDER_EGRESS_KNOWN_HOSTS:?}"

EGRESS_TUNNEL_PID=""
NODE_CHILD_PID=""
EGRESS_ABORTED=0
cleanup_egress_tunnel() {
  if [[ -n $EGRESS_TUNNEL_PID ]]; then
    kill "$EGRESS_TUNNEL_PID" 2>/dev/null || true
    wait "$EGRESS_TUNNEL_PID" 2>/dev/null || true
  fi
}
forward_egress_signal() {
  EGRESS_ABORTED=1
  if [[ -n $NODE_CHILD_PID ]]; then
    kill -TERM "$NODE_CHILD_PID" 2>/dev/null || true
  else
    cleanup_egress_tunnel
    exit 143
  fi
}
trap cleanup_egress_tunnel EXIT
trap forward_egress_signal TERM INT

ssh -N \
  -o ExitOnForwardFailure=yes \
  -o BatchMode=yes \
  -o ServerAliveInterval=30 \
  -o ServerAliveCountMax=3 \
  -o StrictHostKeyChecking=yes \
  -o UserKnownHostsFile="$JOBFINDER_EGRESS_KNOWN_HOSTS" \
  -i "$JOBFINDER_EGRESS_TUNNEL_KEY" \
  -L "127.0.0.1:${JOBFINDER_EGRESS_LOCAL_PORT}:127.0.0.1:${JOBFINDER_EGRESS_REMOTE_PORT}" \
  "${JOBFINDER_EGRESS_TUNNEL_USER}@${JOBFINDER_EGRESS_TUNNEL_HOST}" &
EGRESS_TUNNEL_PID=$!

./bin/node -e '
const net = require("node:net");
const port = Number(process.argv[1]);
const sshPid = Number(process.argv[2]);
const deadline = Date.now() + 10_000;
function check() {
  try { process.kill(sshPid, 0); } catch { process.exit(1); }
  const sock = net.createConnection({ host: "127.0.0.1", port });
  sock.once("connect", () => { sock.destroy(); process.exit(0); });
  sock.once("error", () => {
    sock.destroy();
    if (Date.now() >= deadline) process.exit(1);
    setTimeout(check, 100);
  });
}
check();
' "$JOBFINDER_EGRESS_LOCAL_PORT" "$EGRESS_TUNNEL_PID"

[[ $EGRESS_ABORTED -eq 0 ]] || exit 143
export JOBFINDER_EGRESS_PROXY_URL="http://127.0.0.1:${JOBFINDER_EGRESS_LOCAL_PORT}"
./bin/node --env-file="/data/job-finder/postgres.env" --env-file="/data/job-finder/runtime.env" --import tsx pipeline/run-round.ts &
NODE_CHILD_PID=$!
rc=0
wait "$NODE_CHILD_PID" || rc=$?
while kill -0 "$NODE_CHILD_PID" 2>/dev/null; do
  wait "$NODE_CHILD_PID" || rc=$?
done
NODE_CHILD_PID=""
exit "$rc"
