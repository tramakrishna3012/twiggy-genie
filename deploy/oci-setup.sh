#!/usr/bin/env bash
# Twiggy Genie: one-shot setup for an Oracle Cloud (OCI) VM.
# Supports Ubuntu 22.04/24.04 and Oracle Linux 8/9 (x86_64 or Ampere arm64).
#
# Installs Docker Engine + Compose, opens 80/443 in the host firewall, writes .env, and starts the app
# behind Caddy (automatic HTTPS) so Claude Desktop, Cursor and MCP Inspector can use https://<domain>/mcp.
#
# Usage, from a clone of the repo on the VM:
#   DOMAIN=genie.example.com OPENROUTER_API_KEY=sk-or-... bash deploy/oci-setup.sh
#   bash deploy/oci-setup.sh                 # no DOMAIN: uses <public-ip>.sslip.io (needs no DNS setup)
#   HTTPS=0 bash deploy/oci-setup.sh         # plain HTTP on :3000, no Caddy
#
# Before running: in the OCI console, add ingress rules for TCP 80 and 443 (and UDP 443 for HTTP/3) to the
# subnet's Security List or the instance's NSG. Host firewall rules alone are not enough on OCI.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HTTPS="${HTTPS:-1}"

log() { printf '\033[1;32m[twiggy]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[twiggy]\033[0m %s\n' "$*" >&2; }
die() { printf '\033[1;31m[twiggy]\033[0m %s\n' "$*" >&2; exit 1; }

if [[ $EUID -eq 0 ]]; then SUDO=""; else SUDO="sudo"; fi
[[ -r /etc/os-release ]] || die "Cannot detect the OS (/etc/os-release missing)."
# shellcheck disable=SC1091
. /etc/os-release

# ---------------------------------------------------------------------------------------------------
# 1. Docker Engine + Compose plugin
# ---------------------------------------------------------------------------------------------------
install_docker_apt() {
  local distro="$1"
  $SUDO apt-get update -y
  $SUDO apt-get install -y ca-certificates curl git
  $SUDO install -m 0755 -d /etc/apt/keyrings
  $SUDO curl -fsSL "https://download.docker.com/linux/${distro}/gpg" -o /etc/apt/keyrings/docker.asc
  $SUDO chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/${distro} ${UBUNTU_CODENAME:-$VERSION_CODENAME} stable" \
    | $SUDO tee /etc/apt/sources.list.d/docker.list >/dev/null
  $SUDO apt-get update -y
  $SUDO apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
}

install_docker_dnf() {
  $SUDO dnf install -y dnf-plugins-core curl git
  # Docker publishes no Oracle Linux repo; the CentOS/RHEL repo is the supported route for OL 8/9.
  $SUDO dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo
  # --allowerasing replaces podman/runc/buildah that ship with some OL images.
  $SUDO dnf install -y --allowerasing docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
}

if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  log "Docker $(docker --version | awk '{print $3}' | tr -d ,) with Compose already installed."
else
  log "Installing Docker Engine + Compose for ${PRETTY_NAME}..."
  case "$ID" in
    ubuntu | debian) install_docker_apt "$ID" ;;
    ol | rhel | centos | rocky | almalinux) install_docker_dnf ;;
    *) die "Unsupported OS '${ID}'. Use Ubuntu 22.04/24.04 or Oracle Linux 8/9." ;;
  esac
fi
$SUDO systemctl enable --now docker
if [[ -n "$SUDO" ]] && ! id -nG "$USER" | grep -qw docker; then
  $SUDO usermod -aG docker "$USER"
  log "Added $USER to the docker group (takes effect on next login)."
fi
DOCKER="$SUDO docker"

# ---------------------------------------------------------------------------------------------------
# 2. Host firewall (OCI images ship with restrictive iptables/firewalld rules)
# ---------------------------------------------------------------------------------------------------
open_ports() {
  local ports=("$@")
  if command -v firewall-cmd >/dev/null 2>&1 && $SUDO firewall-cmd --state >/dev/null 2>&1; then
    for p in "${ports[@]}"; do $SUDO firewall-cmd --permanent --add-port="$p" >/dev/null; done
    $SUDO firewall-cmd --reload >/dev/null
    log "firewalld: opened ${ports[*]}"
    return
  fi
  if command -v ufw >/dev/null 2>&1 && $SUDO ufw status 2>/dev/null | grep -q 'Status: active'; then
    for p in "${ports[@]}"; do $SUDO ufw allow "$p" >/dev/null; done
    log "ufw: opened ${ports[*]}"
    return
  fi
  if command -v iptables >/dev/null 2>&1; then
    local rules=/etc/iptables/rules.v4
    for p in "${ports[@]}"; do
      local port="${p%/*}" proto="${p#*/}"
      local spec=(-p "$proto" -m state --state NEW -m "$proto" --dport "$port" -j ACCEPT)
      if ! $SUDO iptables -C INPUT "${spec[@]}" 2>/dev/null; then
        # Insert before the image's catch-all REJECT so it is not shadowed.
        local pos
        pos="$($SUDO iptables -L INPUT --line-numbers -n | awk '$2 == "REJECT" { print $1; exit }')"
        $SUDO iptables -I INPUT "${pos:-1}" "${spec[@]}"
      fi
      # Persist by editing the saved ruleset in place (iptables-save would also capture Docker's dynamic rules).
      local line="-A INPUT ${spec[*]}"
      if [[ -f $rules ]] && ! $SUDO grep -qF -- "$line" "$rules"; then
        if $SUDO grep -q -- '^-A INPUT -j REJECT' "$rules"; then
          $SUDO sed -i "0,/^-A INPUT -j REJECT/s//${line}\n&/" "$rules"
        else
          $SUDO sed -i "0,/^COMMIT/s//${line}\n&/" "$rules"
        fi
      fi
    done
    log "iptables: opened ${ports[*]}"
  fi
}

