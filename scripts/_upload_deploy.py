# -*- coding: utf-8 -*-
"""上传 deploy 脚本到服务器。密码只从环境变量 KM_SSH_PASS 读取，不落盘、不进命令行。"""
import os
import sys
import time
import paramiko

HOST = os.environ.get("KM_SSH_HOST", "43.136.51.102")
USER = os.environ.get("KM_SSH_USER", "root")
PASS = os.environ.get("KM_SSH_PASS", "")
PASS_FILE = os.environ.get("KM_SSH_PASS_FILE", "")
if not PASS and PASS_FILE and os.path.exists(PASS_FILE):
    with open(PASS_FILE, "r", encoding="utf-8") as f:
        PASS = f.read().strip()
REMOTE_DIR = "/www/wwwroot/km_admin/deploy"
LOCAL_DIR = r"D:\kjkm\deploy\auto-deploy"
FILES = [
    "deploy-km.sh",
    "check-backend.sh",
    "webhook-server.js",
    "nginx-webhook.conf",
    "服务器自动部署步骤.txt",
]
STAMP = time.strftime("%Y%m%d-%H%M%S")

if not PASS:
    print("NO_PASSWORD")
    sys.exit(2)


def run(cli, cmd, timeout=180):
    chan = cli.get_transport().open_session()
    chan.settimeout(timeout)
    chan.exec_command(cmd)
    out = b""
    while True:
        if chan.recv_ready():
            out += chan.recv(65536)
        if chan.exit_status_ready() and not chan.recv_ready():
            break
        time.sleep(0.1)
    code = chan.recv_exit_status()
    err = chan.recv_stderr(65536) if chan.recv_stderr_ready() else b""
    return code, out.decode("utf-8", "replace"), err.decode("utf-8", "replace")


cli = paramiko.SSHClient()
cli.set_missing_host_key_policy(paramiko.AutoAddPolicy())
try:
    cli.connect(HOST, port=22, username=USER, password=PASS, timeout=20, banner_timeout=20, auth_timeout=20)
except Exception as e:
    print("CONNECT_FAIL:", type(e).__name__, e)
    sys.exit(3)

print("CONNECT_OK")

code, out, err = run(cli, "mkdir -p %s && ls -la %s | head -20" % (REMOTE_DIR, REMOTE_DIR))
print("PRE_DIR_CODE=%s" % code)
print(out.strip())

# 备份旧脚本
code, out, err = run(cli, "cd %s && tar czf /tmp/km-deploy-backup-%s.tgz *.sh *.js *.conf 2>/dev/null; echo done" % (REMOTE_DIR, STAMP))
print("BACKUP:", out.strip() or err.strip(), "-> /tmp/km-deploy-backup-%s.tgz" % STAMP)

sftp = cli.open_sftp()
ok = []
for name in FILES:
    local = os.path.join(LOCAL_DIR, name)
    remote = REMOTE_DIR + "/" + name
    try:
        sftp.put(local, remote)
        ok.append(name)
        print("UPLOAD_OK: %s (%d bytes -> %s)" % (name, os.path.getsize(local), remote))
    except Exception as e:
        print("UPLOAD_FAIL: %s -> %s" % (name, e))
sftp.close()

code, out, err = run(cli, "cd %s && chmod +x deploy-km.sh check-backend.sh && ls -la && bash -n deploy-km.sh && bash -n check-backend.sh && echo SYNTAX_OK" % REMOTE_DIR)
print("POST_CHECK_CODE=%s" % code)
print(out.strip())
if err.strip():
    print("STDERR:", err.strip())

cli.close()
print("DONE uploaded=%d/%d" % (len(ok), len(FILES)))
