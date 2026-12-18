#!/bin/bash
# Rolling queue for the all-states run: every 2 minutes, queue every study (all 50 states + DC) whose datasets
# are all complete. Already queued, running or completed studies are skipped, so this is safe to repeat.
cd /opt/mybiggis
while true; do
  echo "$(date +%T) scanning"
  sudo -u www-data bash -c 'set -a; . ./.env; set +a; export FLASK_APP=app RESEARCH_DISPATCHER=0; venv/bin/flask queue-state-studies ALL --ready' | grep -E "queued #|unavailable" || true
  sleep 120
done
