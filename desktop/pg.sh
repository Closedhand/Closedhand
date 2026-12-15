#!/bin/sh
# Builds a relocatable Postgres 16 + pgvector into $PREFIX for the app bundle.
# No readline, ICU, OpenSSL or zlib: the server only ever talks to the two
# processes beside it over localhost, and every outside library would be one
# more thing to ship and sign.
#
# Both sources are fixed and checked: the Postgres tarball against the
# SHA-256 postgresql.org publishes beside it, and pgvector at a release tag
# whose commit must be the one named here (a tag can be moved; a commit
# cannot). A new version needs both lines changed together.
set -e
PG_VERSION="16.15"
PG_SHA256=c1575341fa7bd40f5274ea465b34390f4dc64cdd0770af327005caaeb9f6b7ed
PGVECTOR_TAG=v0.8.7
PGVECTOR_COMMIT=f37c13f68b57d2c3472b2214fbcff699d6d34876
PREFIX="${PREFIX:?set PREFIX}"
WORK="$(mktemp -d)"
export MACOSX_DEPLOYMENT_TARGET=14.0
cd "$WORK"
curl -sfLO "https://ftp.postgresql.org/pub/source/v$PG_VERSION/postgresql-$PG_VERSION.tar.bz2"
printf '%s  %s\n' "$PG_SHA256" "postgresql-$PG_VERSION.tar.bz2" | shasum -a 256 -c -
tar xjf "postgresql-$PG_VERSION.tar.bz2"
git -c advice.detachedHead=false clone -q --depth 1 --branch "$PGVECTOR_TAG" https://github.com/pgvector/pgvector.git
[ "$(git -C pgvector rev-parse HEAD)" = "$PGVECTOR_COMMIT" ] || { echo "pgvector $PGVECTOR_TAG is not the commit it should be"; exit 1; }
cd "postgresql-$PG_VERSION"
./configure --prefix="$PREFIX" --without-readline --without-icu --without-openssl --without-zlib --disable-nls --disable-debug >/dev/null
make -j"$(sysctl -n hw.ncpu)" -s >/dev/null
make -s install >/dev/null
# Close-spelling matches for File Search's names (migrations/079).
make -s -C contrib/pg_trgm install >/dev/null
cd ../pgvector
make -s PG_CONFIG="$PREFIX/bin/pg_config" >/dev/null
make -s install PG_CONFIG="$PREFIX/bin/pg_config" >/dev/null
cd "$PREFIX"
rm -rf include share/doc share/man
find bin -type f ! \( -name postgres -o -name initdb -o -name pg_ctl -o -name pg_isready -o -name psql -o -name pg_dump -o -name pg_restore -o -name pg_config \) -delete
# Executables find libpq beside themselves, wherever the bundle ends up.
for b in bin/*; do
  for lib in $(otool -L "$b" | awk -v p="$PREFIX/lib" 'index($1,p)==1 {print $1}'); do
    install_name_tool -change "$lib" "@executable_path/../lib/$(basename "$lib")" "$b" 2>/dev/null || true
  done
done
for d in lib/*.dylib; do install_name_tool -id "@rpath/$(basename "$d")" "$d" 2>/dev/null || true; done
rm -rf "$WORK"
echo "Postgres $PG_VERSION + pgvector in $PREFIX"
