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

# The same script is installed twice: as npprobe (records the bytes) and as
# nppdfprobe (reports the page count of a rendered PDF). Branching on the name
# keeps the mode in the device URI, where cupsd can see it, instead of relying on
# the daemon inheriting an environment variable from the test.
case "$(basename "$0")" in
    *pdf*) default_mode=pdf ;;
    *) default_mode=record ;;
esac
mode="${NP_PROBE_MODE:-$default_mode}"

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
    # Whether the document arrived as a file or on stdin says which filter chain
    # ran, which is the difference between a RAW job and a rendered one.
    if [ -n "${6:-}" ] && [ -f "${6:-}" ]; then
        echo "document=file"
    else
        echo "document=stdin"
    fi
    env | grep '^CUPS_' | sort
} >>"$destination.options" 2>/dev/null || true

job_file="${6:-}"
if [ -n "$job_file" ] && [ -f "$job_file" ]; then
    input="$job_file"
else
    # A filtered job (PDF, raster, PostScript) arrives on standard input, not as
    # the sixth argument. Ignoring that made every filtered job end with
    # "job file not readable", which is why the suite could only test RAW jobs.
    input=$(mktemp)
    cat >"$input"
fi

case "$mode" in
    pdf)
        # Report what reached the device instead of keeping the bytes: a PDF laid
        # out with number-up has fewer pages than the one that was sent, and a
        # document that went through pdftoraster is not a PDF any more.
        {
            echo "--- document ---"
            if head -c 4 "$input" | grep -q '%PDF'; then
                echo "format=pdf"
            elif head -c 5 "$input" | grep -q '%!PS'; then
                echo "format=postscript"
            else
                echo "format=other"
            fi
            echo "bytes=$(wc -c <"$input")"
        } >>"$destination.options" 2>/dev/null || true
        ;;
    *)
        cat "$input" >>"$destination" || exit 1
        ;;
esac

[ "$input" = "$job_file" ] || rm -f "$input"
exit 0
