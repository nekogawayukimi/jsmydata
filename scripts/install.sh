#!/usr/bin/env bash
# =============================================================================
#  JsMyData — installation automatique sur un serveur Linux, en une commande :
#
#    curl -fsSL https://raw.githubusercontent.com/nekogawayukimi/jsmydata/main/scripts/install.sh | sudo bash
#
#  Avec un nom de domaine (nginx + certificat Let's Encrypt) :
#
#    curl -fsSL https://raw.githubusercontent.com/nekogawayukimi/jsmydata/main/scripts/install.sh \
#      | sudo bash -s -- --domain db.exemple.fr --email admin@exemple.fr
#
#  Options (ou variables d'environnement JSMYDATA_*) :
#    --domain <nom>        nginx en proxy inverse + HTTPS Let's Encrypt (JSMYDATA_DOMAIN)
#    --email <adresse>     adresse pour Let's Encrypt ; vaut acceptation de ses conditions (JSMYDATA_EMAIL)
#    --port <n>            port de JsMyData (défaut 8080 ; JSMYDATA_PORT)
#    --local               écoute sur 127.0.0.1 seulement (accès par tunnel SSH)
#    --branch <nom>        branche ou tag à installer (défaut main ; JSMYDATA_BRANCH)
#    --repo <url>          dépôt Git (défaut https://github.com/nekogawayukimi/jsmydata)
#    --create-admin        crée un compte MySQL/MariaDB « jsmydata_admin » (mot de passe aléatoire)
#    --no-firewall         ne touche pas au pare-feu (ufw / firewalld)
#    --update              met à jour une installation existante (configuration conservée)
#    --uninstall [--purge] désinstalle (--purge : supprime aussi configuration et données)
#    -y, --yes             accepté pour compatibilité (le script ne pose aucune question)
#
#  Ce que fait le script :
#    1. installe les outils nécessaires (curl, git, compilateur) et Node.js 22 (binaire officiel
#       vérifié par SHA-256, dans /opt/jsmydata/node : le Node.js du système n'est pas modifié) ;
#    2. télécharge et compile JsMyData dans /opt/jsmydata/app ;
#    3. crée l'utilisateur système « jsmydata », la configuration /etc/jsmydata/jsmydata.config.json
#       (clé de chiffrement aléatoire, serveurs locaux détectés automatiquement) et les données
#       /var/lib/jsmydata ;
#    4. installe et démarre le service systemd « jsmydata » ;
#    5. avec --domain : nginx + certificat HTTPS ; ouvre le pare-feu si ufw ou firewalld est actif.
# =============================================================================
set -Eeuo pipefail

REPO="${JSMYDATA_REPO:-https://github.com/nekogawayukimi/jsmydata}"
BRANCH="${JSMYDATA_BRANCH:-main}"
DOMAIN="${JSMYDATA_DOMAIN:-}"
EMAIL="${JSMYDATA_EMAIL:-}"
PORT="${JSMYDATA_PORT:-8080}"
NODE_MAJOR="${JSMYDATA_NODE_MAJOR:-22}"
PREFIX="${JSMYDATA_PREFIX:-/opt/jsmydata}"
CONF_DIR="${JSMYDATA_CONF_DIR:-/etc/jsmydata}"
DATA_DIR="${JSMYDATA_DATA_DIR:-/var/lib/jsmydata}"
SVC_USER="jsmydata"
LOCAL_ONLY=0
CREATE_ADMIN=0
FIREWALL=1
ACTION="install"
PURGE=0

C_OK=$'\e[32m'; C_WARN=$'\e[33m'; C_ERR=$'\e[31m'; C_B=$'\e[1m'; C_0=$'\e[0m'
[ -t 1 ] || { C_OK=''; C_WARN=''; C_ERR=''; C_B=''; C_0=''; }
step() { printf '\n%s==> %s%s\n' "$C_B" "$*" "$C_0"; }
info() { printf '    %s\n' "$*"; }
ok() { printf '    %s✔%s %s\n' "$C_OK" "$C_0" "$*"; }
warn() { printf '    %s!%s %s\n' "$C_WARN" "$C_0" "$*" >&2; }
die() { printf '\n%sErreur :%s %s\n' "$C_ERR" "$C_0" "$*" >&2; exit 1; }
trap 'die "échec à la ligne $LINENO (commande : $BASH_COMMAND)"' ERR

