#!/usr/bin/env bash
set -euo pipefail

# 一次性开启「ONLYOFFICE 字体自动免密同步」：
# 1. 将同步脚本安全安装到 /usr/local/bin/paseo-sync-onlyoffice-fonts (root:root 0755)
# 2. 仅针对这一个脚本写入最小权限 sudoers 规则，以后插件上传字体或目录有新字体时自动后台更新，无需再输 sudo
# 3. 修正字体同步目录属主为当前用户，确保界面上传字体零权限错误

if [ "$(id -u)" -ne 0 ]; then
  echo "请使用 sudo 运行此一次性配置脚本。"
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REAL_USER="${SUDO_USER:-$USER}"
REAL_HOME="$(eval echo "~${REAL_USER}")"
SYNCED_DIR="${REAL_HOME}/.local/share/fonts/00-dark-doc-editor-synced"
HELPER_DST="/usr/local/bin/paseo-sync-onlyoffice-fonts"
SUDOERS_FILE="/etc/sudoers.d/paseo-onlyoffice-font-sync"

# 1. 修正自定义字体同步目录属主
mkdir -p "${SYNCED_DIR}"
chown -R "${REAL_USER}:${REAL_USER}" "${SYNCED_DIR}"

# 2. 安装固定路径的同步脚本（root 所有，安全不可篡改）
install -m 0755 -o root -g root "${SCRIPT_DIR}/sync-onlyoffice-fonts.sh" "${HELPER_DST}"

# 3. 写入最小权限 sudoers 规则并校验语法
TMP_SUDOERS="$(mktemp /tmp/paseo-font-sudoers-XXXXXX)"
cat > "${TMP_SUDOERS}" <<EOF
${REAL_USER} ALL=(root) NOPASSWD: ${HELPER_DST}
EOF
chmod 0440 "${TMP_SUDOERS}"
visudo -cf "${TMP_SUDOERS}" >/dev/null
mv "${TMP_SUDOERS}" "${SUDOERS_FILE}"
chown root:root "${SUDOERS_FILE}"
chmod 0440 "${SUDOERS_FILE}"

echo "已开启免密自动字体同步（仅授权 ${HELPER_DST}）！"
echo "正在执行一次初始同步验证..."
SUDO_USER="${REAL_USER}" "${HELPER_DST}"
