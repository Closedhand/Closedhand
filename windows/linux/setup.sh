# Run once in the small Linux the Windows app keeps for Closedhand: Docker's
# engine (not Docker Desktop), Closedhand's settings and its secrets. $1 is the
# port the dashboard answers on. Run again, it changes nothing that is there.
set -e
# This Linux sees nothing of the PC: no drives and no Windows programs.
printf '[automount]\nenabled=false\n[interop]\nenabled=false\nappendWindowsPath=false\n' > /etc/wsl.conf
apk add --no-cache -q docker docker-cli-compose curl openssl
cd /closedhand
mkdir -p secrets; chmod 700 secrets
[ -s version ] || { sh closedhand.sh fetch && sh closedhand.sh place; }
if [ ! -f .env ]; then
  cp .env.example .env
  # The last line for a name is the one Docker takes.
  printf '\nCLOSEDHAND_ON_WINDOWS=1\nCLOSEDHAND_WINDOWS_APP=1\nCLOSEDHAND_AUTO_UPDATE=1\nWEBAPP_PORT=%s\nBASE_URL=http://localhost:%s\n' "$1" "$1" >> .env
fi
# One that exists is never made again: the database password must keep
# matching the data, and the encryption key opens every sign-in stored.
for n in postgres_password ws_auth_secret sandbox_token cookie_secret; do
  [ -s secrets/$n ] || openssl rand -hex 24 | tr -d '\n' > secrets/$n
done
[ -s secrets/token_encryption_key ] || openssl rand -base64 32 | tr -d '\n' > secrets/token_encryption_key