usage() {
  cat <<'TXT'
Installation de JsMyData :
  curl -fsSL https://raw.githubusercontent.com/nekogawayukimi/jsmydata/main/scripts/install.sh | sudo bash -s -- [options]

  --domain <nom>        nginx + HTTPS Let's Encrypt
  --email <adresse>     adresse Let's Encrypt (vaut acceptation de ses conditions)
  --port <n>            port de JsMyData (8080)
  --local               écoute sur 127.0.0.1 seulement (tunnel SSH)
  --branch <nom>        branche ou tag (main)
  --repo <url>          dépôt Git
  --create-admin        crée le compte MySQL/MariaDB « jsmydata_admin »
  --no-firewall         ne modifie pas le pare-feu
  --update              met à jour (configuration conservée)
  --uninstall [--purge] désinstalle (--purge : configuration et données aussi)
TXT
  exit 0
}

# Tout le script est dans main() : avec « curl … | bash », bash lit ainsi le fichier en entier
# avant d'exécuter quoi que ce soit (une commande lisant l'entrée standard ne peut pas l'avaler).
main() {
while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --email) EMAIL="${2:-}"; shift 2 ;;
    --port) PORT="${2:-}"; shift 2 ;;
    --local) LOCAL_ONLY=1; shift ;;
    --branch) BRANCH="${2:-}"; shift 2 ;;
    --repo) REPO="${2:-}"; shift 2 ;;
    --create-admin) CREATE_ADMIN=1; shift ;;
    --no-firewall) FIREWALL=0; shift ;;
    --update) ACTION="update"; shift ;;
    --uninstall) ACTION="uninstall"; shift ;;
    --purge) PURGE=1; shift ;;
    -y|--yes) shift ;; # le script ne pose aucune question
    -h|--help) usage ;;
    *) die "option inconnue : $1 (voir --help)" ;;
  esac
done

[[ "$PORT" =~ ^[0-9]+$ ]] && [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || die "port invalide : $PORT"
if [ -n "$DOMAIN" ] && ! [[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]]; then die "nom de domaine invalide : $DOMAIN"; fi
[ "$(id -u)" -eq 0 ] || die "lancez le script en root (sudo bash)."
[ "$(uname -s)" = "Linux" ] || die "ce script s'adresse aux serveurs Linux."

NODE_DIR="$PREFIX/node"
APP_DIR="$PREFIX/app"
NODE_BIN="$NODE_DIR/bin/node"
CONF_FILE="$CONF_DIR/jsmydata.config.json"
HAS_SYSTEMD=0
[ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1 && HAS_SYSTEMD=1

# ----------------------------------------------------------------------------- gestionnaire de paquets
PKG=""
if command -v apt-get >/dev/null 2>&1; then PKG=apt
elif command -v dnf >/dev/null 2>&1; then PKG=dnf
elif command -v yum >/dev/null 2>&1; then PKG=yum
elif command -v zypper >/dev/null 2>&1; then PKG=zypper
elif command -v apk >/dev/null 2>&1; then PKG=apk
fi

pkg_install() {
  case "$PKG" in
    apt) DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "$@" >/dev/null ;;
    dnf|yum) "$PKG" install -y -q "$@" >/dev/null ;;
    zypper) zypper --non-interactive --quiet install "$@" >/dev/null ;;
    apk) apk add --no-cache -q "$@" >/dev/null ;;
    *) die "gestionnaire de paquets non reconnu : installez $* puis relancez." ;;
  esac
}

APT_UPDATED=0
pkg_refresh() {
  if [ "$PKG" = apt ] && [ "$APT_UPDATED" -eq 0 ]; then
    apt-get update -qq >/dev/null
    APT_UPDATED=1
  fi
}

