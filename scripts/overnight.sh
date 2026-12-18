#!/bin/bash
# Overnight supervisor for the all-states run. Every 3 minutes it makes sure each worker is alive and starts any
# that died (with the same command), re-runs ingestion while state data is still missing (ingest is resumable and
# skips finished datasets), and keeps narration going (national first, then state studies as they complete).
# Writes an hourly summary to data/overnight.log. It never stops a running worker.
cd /opt/mybiggis
LOG=data/overnight.log
DB="$(grep ^DATABASE_URL .env | cut -d= -f2- | sed 's/+psycopg2//')"
RUN=(systemd-run --uid=www-data --gid=www-data --working-directory=/opt/mybiggis
     -p EnvironmentFile=/opt/mybiggis/.env -E FLASK_APP=app -E PYTHONUNBUFFERED=1)
FLASK=/opt/mybiggis/venv/bin/flask

ensure() {   # ensure <unit> <extra systemd-run args...> -- <command...>
  local unit=$1; shift
  systemctl is-active -q "$unit" && return
  systemctl reset-failed "$unit" 2>/dev/null
  local extra=() ; while [ "$1" != "--" ]; do extra+=("$1"); shift; done; shift
  echo "$(date -u +%FT%TZ) starting $unit" >> $LOG
  "${RUN[@]}" --unit "$unit" "${extra[@]}" "$@" >/dev/null 2>&1
}

missing_data() {   # number of state datasets not yet complete
  psql "$DB" -Atc "select count(*) from state_evidence where status <> 'complete'" 2>/dev/null || echo 1
}

last_summary=0
while true; do
  ensure vbg-state-runner -E RESEARCH_DISPATCHER=0 -p Restart=on-failure -- $FLASK run-state-studies
  # the rolling queue and screenshot watcher run as root like before (they call flask/playwright themselves)
  systemctl is-active -q vbg-auto-queue || { systemctl reset-failed vbg-auto-queue 2>/dev/null;
    echo "$(date -u +%FT%TZ) starting vbg-auto-queue" >> $LOG;
    systemd-run --unit vbg-auto-queue --working-directory=/opt/mybiggis -p MemoryMax=3500M /opt/mybiggis/scripts/auto_queue.sh >/dev/null 2>&1; }
  systemctl is-active -q vbg-story-shots || { systemctl reset-failed vbg-story-shots 2>/dev/null;
    echo "$(date -u +%FT%TZ) starting vbg-story-shots" >> $LOG;
    systemd-run --unit vbg-story-shots --working-directory=/opt/mybiggis /opt/mybiggis/scripts/story_watch.sh >/dev/null 2>&1; }
  if [ "$(missing_data)" != "0" ] && ! systemctl is-active -q vbg-ingest && ! systemctl is-active -q vbg-ingest-2 \
     && ! systemctl is-active -q vbg-ingest-3; then
    ensure vbg-ingest -E RESEARCH_DISPATCHER=0 -E GEOAMCAN_RPM=1500 -- \
      $FLASK ingest --queues export,dedicated --export-workers 2 --dedicated-workers 4
  fi
  ensure vbg-narrate -E RESEARCH_DISPATCHER=0 -- /bin/bash -c \
    "while true; do $FLASK narrate --national --states --revoice; $FLASK narrate --national; $FLASK narrate --states; sleep 600; done"

  now=$(date +%s)
  if [ $((now - last_summary)) -ge 3600 ]; then
    last_summary=$now
    {
      echo "== $(date -u +%FT%TZ)"
      psql "$DB" -Atc "select 'studies: ' || string_agg(status || ' ' || n, ', ') from (select status, count(*) n from research_requests where job->>'kind'='state_study' group by 1) t"
      psql "$DB" -Atc "select 'states with completed studies: ' || count(distinct state) from state_studies where status='completed'"
      psql "$DB" -Atc "select 'datasets still downloading: ' || count(*) from state_evidence where status <> 'complete'"
      echo "SubQ 429s so far: $(grep -c '\"status\": 429' data/subq-events.ndjson)"
      echo "voice-overs: $(ls data/narration/*.mp3 2>/dev/null | wc -l)"
      free -m | awk '/Mem/{print "memory used MB: " $3 " of " $2} /Swap/{print "swap used MB: " $3}'
    } >> $LOG
  fi
  sleep 180
done
