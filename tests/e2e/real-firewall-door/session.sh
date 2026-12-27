#!/bin/bash
# session.sh <folder>, in a login session with a password prompt recorder: what each look says and how often a prompt comes up.
cd "$1" || exit 1
S=${XDG_SESSION_ID:-$(loginctl list-sessions --no-legend | awk '$3=="person"{print $1}' | tail -1)}
rm -f /tmp/prompts.log /tmp/agent.ready
python3 agent.py "$S" 2>/tmp/agent.err & A=$!
for _ in $(seq 50); do [ -e /tmp/agent.ready ] && break; sleep 0.2; done
[ -e /tmp/agent.ready ] || { echo "no prompt recorder: $(tail -1 /tmp/agent.err)"; exit 1; }
for v in before now; do
  : > /tmp/prompts.log
  said=$(./node $v.cjs)
  echo "{\"look\":\"$v\",\"prompts\":$(wc -l < /tmp/prompts.log),\"said\":$said}"
done
kill $A