# ----------------------------------------------------------------------------- désinstallation
if [ "$ACTION" = uninstall ]; then
  step "Désinstallation de JsMyData"
  if [ "$HAS_SYSTEMD" -eq 1 ]; then
    systemctl disable --now jsmydata >/dev/null 2>&1 || true
    rm -f /etc/systemd/system/jsmydata.service
    systemctl daemon-reload
  fi
  pkill -f "cli.js --config $CONF_FILE" 2>/dev/null || true
  for f in /etc/nginx/sites-enabled/jsmydata.conf /etc/nginx/sites-available/jsmydata.conf /etc/nginx/conf.d/jsmydata.conf; do
    [ -e "$f" ] && rm -f "$f" && info "supprimé : $f"
  done
  command -v nginx >/dev/null 2>&1 && nginx -t >/dev/null 2>&1 && { systemctl reload nginx 2>/dev/null || true; }
  rm -rf "$PREFIX"
  if [ "$PURGE" -eq 1 ]; then
    rm -rf "$CONF_DIR" "$DATA_DIR"
    id "$SVC_USER" >/dev/null 2>&1 && userdel "$SVC_USER" 2>/dev/null || true
    ok "configuration, données et utilisateur supprimés"
  else
    info "configuration conservée : $CONF_DIR ; données : $DATA_DIR (--purge pour les supprimer)"
  fi
  ok "JsMyData est désinstallé."
  exit 0
fi

if [ "$ACTION" = update ] && [ ! -d "$APP_DIR" ]; then die "aucune installation trouvée dans $APP_DIR."; fi

printf '%sJsMyData%s — %s\n' "$C_B" "$C_0" "$([ "$ACTION" = update ] && echo "mise à jour" || echo "installation")"
info "dépôt : $REPO ($BRANCH)"
[ -n "$DOMAIN" ] && info "domaine : $DOMAIN"

# ----------------------------------------------------------------------------- 1. outils
step "1/6 Outils système"
NEED=()
command -v curl >/dev/null 2>&1 || NEED+=(curl)
command -v git >/dev/null 2>&1 || NEED+=(git)
command -v tar >/dev/null 2>&1 || NEED+=(tar)
command -v xz >/dev/null 2>&1 || NEED+=(xz-utils)
command -v make >/dev/null 2>&1 || NEED+=(make)
command -v g++ >/dev/null 2>&1 || NEED+=(g++)
command -v python3 >/dev/null 2>&1 || NEED+=(python3)
command -v openssl >/dev/null 2>&1 || NEED+=(openssl)
[ -e /etc/ssl/certs/ca-certificates.crt ] || [ -e /etc/pki/tls/certs/ca-bundle.crt ] || NEED+=(ca-certificates)
if [ ${#NEED[@]} -gt 0 ]; then
  # Noms propres à chaque distribution.
  case "$PKG" in
    dnf|yum|zypper) NEED=("${NEED[@]/xz-utils/xz}"); NEED=("${NEED[@]/g++/gcc-c++}") ;;
    apk) NEED=("${NEED[@]/xz-utils/xz}") ;;
  esac
  info "installation : ${NEED[*]}"
  pkg_refresh
  pkg_install "${NEED[@]}"
fi
ok "outils présents"

# ----------------------------------------------------------------------------- 2. Node.js
step "2/6 Node.js $NODE_MAJOR"
case "$(uname -m)" in
  x86_64|amd64) NODE_ARCH=x64 ;;
  aarch64|arm64) NODE_ARCH=arm64 ;;
  armv7l) NODE_ARCH=armv7l ;;
  ppc64le) NODE_ARCH=ppc64le ;;
  s390x) NODE_ARCH=s390x ;;
  *) die "architecture non prise en charge : $(uname -m)" ;;
esac
LIBC=""
if [ "$PKG" = apk ] || ldd --version 2>&1 | grep -qi musl; then LIBC=musl; fi

