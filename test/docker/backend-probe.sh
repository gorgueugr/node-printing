#!/bin/sh
#
# Minimal CUPS backend used by the end to end test.
#
# CUPS calls a backend as:  backend <job-id> <user> <title> <copies> <options> <job-file>
# and exports the device URI in DEVICE_URI. This backend appends the document
# it receives to the path taken from that URI, so the test can compare the bytes
# that reached the spooler with the bytes that were sent.
#
# It is installed as /usr/lib/cups/backend/npprobe (root owned, mode 755) by
# test/docker/e2e-cups.sh.

set -eu

uri="${DEVICE_URI:-}"
destination="${uri#*:}"

if [ -z "$destination" ] || [ "$destination" = "$uri" ]; then
    echo "ERROR: no destination in DEVICE_URI ($uri)" >&2
    exit 2
fi

job_file="${6:-}"
if [ -z "$job_file" ] || [ ! -f "$job_file" ]; then
    echo "ERROR: job file not readable ($job_file)" >&2
    exit 2
fi

# STATE: + is how a backend tells CUPS that everything is fine.
echo "STATE: +none"

# The attributes CUPS resolved for the job (copies, sides, media, ...) are
# exported to the backend in CUPS_* variables and in the argument list. They are
# recorded next to the document so the test can prove that the per job options
# sent by the library reached the backend.
{
    echo "--- job ---"
    echo "arg_copies=${4:-}"
    # CUPS passes the resolved job options as the fifth argument,
    # space separated key=value pairs.
    echo "arg_options=${5:-}"
    env | grep '^CUPS_' | sort
} >>"$destination.options" 2>/dev/null || true

cat "$job_file" >>"$destination" || exit 1
exit 0
