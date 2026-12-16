#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""条码工坊本地服务器：HTTP（电脑）+ HTTPS（安卓手机 PWA），可单服务或双服务同时运行。"""
import argparse
import ipaddress
import os
import socket
import ssl
import subprocess
import sys
import threading
import webbrowser
from datetime import datetime, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

FROZEN = getattr(sys, "frozen", False)
ROOT = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))  # 静态资源目录
BASE_DIR = os.path.dirname(os.path.abspath(sys.executable)) if FROZEN else os.path.dirname(os.path.abspath(__file__))
CERT = os.path.join(BASE_DIR, "cert.pem")
KEY = os.path.join(BASE_DIR, "key.pem")


def lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("223.5.5.5", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, fmt, *args):
        pass


def cert_by_python(ip):
    from cryptography import x509
    from cryptography.x509.oid import NameOID
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Barcode Studio Local")])
    san = x509.SubjectAlternativeName([
        x509.DNSName("localhost"),
        x509.IPAddress(ipaddress.ip_address("127.0.0.1")),
        x509.IPAddress(ipaddress.ip_address(ip)),
    ])
    cert = (x509.CertificateBuilder()
            .subject_name(name).issuer_name(name)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(datetime.utcnow() - timedelta(days=1))
            .not_valid_after(datetime.utcnow() + timedelta(days=3650))
            .add_extension(san, critical=False)
            .sign(key, hashes.SHA256()))
    with open(KEY, "wb") as f:
        f.write(key.private_bytes(serialization.Encoding.PEM,
                                  serialization.PrivateFormat.TraditionalOpenSSL,
                                  serialization.NoEncryption()))
    with open(CERT, "wb") as f:
        f.write(cert.public_bytes(serialization.Encoding.PEM))


def ensure_cert(ip):
    try:
        cert_by_python(ip)
        return True
    except Exception:
        pass
    if os.path.exists(CERT) and os.path.exists(KEY):
        print("[提示] 使用已有证书；若手机 IP 与证书不符，忽略警告继续即可。")
        return True
    try:
        subprocess.run([
            "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
            "-keyout", KEY, "-out", CERT, "-days", "3650",
            "-subj", "/CN=Barcode Studio Local",
            "-addext", f"subjectAltName=DNS:localhost,IP:127.0.0.1,IP:{ip}",
        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return True
    except Exception as e:
        print(f"[错误] 无法生成证书：{e}")
        return False


def make_server(port, use_https, ip):
    server = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    if use_https:
        if not ensure_cert(ip):
            sys.exit(1)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(CERT, KEY)
        server.socket = ctx.wrap_socket(server.socket, server_side=True)
    return server


def print_urls(ip, http_port, https_port):
    print("=" * 64)
    print("  条码工坊 · 本地服务已启动")
    print("=" * 64)
    if http_port:
        print(f"  【电脑】   http://localhost:{http_port}/index.html")
    if https_port:
        print(f"  【手机】   https://{ip}:{https_port}/index.html")
        print("  手机首次访问自签名证书：选“高级 → 继续访问”。")
        print("  手机需与电脑连接同一 Wi-Fi。")
    print("  按 Ctrl+C 停止服务")
    print("=" * 64)


def serve_both(ip, http_port=8765, https_port=8766, open_browser=True):
    """同时启动 HTTP 与 HTTPS，一个入口覆盖电脑与手机。"""
    http_server = make_server(http_port, False, ip)
    https_server = make_server(https_port, True, ip)
    print_urls(ip, http_port, https_port)
    threading.Thread(target=http_server.serve_forever, daemon=True).start()
    if open_browser:
        threading.Timer(0.8, lambda: webbrowser.open(f"http://localhost:{http_port}/index.html?direct=1#generate")).start()
    try:
        https_server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        http_server.shutdown()
        https_server.shutdown()
        print("\n服务已停止。")


def main():
    ap = argparse.ArgumentParser(description="条码工坊本地服务器")
    ap.add_argument("--https", action="store_true", help="仅启用 HTTPS")
    ap.add_argument("--both", action="store_true", help="同时启用 HTTP（电脑）与 HTTPS（手机）")
    ap.add_argument("--port", type=int, default=8765, help="端口，默认 8765")
    ap.add_argument("--no-browser", action="store_true", help="不自动打开浏览器")
    args = ap.parse_args()

    ip = lan_ip()
    if args.both:
        serve_both(ip, open_browser=not args.no_browser)
        return

    scheme = "https" if args.https else "http"
    server = make_server(args.port, args.https, ip)
    print_urls(ip, args.port if not args.https else None, args.port if args.https else None)
    if not args.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(f"{scheme}://localhost:{args.port}/index.html?direct=1#generate")).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n服务已停止。")
    finally:
        server.shutdown()


if __name__ == "__main__":
    main()
