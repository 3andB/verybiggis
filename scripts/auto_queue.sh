#!/bin/bash
# Rolling queue for the all-states run: queue every study whose datasets are all complete, one fresh process
# per state (keeps memory flat). Already queued, running or completed studies are skipped, so this is safe to
# repeat. Optional args: the state FIPS codes this builder covers (default: all, in order).
cd /opt/mybiggis
STATES="$*"
[ -z "$STATES" ] && STATES=$(venv/bin/python -c "from health_context import STATES; print(' '.join(STATES))")
while true; do
  echo "$(date +%T) scanning"
  for s in $STATES; do
    sudo -u www-data bash -c "set -a; . ./.env; set +a; export FLASK_APP=app RESEARCH_DISPATCHER=0 PYTHONUNBUFFERED=1; venv/bin/flask queue-state-studies $s --ready" | grep -E "queued #|unavailable|too large" || true
  done
  sleep 120
done
