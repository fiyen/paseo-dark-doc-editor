#!/usr/bin/env bash
set -euo pipefail

# 一键将宿主机中文字体、WPS 字体以及通过插件上传的 Windows 原版字体同步到 ONLYOFFICE Document Server 容器

CONTAINER_NAME="${ONLYOFFICE_CONTAINER_NAME:-paseo-onlyoffice-docs}"
PORT="${ONLYOFFICE_PORT:-8088}"
REAL_USER="${SUDO_USER:-$USER}"
REAL_HOME="$(eval echo "~${REAL_USER}")"
USER_FONTS="${REAL_HOME}/.local/share/fonts"
SYNCED_DIR="${USER_FONTS}/00-dark-doc-editor-synced"

mkdir -p "${SYNCED_DIR}"

# 1. 同步本机 WPS 字体到用户挂载目录（若存在）
if [ -d "/usr/share/fonts/wps-office" ]; then
  mkdir -p "${SYNCED_DIR}/wps-office"
  cp -u /usr/share/fonts/wps-office/*.ttf /usr/share/fonts/wps-office/*.otf /usr/share/fonts/wps-office/*.ttc "${SYNCED_DIR}/wps-office/" 2>/dev/null || true
  echo "已同步 WPS 字体目录: /usr/share/fonts/wps-office"
fi

# 2. 修正目录属主与权限：用户始终可上传新字体，容器内 ds 用户可读
chown -R "${REAL_USER}:${REAL_USER}" "${SYNCED_DIR}" 2>/dev/null || true
chmod -R a+rX "${USER_FONTS}" 2>/dev/null || true

# 3. 刷新宿主机字体缓存（Canvas / LibreOffice 模式）
if command -v fc-cache >/dev/null 2>&1; then
  su - "${REAL_USER}" -c "fc-cache -f '${USER_FONTS}'" 2>/dev/null || fc-cache -f "${USER_FONTS}" 2>/dev/null || true
  echo "已刷新宿主机字体缓存 (fc-cache)。"
fi

# 4. 同步并重建 ONLYOFFICE 容器内全部字体索引
if ! docker ps --format '{{.Names}}' | grep -qx "${CONTAINER_NAME}"; then
  echo "容器 ${CONTAINER_NAME} 当前未运行，请先启动 ONLYOFFICE。"
  exit 1
fi

echo "正在确认 ONLYOFFICE 容器可见全部自定义字体..."
# /usr/share/fonts/custom 为只读绑定挂载（实时同步宿主机 ~/.local/share/fonts），
# 仅在旧容器未挂载该目录时才复制到容器可写目录 /usr/share/fonts/truetype/dde-synced
if docker exec "${CONTAINER_NAME}" test -d /usr/share/fonts/custom/00-dark-doc-editor-synced 2>/dev/null; then
  echo "容器已通过只读挂载实时读取 ~/.local/share/fonts（含 00-dark-doc-editor-synced）。"
elif [ -d "${SYNCED_DIR}" ] && [ -n "$(ls -A "${SYNCED_DIR}" 2>/dev/null)" ]; then
  docker exec "${CONTAINER_NAME}" mkdir -p /usr/share/fonts/truetype/dde-synced
  docker cp "${SYNCED_DIR}/." "${CONTAINER_NAME}:/usr/share/fonts/truetype/dde-synced/"
fi

echo "正在重建 ONLYOFFICE 字体索引 (documentserver-generate-allfonts.sh)，约需 15-40 秒..."
docker exec "${CONTAINER_NAME}" /usr/bin/documentserver-generate-allfonts.sh

echo "正在重启 ONLYOFFICE 文档转换服务以清除旧字体缓存..."
docker exec "${CONTAINER_NAME}" supervisorctl restart ds:docservice ds:converter >/dev/null 2>&1 || true

for i in $(seq 1 30); do
  if curl -fsS --noproxy '*' "http://127.0.0.1:${PORT}/healthcheck" 2>/dev/null | grep -qi true; then
    echo "字体同步全部完成！请回到 Paseo 面板点「刷新」（并清空浏览器缓存或重开文档标签）即可生效。"
    exit 0
  fi
  sleep 1
done

echo "字体索引已生成，服务正在收尾重启中，稍等几秒刷新即可。"
