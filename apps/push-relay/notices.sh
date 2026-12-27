#!/bin/sh
# The licence and notice texts of every crate in the relay's binary, for its image. Run it next to Cargo.lock,
# after a build (the sources are then in cargo's registry). Which licences are allowed: deny.toml.
set -eu
registry=${CARGO_HOME:-$HOME/.cargo}/registry/src
cargo tree --locked --edges normal --prefix none --format '{p}|{l}' | sed 's/ (\*)$//' | sort -u |
  while IFS='|' read -r crate license; do
    name=${crate%% *} version=${crate#* v} version=${version%% *}
    [ "$name" = plimail-push-relay ] && continue
    dir=$(find "$registry" -mindepth 2 -maxdepth 2 -name "$name-$version" | head -n 1)
    [ -n "$dir" ] || { echo "no source for $name $version" >&2; exit 1; }
    printf '================ %s %s (%s)\n' "$name" "$version" "$license"
    printf 'https://crates.io/crates/%s/%s\n\n' "$name" "$version"
    find "$dir" -maxdepth 1 -type f \( -iname 'LICEN[SC]E*' -o -iname 'COPYING*' -o -iname 'NOTICE*' \) | sort |
      while read -r file; do cat "$file"; echo; done
  done
