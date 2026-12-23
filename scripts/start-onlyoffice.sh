#!/usr/bin/env bash
set -euo pipefail

# 启动并配置本机 ONLYOFFICE Document Server（社区免费版）
# - 自动启用代理加速拉取
# - 自动写入 allowPrivateIPAddress / allowMetaIPAddress 配置（修复 errorCode -4 下载失败）
# - 自动放行本机 docker0 网桥访问宿主机插件桥接服务（修复 ufw active 拦截）
# - 自动挂载本机中文字体并生成字体索引

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTAINER_NAME="${ONLYOFFICE_CONTAINER_NAME:-paseo-onlyoffice-docs}"
PORT="${ONLYOFFICE_PORT:-8088}"
IMAGE="${ONLYOFFICE_IMAGE:-onlyoffice/documentserver:latest}"
PROXY_URL="${DOCKER_PROXY_URL:-}"
SKIP_PROXY_SETUP="${SKIP_DOCKER_PROXY_SETUP:-0}"
OO_LOCAL_CFG="${SCRIPT_DIR}/local-production-linux.json"

REAL_USER="${SUDO_USER:-$USER}"
REAL_HOME="$(eval echo "~${REAL_USER}")"
USER_FONTS="${REAL_HOME}/.local/share/fonts"

if [ ! -f "${OO_LOCAL_CFG}" ]; then
  cat > "${OO_LOCAL_CFG}" <<'EOF'
{
  "services": {
    "CoAuthoring": {
      "request-filtering-agent": {
        "allowPrivateIPAddress": true,
        "allowMetaIPAddress": true
      }
    }
  }
}
EOF
fi

configure_docker_proxy() {
  if [ "${SKIP_PROXY_SETUP}" = "1" ] || [ -z "${PROXY_URL}" ] || [ "$(id -u)" -ne 0 ]; then
    return 0
  fi
  local proxy_host_port="${PROXY_URL#http://}"
  proxy_host_port="${proxy_host_port#https://}"
  proxy_host_port="${proxy_host_port%%/*}"
  local proxy_host="${proxy_host_port%:*}"
  local proxy_port="${proxy_host_port##*:}"

  if ! timeout 1 bash -c ">/dev/tcp/${proxy_host}/${proxy_port}" 2>/dev/null; then
    return 0
  fi

  local need_restart=0
  local dropin_dir="/etc/systemd/system/docker.service.d"
  local dropin_file="${dropin_dir}/http-proxy.conf"
  if [ ! -f "${dropin_file}" ] || ! grep -q "${PROXY_URL}" "${dropin_file}" 2>/dev/null; then
    echo "Configuring Docker daemon proxy ${PROXY_URL}..."
    mkdir -p "${dropin_dir}"
    cat > "${dropin_file}" <<EOF
[Service]
Environment="HTTP_PROXY=${PROXY_URL}"
Environment="HTTPS_PROXY=${PROXY_URL}"
Environment="NO_PROXY=localhost,127.0.0.1,::1,172.16.0.0/12,192.168.0.0/16,10.0.0.0/8,host.docker.internal"
EOF
    need_restart=1
  fi

  if [ "${need_restart}" = "1" ]; then
    systemctl daemon-reload
    systemctl restart docker
    sleep 2
  fi
}

configure_ufw_for_docker_bridge() {
  if [ "$(id -u)" -ne 0 ]; then
    return 0
  fi
  if command -v ufw >/dev/null 2>&1 && LC_ALL=C ufw status 2>/dev/null | grep -qi "Status: active"; then
    if ! LC_ALL=C ufw status 2>/dev/null | grep -q "on docker0"; then
      echo "检测到 ufw 防火墙已激活，正在放行本机 docker0 容器网桥访问宿主机桥接服务..."
      LC_ALL=C ufw allow in on docker0 to any comment "Paseo Dark Doc Editor local Docker bridge"
    else
      echo "ufw 已放行 docker0 容器网桥。"
    fi
  fi
}

