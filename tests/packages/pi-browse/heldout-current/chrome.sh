#!/bin/sh
# The parent gives Chrome a private network, scratch home and profile.
exec google-chrome "$@" --disable-breakpad --disable-crash-reporter --disable-component-update --disable-sync --no-pings
