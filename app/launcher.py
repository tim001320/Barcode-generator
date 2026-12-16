#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""单文件 EXE 入口：同时启动电脑端 HTTP 与手机端 HTTPS 服务。"""
import os
import sys

# 无控制台窗口模式：stdout / stderr 可能为 None，重定向到空设备避免报错弹窗
for stream_name in ('stdout', 'stderr'):
    if getattr(sys, stream_name, None) is None:
        setattr(sys, stream_name, open(os.devnull, 'w'))

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import server  # noqa: E402

if __name__ == "__main__":
    server.serve_both(server.lan_ip(), open_browser=True)
