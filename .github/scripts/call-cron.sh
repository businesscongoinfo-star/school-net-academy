#!/usr/bin/env bash
# Appelle une tâche planifiée protégée de l'application (GET /api/cron/<tâche>).
#
# Usage : call-cron.sh <tâche>            ex. call-cron.sh mail
# Variables d'environnement :
#   CRON_SECRET  secret partagé (même valeur que ATTENDANCE_CRON_SECRET dans Render)
#   BASE_URL     URL publique de l'application (sans barre finale)
#
# Un code 401 (secret refusé) arrête tout de suite. Les autres échecs (réseau,
# réveil du service Render, 503 temporaire) sont retentés trois fois.
set -u

task="${1:?Nom de la tâche requis}"
url="${BASE_URL:?BASE_URL absent}/api/cron/${task}"

if [ -z "${CRON_SECRET:-}" ]; then
  echo "::error::Le secret ATTENDANCE_CRON_SECRET est absent."
  exit 1
fi

code="000"
for attempt in 1 2 3; do
  code=$(curl -sS -o /tmp/cron-"${task}".json -w '%{http_code}' \
    --max-time 150 \
    -H "Authorization: Bearer ${CRON_SECRET}" \
    "$url" || echo "000")
  echo "[${task}] tentative ${attempt} : HTTP ${code}"
  if [ "$code" = "200" ]; then
    cat /tmp/cron-"${task}".json; echo
    exit 0
  fi
  if [ "$code" = "401" ]; then
    echo "::error::[${task}] Secret refusé (401) : vérifiez ATTENDANCE_CRON_SECRET."
    exit 1
  fi
  sleep 30
done
echo "::error::[${task}] non confirmée après 3 tentatives (dernier code : ${code})."
exit 1