current_major() { [ -x "$NODE_BIN" ] && "$NODE_BIN" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
SYS_NODE="$(command -v node || true)"
sys_major() { [ -n "$SYS_NODE" ] && "$SYS_NODE" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
if [ "$(current_major)" -ge "$NODE_MAJOR" ]; then
  ok "Node.js $("$NODE_BIN" -v) déjà installé ($NODE_DIR)"
elif [ "$LIBC" = musl ]; then
  # Alpine : pas de binaire officiel musl, on prend le paquet de la distribution.
  pkg_install nodejs npm
  mkdir -p "$NODE_DIR/bin"
  ln -sf "$(command -v node)" "$NODE_DIR/bin/node"
  ln -sf "$(command -v npm)" "$NODE_DIR/bin/npm"
  ok "Node.js $(node -v) (paquet Alpine)"
else
  BASE="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
  TMP="$(mktemp -d)"
  if ! curl -fsSL "$BASE/SHASUMS256.txt" -o "$TMP/SHASUMS256.txt"; then
    [ "$(sys_major)" -ge "$NODE_MAJOR" ] || die "impossible de joindre nodejs.org"
    warn "nodejs.org injoignable : utilisation de Node.js $("$SYS_NODE" -v) du système"
    mkdir -p "$NODE_DIR/bin"
    ln -sf "$SYS_NODE" "$NODE_DIR/bin/node"
    ln -sf "$(command -v npm)" "$NODE_DIR/bin/npm"
  fi
fi
if [ ! -x "$NODE_BIN" ] || [ "$(current_major)" -lt "$NODE_MAJOR" ]; then
  FILE="$(grep -oE "node-v[0-9.]+-linux-${NODE_ARCH}\.tar\.xz" "$TMP/SHASUMS256.txt" | head -1)"
  [ -n "$FILE" ] || die "aucun binaire Node.js $NODE_MAJOR pour linux-$NODE_ARCH"
  info "téléchargement de $FILE"
  curl -fsSL "$BASE/$FILE" -o "$TMP/$FILE"
  (cd "$TMP" && grep " $FILE\$" SHASUMS256.txt | sha256sum -c - >/dev/null) || die "somme SHA-256 de Node.js invalide"
  rm -rf "$NODE_DIR.new"
  mkdir -p "$NODE_DIR.new"
  tar -xJf "$TMP/$FILE" -C "$NODE_DIR.new" --strip-components=1
  rm -rf "$NODE_DIR" && mv "$NODE_DIR.new" "$NODE_DIR"
  rm -rf "$TMP"
  ok "Node.js $("$NODE_BIN" -v) installé dans $NODE_DIR (somme SHA-256 vérifiée)"
fi
export PATH="$NODE_DIR/bin:$PATH"

# ----------------------------------------------------------------------------- 3. code et compilation
step "3/6 JsMyData"
id "$SVC_USER" >/dev/null 2>&1 || {
  useradd --system --home-dir "$DATA_DIR" --no-create-home --shell /usr/sbin/nologin "$SVC_USER" 2>/dev/null \
    || adduser -S -D -H -h "$DATA_DIR" -s /sbin/nologin "$SVC_USER"
  ok "utilisateur système « $SVC_USER » créé"
}
mkdir -p "$PREFIX"
NEW="$PREFIX/app.new"
rm -rf "$NEW"
info "récupération de $BRANCH"
git clone --quiet --depth 1 --branch "$BRANCH" "$REPO" "$NEW" || die "impossible de cloner $REPO ($BRANCH)"
REV="$(git -C "$NEW" rev-parse --short HEAD)"
info "compilation (révision $REV, quelques minutes)"
(
  cd "$NEW"
  export npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false
  npm ci --include=dev --no-progress --loglevel=error >/tmp/jsmydata-npm.log 2>&1 \
    || { tail -30 /tmp/jsmydata-npm.log >&2; exit 1; }
  npm run build --silent >>/tmp/jsmydata-npm.log 2>&1 || { tail -30 /tmp/jsmydata-npm.log >&2; exit 1; }
  npm prune --omit=dev --no-progress --loglevel=error >>/tmp/jsmydata-npm.log 2>&1
  rm -rf .git apps/web/node_modules/.vite
) || die "la compilation a échoué (journal : /tmp/jsmydata-npm.log)"
[ -f "$NEW/apps/server/dist/cli.js" ] || die "compilation incomplète : apps/server/dist/cli.js absent"
# Bascule atomique : l'ancienne version reste en place jusqu'ici.
rm -rf "$PREFIX/app.old"
[ -d "$APP_DIR" ] && mv "$APP_DIR" "$PREFIX/app.old"
mv "$NEW" "$APP_DIR"
rm -rf "$PREFIX/app.old"
chown -R root:root "$PREFIX"
ok "JsMyData $REV installé dans $APP_DIR"

# ----------------------------------------------------------------------------- 4. configuration
step "4/6 Configuration"
mkdir -p "$CONF_DIR" "$DATA_DIR/sqlite" "$DATA_DIR/save" "$DATA_DIR/upload"
chown -R "$SVC_USER:$SVC_USER" "$DATA_DIR"
chmod 750 "$DATA_DIR"
LISTEN_HOST="0.0.0.0"
{ [ -n "$DOMAIN" ] || [ "$LOCAL_ONLY" -eq 1 ]; } && LISTEN_HOST="127.0.0.1"
TRUST_PROXY=false
[ -n "$DOMAIN" ] && TRUST_PROXY=true
if [ -f "$CONF_FILE" ]; then
  ok "configuration existante conservée : $CONF_FILE"
  if [ -n "$DOMAIN" ]; then
    # Passage derrière nginx : écoute locale et en-têtes X-Forwarded-* pris en compte.
    "$NODE_BIN" -e '
      const fs = require("fs"); const f = process.argv[1]; const c = JSON.parse(fs.readFileSync(f, "utf8"));
      c.listen = { ...(c.listen || {}), host: "127.0.0.1" }; c.TrustProxy = true;
      fs.writeFileSync(f, JSON.stringify(c, null, 2) + "\n");' "$CONF_FILE"
    info "écoute locale (127.0.0.1) et TrustProxy activés pour nginx"
  fi
else
  SECRET="$(openssl rand -hex 32)"
  cat >"$CONF_FILE" <<EOF
{
  "listen": { "host": "$LISTEN_HOST", "port": $PORT },
  "blowfishSecret": "$SECRET",
  "TrustProxy": $TRUST_PROXY,
  "DefaultLang": "auto",
  "SqliteDir": "$DATA_DIR/sqlite",
  "SaveDir": "$DATA_DIR/save",
  "UploadDir": "$DATA_DIR/upload",
  "ConfigStorage": "$DATA_DIR/storage.json",
  "Servers": []
}
EOF
  ok "configuration créée : $CONF_FILE"
  info "« Servers » vide : les serveurs MySQL/MariaDB et PostgreSQL locaux sont détectés au démarrage."
fi
chown root:"$SVC_USER" "$CONF_DIR" "$CONF_FILE"
chmod 750 "$CONF_DIR"
chmod 640 "$CONF_FILE"

# Compte d'administration MySQL / MariaDB (optionnel).
ADMIN_PASS=""
if [ "$CREATE_ADMIN" -eq 1 ]; then
  MYSQL_CLI="$(command -v mariadb || command -v mysql || true)"
  if [ -n "$MYSQL_CLI" ] && "$MYSQL_CLI" -uroot -e 'SELECT 1' >/dev/null 2>&1; then
    ADMIN_PASS="$(openssl rand -base64 24 | tr -d '/+=' | head -c 24)"
    "$MYSQL_CLI" -uroot <<SQL
CREATE USER IF NOT EXISTS 'jsmydata_admin'@'localhost' IDENTIFIED BY '$ADMIN_PASS';
CREATE USER IF NOT EXISTS 'jsmydata_admin'@'127.0.0.1' IDENTIFIED BY '$ADMIN_PASS';
ALTER USER 'jsmydata_admin'@'localhost' IDENTIFIED BY '$ADMIN_PASS';
ALTER USER 'jsmydata_admin'@'127.0.0.1' IDENTIFIED BY '$ADMIN_PASS';
GRANT ALL PRIVILEGES ON *.* TO 'jsmydata_admin'@'localhost' WITH GRANT OPTION;
GRANT ALL PRIVILEGES ON *.* TO 'jsmydata_admin'@'127.0.0.1' WITH GRANT OPTION;
FLUSH PRIVILEGES;
SQL
    ok "compte MySQL/MariaDB « jsmydata_admin » créé"
  else
    warn "--create-admin : aucun serveur MySQL/MariaDB accessible en root local, compte non créé"
  fi
fi

# ----------------------------------------------------------------------------- 5. service
step "5/6 Service"
EXEC="$NODE_BIN $APP_DIR/apps/server/dist/cli.js --config $CONF_FILE"
if [ "$HAS_SYSTEMD" -eq 1 ]; then
  cat >/etc/systemd/system/jsmydata.service <<EOF
[Unit]
Description=JsMyData — administration web de MySQL, MariaDB, PostgreSQL et SQLite
Documentation=https://github.com/nekogawayukimi/jsmydata
After=network-online.target mysql.service mariadb.service postgresql.service
Wants=network-online.target

[Service]
Type=simple
User=$SVC_USER
Group=$SVC_USER
WorkingDirectory=$DATA_DIR
Environment=NODE_ENV=production
Environment=HOME=$DATA_DIR
ExecStart=$EXEC
Restart=on-failure
RestartSec=3
# Durcissement
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
ReadWritePaths=$DATA_DIR
ReadOnlyPaths=$CONF_DIR

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable jsmydata >/dev/null 2>&1
  systemctl restart jsmydata
  ok "service systemd « jsmydata » démarré"
else
  warn "systemd absent : démarrez JsMyData vous-même, par exemple :"
  info "  su -s /bin/sh $SVC_USER -c 'HOME=$DATA_DIR NODE_ENV=production $EXEC'"
  if [ "${JSMYDATA_START_NOSYSTEMD:-1}" = 1 ]; then
    pkill -f "cli.js --config $CONF_FILE" 2>/dev/null && sleep 1 || true
    su -s /bin/sh "$SVC_USER" -c "cd $DATA_DIR && HOME=$DATA_DIR NODE_ENV=production nohup $EXEC >$DATA_DIR/jsmydata.log 2>&1 &" || true
    info "lancé en arrière-plan (journal : $DATA_DIR/jsmydata.log)"
  fi
fi

# Attente du démarrage.
REAL_PORT="$("$NODE_BIN" -e "try{const c=require('$CONF_FILE');process.stdout.write(String((c.listen&&c.listen.port)||8080))}catch{process.stdout.write('$PORT')}")"
HEALTH="http://127.0.0.1:$REAL_PORT/api/v1/health"
for _ in $(seq 1 40); do
  curl -fsS -m 2 "$HEALTH" >/dev/null 2>&1 && break
  sleep 0.5
done
if curl -fsS -m 2 "$HEALTH" >/dev/null 2>&1; then
  ok "JsMyData répond sur le port $REAL_PORT"
else
  [ "$HAS_SYSTEMD" -eq 1 ] && journalctl -u jsmydata -n 30 --no-pager >&2 || true
  die "JsMyData ne répond pas sur $HEALTH"
fi

# ----------------------------------------------------------------------------- 6. accès (nginx, HTTPS, pare-feu)
step "6/6 Accès"
if [ -n "$DOMAIN" ]; then
  command -v nginx >/dev/null 2>&1 || { pkg_refresh; pkg_install nginx; }
  if [ -d /etc/nginx/sites-available ]; then
    SITE=/etc/nginx/sites-available/jsmydata.conf
    LINK=/etc/nginx/sites-enabled/jsmydata.conf
  else
    SITE=/etc/nginx/conf.d/jsmydata.conf
    LINK=""
  fi
  LISTEN6="    listen [::]:80;"
  [ -s /proc/net/if_inet6 ] || LISTEN6="    # IPv6 indisponible sur ce serveur"
  if [ ! -f "$SITE" ] || [ "$ACTION" = install ] || ! grep -q "server_name $DOMAIN;" "$SITE"; then
    cat >"$SITE" <<EOF
# JsMyData — proxy inverse (généré par scripts/install.sh)
server {
    listen 80;
$LISTEN6
    server_name $DOMAIN;

    # Imports SQL volumineux
    client_max_body_size 512m;

    location / {
        proxy_pass http://127.0.0.1:$REAL_PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        # Suivi des exports et imports (flux d'événements)
        proxy_buffering off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
EOF
    [ -n "$LINK" ] && ln -sf "$SITE" "$LINK"
  fi
  nginx -t >/dev/null 2>&1 || { nginx -t; die "configuration nginx invalide"; }
  if [ "$HAS_SYSTEMD" -eq 1 ]; then systemctl enable --now nginx >/dev/null 2>&1; systemctl reload nginx; else nginx -s reload 2>/dev/null || nginx; fi
  ok "nginx : http://$DOMAIN → 127.0.0.1:$REAL_PORT"
  if [ -n "$EMAIL" ]; then
    if ! command -v certbot >/dev/null 2>&1; then
      pkg_refresh
      case "$PKG" in
        apt) pkg_install certbot python3-certbot-nginx ;;
        dnf|yum) pkg_install certbot python3-certbot-nginx || { pkg_install epel-release && pkg_install certbot python3-certbot-nginx; } ;;
        *) pkg_install certbot ;;
      esac
    fi
    if certbot --nginx -n --agree-tos -m "$EMAIL" -d "$DOMAIN" --redirect >/tmp/jsmydata-certbot.log 2>&1; then
      ok "certificat HTTPS installé, HTTP redirigé vers HTTPS"
      SCHEME=https
    else
      warn "certificat non obtenu (le domaine pointe-t-il vers ce serveur ?) — journal : /tmp/jsmydata-certbot.log"
      SCHEME=http
    fi
  else
    warn "sans --email, pas de certificat HTTPS : relancez avec --email pour l'obtenir."
    SCHEME=http
  fi
  URL="$SCHEME://$DOMAIN/"
  OPEN_PORTS="80 443"
elif [ "$LOCAL_ONLY" -eq 1 ]; then
  URL="http://127.0.0.1:$REAL_PORT/ (tunnel : ssh -L $REAL_PORT:127.0.0.1:$REAL_PORT <serveur>)"
  OPEN_PORTS=""
else
  IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
  URL="http://${IP:-<adresse-du-serveur>}:$REAL_PORT/"
  OPEN_PORTS="$REAL_PORT"
  warn "accès en HTTP non chiffré : préférez --domain <nom> --email <adresse> pour le HTTPS."
fi

if [ "$FIREWALL" -eq 1 ] && [ -n "$OPEN_PORTS" ]; then
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
    for p in $OPEN_PORTS; do ufw allow "$p/tcp" >/dev/null; done
    ok "pare-feu ufw : ports $OPEN_PORTS ouverts"
  elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    for p in $OPEN_PORTS; do firewall-cmd --quiet --permanent --add-port="$p/tcp"; done
    firewall-cmd --quiet --reload
    ok "firewalld : ports $OPEN_PORTS ouverts"
  fi
fi

# ----------------------------------------------------------------------------- résumé
DETECTED="$(curl -fsS -m 3 "http://127.0.0.1:$REAL_PORT/api/v1/servers" 2>/dev/null \
  | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);console.log(j.servers.map(x=>"      - "+x.verbose+" ("+x.engine+")").join("\n")||"      (aucun)")}catch{console.log("      ?")}})' || true)"

