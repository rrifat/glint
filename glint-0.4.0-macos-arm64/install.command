#!/bin/bash
set -eu
cd -- "$(dirname -- "$0")"
printf "Paste Glint extension ID from Helium (Glint > Sync on this Mac): "
IFS= read -r glint_extension_id
./glint-sync --install "$glint_extension_id"
printf "Press Enter to close."
IFS= read -r glint_done
