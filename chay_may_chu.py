# -*- coding: utf-8 -*-
"""Chạy app Scan văn bản qua mạng LAN để mở thử trên iPhone.

Cách dùng (trên máy Windows có Python 3):
    python chay_may_chu.py            # cổng mặc định 8080
    python chay_may_chu.py 9000       # chọn cổng khác

Lưu ý: qua http:// (không phải https) iPhone vẫn chụp/OCR/xuất PDF được,
nhưng KHÔNG chạy offline được (Safari chỉ cho Service Worker trên https).
Muốn dùng offline hẳn, hãy đưa lên GitHub Pages (xem HUONG_DAN.md).
"""
import http.server   # máy chủ web có sẵn của Python
import os            # đổi thư mục làm việc
import socket        # lấy địa chỉ IP trong mạng LAN
import sys           # đọc tham số dòng lệnh


class XuLy(http.server.SimpleHTTPRequestHandler):
    """Bộ xử lý yêu cầu: bổ sung kiểu MIME cần cho PWA và WebAssembly."""

    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        '.js': 'text/javascript',
        '.wasm': 'application/wasm',
        '.json': 'application/json',
        '.webmanifest': 'application/manifest+json',
        '.gz': 'application/octet-stream',  # giữ nguyên file nén, Tesseract tự giải nén
        '.ttf': 'font/ttf',
    }

    def end_headers(self):
        # Không cho trình duyệt giữ bản cũ của app.js / sw.js khi đang sửa code
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()


def lay_ip_lan():
    """Trả về IP của máy trong mạng LAN (vd 192.168.1.10)."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('10.255.255.255', 1))  # không gửi dữ liệu thật, chỉ để hệ điều hành chọn card mạng
        return s.getsockname()[0]
    except OSError:
        return '127.0.0.1'
    finally:
        s.close()


def main():
    cong = int(sys.argv[1]) if len(sys.argv) > 1 else 8080        # cổng lắng nghe
    os.chdir(os.path.dirname(os.path.abspath(__file__)))          # phục vụ thư mục chứa file này
    may_chu = http.server.ThreadingHTTPServer(('0.0.0.0', cong), XuLy)
    print('App Scan văn bản đang chạy.')
    print(f'  Trên máy tính : http://localhost:{cong}')
    print(f'  Trên iPhone   : http://{lay_ip_lan()}:{cong}  (cùng mạng Wi-Fi)')
    print('Bấm Ctrl+C để dừng.')
    try:
        may_chu.serve_forever()
    except KeyboardInterrupt:
        print('\nĐã dừng máy chủ.')


if __name__ == '__main__':
    main()