printf '\n%s%sJsMyData est prêt.%s\n\n' "$C_B" "$C_OK" "$C_0"
printf '  Adresse        : %s\n' "$URL"
printf '  Serveurs       :\n%s\n' "$DETECTED"
if [ -n "$ADMIN_PASS" ]; then
  printf '  Compte MySQL   : jsmydata_admin / %s   (notez-le : il n%sest affiché qu%sune fois)\n' "$ADMIN_PASS" "'" "'"
fi
printf '  Configuration  : %s\n' "$CONF_FILE"
printf '  Données        : %s\n' "$DATA_DIR"
if [ "$HAS_SYSTEMD" -eq 1 ]; then
  printf '  Service        : systemctl status jsmydata · journalctl -u jsmydata -f\n'
fi
if [[ "$REPO" =~ ^https://github\.com/([^/]+/[^/.]+) ]]; then
  RAW="https://raw.githubusercontent.com/${BASH_REMATCH[1]}/$BRANCH/scripts/install.sh"
  printf '  Mise à jour    : curl -fsSL %s | sudo bash -s -- --update\n' "$RAW"
else
  printf '  Mise à jour    : %s --update --repo %s --branch %s\n' "$APP_DIR/scripts/install.sh" "$REPO" "$BRANCH"
fi
printf '\n  Connectez-vous avec un compte MySQL/MariaDB ou PostgreSQL existant.\n'
if [ -z "$ADMIN_PASS" ] && { command -v mariadb >/dev/null 2>&1 || command -v mysql >/dev/null 2>&1; }; then
  printf '  Sous Debian/Ubuntu, root MySQL n%sa souvent pas de mot de passe (authentification par socket) :\n' "'"
  printf '  relancez avec --create-admin pour créer un compte d%sadministration utilisable dans JsMyData.\n' "'"
fi
printf '\n'
}

main "$@" </dev/null
