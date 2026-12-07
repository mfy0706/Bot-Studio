#!/bin/sh
# Bot Studio 插件市场 · Linux 一键部署
# 只在自己用户 home 下建目录、只监听一个端口，不动 nginx、不占 80/443、不碰其他服务。
#
# 用法：
#   sudo sh install.sh                     # 装到 <当前用户 home>/botstudio-market，端口 8787
#   sudo PORT=9000 sh install.sh           # 换端口
#   sudo APP_DIR=/home/ubuntu/market sh install.sh
#   sudo ADMIN_TOKEN=xxxx sh install.sh
set -e

APP_USER="${SUDO_USER:-$(id -un)}"
if [ "$APP_USER" = "root" ]; then
  HOME_DIR="/root"
else
  HOME_DIR="$(getent passwd "$APP_USER" | cut -d: -f6)"
fi
APP_DIR="${APP_DIR:-$HOME_DIR/botstudio-market}"
PORT="${PORT:-8787}"
SERVICE="botstudio-market"
SRC_DIR="$(cd "$(dirname "$0")" && pwd)"

if [ "$(id -u)" != "0" ]; then
  echo "请用 root 运行：sudo sh install.sh"
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "没找到 node：先装 Node 18+（例如 apt install -y nodejs npm 或 nvm）"
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "Node 版本太低（$NODE_MAJOR），需要 18+"
  exit 1
fi

echo "==> 安装到 $APP_DIR（用户 $APP_USER）"
mkdir -p "$APP_DIR/public"
cp "$SRC_DIR/server.mjs" "$APP_DIR/server.mjs"
# 只有第一次装才铺初始插件；重装不覆盖你已经在服务器上发布的插件
if [ ! -f "$APP_DIR/public/index.json" ] && [ -d "$SRC_DIR/public" ]; then
  cp -R "$SRC_DIR/public/." "$APP_DIR/public/"
fi

if [ -z "$ADMIN_TOKEN" ]; then
  if [ -f "$APP_DIR/token" ]; then
    ADMIN_TOKEN="$(cat "$APP_DIR/token")"
  else
    ADMIN_TOKEN="$(node -e 'console.log(require("crypto").randomBytes(18).toString("hex"))')"
    echo "$ADMIN_TOKEN" > "$APP_DIR/token"
    chmod 600 "$APP_DIR/token"
  fi
fi

chown -R "$APP_USER" "$APP_DIR" 2>/dev/null || true

cat > "/etc/systemd/system/$SERVICE.service" <<EOF
[Unit]
Description=Bot Studio Plugin Market
After=network.target

[Service]
Type=simple
User=$APP_USER
WorkingDirectory=$APP_DIR
Environment=PORT=$PORT
Environment=ROOT=$APP_DIR/public
Environment=ADMIN_TOKEN=$ADMIN_TOKEN
ExecStart=$(command -v node) $APP_DIR/server.mjs
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null 2>&1 || true
systemctl restart "$SERVICE"

sleep 1
if systemctl is-active --quiet "$SERVICE"; then
  IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
  echo ""
  echo "==> 部署完成（只监听 $PORT，没动 nginx、没占 80/443）"
  echo "    服务：$SERVICE（systemctl status $SERVICE）"
  echo "    安装目录：$APP_DIR"
  echo "    端口：$PORT（service 内网地址 $IP:$PORT）"
  echo "    管理页：http://<服务器公网IP>:$PORT/"
  echo "    管理密码：$ADMIN_TOKEN"
  echo ""
  echo "    客户端：设置 → 插件市场地址 = http://<服务器公网IP>:$PORT"
  echo "    需要在云厂商安全组放行 TCP $PORT（本机防火墙如果开了，也放行一下）"
  echo ""
  echo "    想用域名 + HTTPS：另找时间加 nginx 反代（nginx.conf.example 反代到 127.0.0.1:$PORT），"
  echo "    不要直接改现有站点的配置。"
else
  echo "启动失败，看日志：journalctl -u $SERVICE -n 50 --no-pager"
  exit 1
fi