if [[ "$HTTPS" == "1" ]]; then open_ports 80/tcp 443/tcp 443/udp; else open_ports 3000/tcp; fi

# ---------------------------------------------------------------------------------------------------
# 3. .env
# ---------------------------------------------------------------------------------------------------
cd "$REPO_DIR"
[[ -f .env ]] || { cp .env.example .env; log "Created .env from .env.example"; }

set_env() { # set_env KEY VALUE: replace or append KEY=VALUE in .env
  local key="$1" value="$2" escaped
  escaped="${2//\\/\\\\}"
  escaped="${escaped//&/\\&}"
  escaped="${escaped//|/\\|}"
  if grep -qE "^${key}=" .env; then
    sed -i "s|^${key}=.*|${key}=${escaped}|" .env
  else
    printf '%s=%s\n' "$key" "$value" >>.env
  fi
}

[[ -n "${OPENROUTER_API_KEY:-}" ]] && set_env OPENROUTER_API_KEY "$OPENROUTER_API_KEY"
[[ -n "${LLM_PROVIDER:-}" ]] && set_env LLM_PROVIDER "$LLM_PROVIDER"
[[ -n "${LLM_MODEL:-}" ]] && set_env LLM_MODEL "$LLM_MODEL"

if [[ "$HTTPS" == "1" ]]; then
  if [[ -z "${DOMAIN:-}" ]]; then
    PUBLIC_IP="$(curl -fsS --max-time 5 https://api.ipify.org || curl -fsS --max-time 5 https://ifconfig.me || true)"
    [[ "$PUBLIC_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "Could not detect the public IP. Re-run with DOMAIN=your.domain"
    DOMAIN="${PUBLIC_IP//./-}.sslip.io"
    log "No DOMAIN given; using ${DOMAIN} (wildcard DNS that resolves to ${PUBLIC_IP})."
  fi
  BASE_URL="https://${DOMAIN}"
  set_env DOMAIN "$DOMAIN"
  set_env APP_BIND 127.0.0.1 # only Caddy is exposed publicly
  set_env PUBLIC_BASE_URL "$BASE_URL"
  PROFILE=(--profile https)
else
  PUBLIC_IP="$(curl -fsS --max-time 5 https://api.ipify.org || echo '<vm-public-ip>')"
  BASE_URL="http://${PUBLIC_IP}:3000"
  set_env APP_BIND 0.0.0.0
  set_env PUBLIC_BASE_URL "$BASE_URL"
  PROFILE=()
fi

# ---------------------------------------------------------------------------------------------------
# 4. Build + start
# ---------------------------------------------------------------------------------------------------
log "Building and starting the stack (first build takes a few minutes)..."
$DOCKER compose "${PROFILE[@]}" up -d --build

log "Waiting for the app to become healthy..."
for _ in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:3000/health >/dev/null 2>&1; then break; fi
  sleep 2
done
curl -fsS http://127.0.0.1:3000/health >/dev/null 2>&1 || die "App did not become healthy. Check: $DOCKER compose logs app"
log "App is healthy: $(curl -fsS http://127.0.0.1:3000/health)"

if [[ "$HTTPS" == "1" ]]; then
  log "Waiting for Caddy to obtain a TLS certificate for ${DOMAIN}..."
  for _ in $(seq 1 45); do
    if curl -fsS --max-time 5 "${BASE_URL}/health" >/dev/null 2>&1; then break; fi
    sleep 2
  done
  curl -fsS --max-time 5 "${BASE_URL}/health" >/dev/null 2>&1 ||
    warn "HTTPS is not reachable yet. Check the OCI Security List (80/443 ingress), DNS for ${DOMAIN}, and: $DOCKER compose logs caddy"
fi

cat <<EOF

  Twiggy Genie is up.

  Web UI     ${BASE_URL}/
  MCP        ${BASE_URL}/mcp        (Streamable HTTP, Authorization: Bearer <token>)
  Health     ${BASE_URL}/health

  Get a demo bearer token:
    curl -s -X POST ${BASE_URL}/api/eval/token -H 'Content-Type: application/json' \\
      -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'

  Claude Desktop (claude_desktop_config.json):
    { "mcpServers": { "twiggy-genie": { "command": "npx",
        "args": ["-y", "mcp-remote", "${BASE_URL}/mcp", "--header", "Authorization:Bearer \${TWIGGY_TOKEN}"],
        "env": { "TWIGGY_TOKEN": "<token>" } } } }

  Cursor (.cursor/mcp.json):
    { "mcpServers": { "twiggy-genie": { "url": "${BASE_URL}/mcp",
        "headers": { "Authorization": "Bearer <token>" } } } }

  MCP Inspector:
    npx @modelcontextprotocol/inspector   ->  Transport: Streamable HTTP, URL: ${BASE_URL}/mcp,
                                              header Authorization: Bearer <token>

  Logs: $DOCKER compose logs -f app      Update: git pull && $DOCKER compose ${PROFILE[*]} up -d --build
EOF