apply_private_ip_config_inside_container() {
  echo "正在写入允许本地内网下载配置 (allowPrivateIPAddress + allowMetaIPAddress)..."
  docker cp "${OO_LOCAL_CFG}" "${CONTAINER_NAME}:/etc/onlyoffice/documentserver/local-production-linux.json"
  docker exec "${CONTAINER_NAME}" chown ds:ds /etc/onlyoffice/documentserver/local-production-linux.json 2>/dev/null || true

  # 在宿主机侧用 python3 安全合并 local.json（不依赖容器内是否有 node/python）
  local tmp_local
  tmp_local="$(mktemp /tmp/oo-local-XXXXXX.json)"
  if docker cp "${CONTAINER_NAME}:/etc/onlyoffice/documentserver/local.json" "${tmp_local}" 2>/dev/null; then
    python3 - "${tmp_local}" <<'PY'
import json, sys
p = sys.argv[1]
try:
    with open(p, "r", encoding="utf-8") as f:
        cfg = json.load(f)
except Exception:
    cfg = {}
cfg.setdefault("services", {}).setdefault("CoAuthoring", {})["request-filtering-agent"] = {
    "allowPrivateIPAddress": True,
    "allowMetaIPAddress": True,
}
with open(p, "w", encoding="utf-8") as f:
    json.dump(cfg, f, indent=2, ensure_ascii=False)
    f.write("\n")
PY
    docker cp "${tmp_local}" "${CONTAINER_NAME}:/etc/onlyoffice/documentserver/local.json"
    docker exec "${CONTAINER_NAME}" chown ds:ds /etc/onlyoffice/documentserver/local.json 2>/dev/null || true
  fi

  echo "正在重启容器内 ONLYOFFICE 文档服务以应用配置..."
  docker exec "${CONTAINER_NAME}" supervisorctl restart ds:docservice ds:converter >/dev/null 2>&1 \
    || docker exec "${CONTAINER_NAME}" supervisorctl restart all >/dev/null 2>&1 \
    || docker restart "${CONTAINER_NAME}" >/dev/null
}

configure_docker_proxy
configure_ufw_for_docker_bridge

if docker ps -a --format '{{.Names}}' | grep -qx "${CONTAINER_NAME}"; then
  echo "容器 ${CONTAINER_NAME} 已存在，确保启动并更新配置..."
  docker start "${CONTAINER_NAME}" >/dev/null
  apply_private_ip_config_inside_container
else
  echo "正在拉取并启动 ${IMAGE} (端口 127.0.0.1:${PORT})..."
  MOUNT_ARGS=(-v "${OO_LOCAL_CFG}:/etc/onlyoffice/documentserver/local-production-linux.json:ro")
  if [ -d "${USER_FONTS}" ]; then
    MOUNT_ARGS+=(-v "${USER_FONTS}:/usr/share/fonts/custom:ro")
    echo "已挂载本机中文字体目录: ${USER_FONTS}"
  fi
  docker run -d \
    --name "${CONTAINER_NAME}" \
    --restart unless-stopped \
    -p "127.0.0.1:${PORT}:80" \
    --add-host=host.docker.internal:host-gateway \
    -e JWT_ENABLED=false \
    "${MOUNT_ARGS[@]}" \
    "${IMAGE}"
  sleep 5
  apply_private_ip_config_inside_container
fi

echo "等待 ONLYOFFICE 就绪..."
for i in $(seq 1 60); do
  if curl -fsS --noproxy '*' "http://127.0.0.1:${PORT}/healthcheck" 2>/dev/null | grep -qi true; then
    echo "ONLYOFFICE Document Server 已就绪: http://127.0.0.1:${PORT}"
    BRIDGE_PORT="$(ss -tlnp 2>/dev/null | grep -E 'Paseo\.bin' | grep -oE '0\.0\.0\.0:[0-9]+' | head -n 1 | cut -d: -f2 || true)"
    if [ -n "${BRIDGE_PORT}" ]; then
      if docker exec "${CONTAINER_NAME}" curl -fsS --noproxy '*' --max-time 4 "http://172.17.0.1:${BRIDGE_PORT}/__dde__/ping" >/dev/null 2>&1; then
        echo "容器 → 宿主机桥接连通验证通过 (172.17.0.1:${BRIDGE_PORT})！"
      else
        echo "警告：容器暂无法连通 172.17.0.1:${BRIDGE_PORT}，请检查防火墙规则。"
      fi
    fi
    echo "全部完成！请在 Paseo 的 Dark Doc Editor 顶栏点击「刷新」，文档即可秒开编辑。"
    exit 0
  fi
  sleep 2
done

echo "容器仍在初始化中，请稍候几秒再点击刷新。"
