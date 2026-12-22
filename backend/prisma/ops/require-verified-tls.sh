# shellcheck shell=bash
# Sourced, not run: restore-drill.sh and ../roles/verify-patient-scope-deploy.sh (#398).
#
# libpq (psql, pg_dump, pg_restore, pg_dumpall, vacuumdb) does not verify the server by
# default. These functions refuse, before anything connects, a target that is not this
# machine unless libpq is told to verify it:
#
#   PGSSLMODE=verify-full  PGSSLROOTCERT=<readable PEM CA bundle>
#
# "This machine" is exactly localhost, 127.0.0.1, ::1 or a Unix socket directory (/...).
# Anything else, a host list included, counts as remote. A tunnel or a published port on
# loopback looks local: it is the operator's to know where it leads.
# Messages name the setting, never a value: a value can hold a password.

tls_refuse() { echo "REFUSED before connecting: $*" >&2; exit 1; }

# One host value, as libpq receives it.
tls_is_local_host() {
  case "$1" in
    *[,%[:space:]]*) return 1 ;;
    /* | 127.0.0.1 | ::1 | [Ll][Oo][Cc][Aa][Ll][Hh][Oo][Ss][Tt]) return 0 ;;
  esac
  return 1
}

# A service file can set the host and sslmode, and wins over the PG* variables.
tls_refuse_service() {
  [ -z "${PGSERVICE+set}" ] || tls_refuse "PGSERVICE is set: a service file can redirect the connection or weaken its TLS. Unset it."
}

tls_require_verified() { # setting that names the remote target
  [ "${PGSSLMODE:-}" = verify-full ] \
    || tls_refuse "$1 is not loopback or a Unix socket, so the server must be verified: export PGSSLMODE=verify-full and PGSSLROOTCERT=<PEM CA bundle>."
  # `system` would make libpq trust every public CA instead of a file.
  [ "${PGSSLROOTCERT:-}" != system ] && [ -f "${PGSSLROOTCERT:-}" ] && [ -r "${PGSSLROOTCERT:-}" ] \
    || tls_refuse "$1 is not loopback or a Unix socket: PGSSLROOTCERT must name a readable PEM CA bundle."
  # With a Kerberos ticket libpq would otherwise try GSS encryption first, and then ignore sslmode.
  export PGGSSENCMODE=disable
}

# A host passed with -h. PGHOSTADDR, if set, is where libpq really connects.
tls_require_host() { # setting value
  tls_refuse_service
  tls_is_local_host "$2" || tls_require_verified "$1"
  [ -z "${PGHOSTADDR:-}" ] || tls_is_local_host "$PGHOSTADDR" || tls_require_verified PGHOSTADDR
}

# A postgresql:// URL, split where libpq splits it (fe-connect.c, conninfo_uri_parse_options).
# URL parameters win over the PG* variables, so a remote URL may carry no TLS parameter.
tls_require_url() { # setting value
  local name=$1 url=$2 rest hosts host query='' param key value remote='' tls=''
  local one='(\[[^]]*\]|[^]:,[]*)(:[0-9]*)?'
  tls_refuse_service
  case "$url" in
    *[[:space:]]*) tls_refuse "$name contains white space (percent-encode it)." ;;
    postgresql://* | postgres://*) ;;
    *) tls_refuse "$name must be a postgresql:// URL (a keyword/value string or a bare database name is not accepted)." ;;
  esac
  rest=${url#*://}
  # The user info ends at the first @, if that comes before the first /.
  case "${rest%%/*}" in *@*) rest=${rest#*@} ;; esac
  case "$rest" in *\?*) query=${rest#*\?} ;; esac
  hosts=${rest%%[/?]*}
  case "${rest%%\?*}" in *@*) tls_refuse "$name is malformed (percent-encode special characters in the password)." ;; esac
  [[ "$hosts" =~ ^$one(,$one)*$ ]] || tls_refuse "$name is malformed (percent-encode special characters in the password)."

  case "$hosts" in
    *,*) host=$hosts ;;
    \[*) host=${hosts#\[}; host=${host%%\]*} ;;
    *) host=${hosts%%:*} ;;
  esac
  # No host in the URL: libpq uses PGHOST, else the local socket.
  [ -n "$host" ] || host=${PGHOST:-/}
  tls_is_local_host "${host//%2[Ff]//}" || remote=1
  [ -z "${PGHOSTADDR:-}" ] || tls_is_local_host "$PGHOSTADDR" || remote=1

  while [ -n "$query" ]; do
    param=${query%%&*}
    case "$query" in *\&*) query=${query#*&} ;; *) query='' ;; esac
    key=${param%%=*}; value=${param#*=}
    case "$key" in
      # libpq decodes names too: %68ost is host.
      '' | *[!a-z_]*) tls_refuse "$name has a parameter whose name is not plain lower-case letters." ;;
      service | servicefile) tls_refuse "$name must not carry $key: a service file can redirect the connection or weaken its TLS." ;;
      # Every one must be local, whichever of a repeated parameter libpq would use.
      host | hostaddr) [ -z "$value" ] || tls_is_local_host "${value//%2[Ff]//}" || remote=1 ;;
      ssl* | requiressl | gssencmode) tls="$tls $key" ;;
    esac
  done

  [ -n "$remote" ] || return 0
  [ -z "$tls" ] || tls_refuse "$name must not carry TLS parameters ($(echo $tls)): they override PGSSLMODE and PGSSLROOTCERT. Set those instead."
  tls_require_verified "$name"
}
