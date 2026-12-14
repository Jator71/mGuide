#!/bin/sh

# Default: run the web admin on $PORT (7171). It schedules guide builds itself
# and serves the XMLTV files. Set ADMIN=false to use the original loop that
# runs the command-line tool every SLEEP_TIME seconds.
if [ "${ADMIN:-true}" != "false" ]; then
    exec bun dist/server.js
fi

SLEEP_TIME=${SLEEP_TIME:-21600}

while true; do
    DATE=$(date)
    echo "Starting zap2xml at: $DATE"
    bun dist/index.js "$@"
    EXIT_CODE=$?
    echo "Application exited with code: $EXIT_CODE"
    echo "Last run time: $DATE"
    echo "Will run in $((SLEEP_TIME / 60)) minutes"
    sleep "$SLEEP_TIME"
done
