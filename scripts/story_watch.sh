#!/bin/bash
# Re-shoot a state's study screenshots for /subq-runner whenever it gains completed studies.
cd /opt/mybiggis
declare -A seen
while true; do
  for ab in $(curl -s https://verybiggis.com/api/states | /opt/vbg-shots/venv/bin/python -I -c "
import json,sys
d=json.load(sys.stdin)['states']
print(' '.join(f\"{v['usps']}:{v['completed']}\" for v in d.values() if v['completed']))"); do
    st=${ab%%:*}; n=${ab##*:}
    if [ "${seen[$st]}" != "$n" ]; then
      timeout 600 /opt/vbg-shots/venv/bin/python -I scripts/story_shots.py "$st" && seen[$st]=$n
    fi
  done
  sleep 240
done
