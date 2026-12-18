#!/bin/bash
# Big studies last: wait until the normal state-study line is empty (nothing queued or running for 10 minutes),
# then stop one normal builder to free memory and build + queue the oversized studies (full-window packages).
# research._claim then sends them one at a time, each alone on SubQ.
cd /opt/mybiggis
DB="$(grep ^DATABASE_URL .env | cut -d= -f2- | sed 's/+psycopg2//')"
quiet=0
while [ $quiet -lt 10 ]; do
  n=$(psql "$DB" -Atc "select count(*) from research_requests where job->>'kind'='state_study' and status in ('queued','running') and coalesce(job->>'solo','')=''")
  [ "$n" = "0" ] && quiet=$((quiet+1)) || quiet=0
  echo "$(date +%T) normal studies in line: $n (quiet $quiet/10)"
  sleep 60
done
systemctl stop vbg-queue-c
systemctl restart vbg-state-runner   # nothing in flight now: load the solo admission rules
sudo -u www-data bash -c "set -a; . ./.env; set +a; export SUBQ_STATE_BUDGET= SUBQ_STATE_BUDGET_MAX= FLASK_APP=app RESEARCH_DISPATCHER=0 PYTHONUNBUFFERED=1; venv/bin/flask queue-state-studies ALL --solo"
