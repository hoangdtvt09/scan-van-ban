# Scan văn bản: app quét tài liệu chạy offline trên iPhone

Đây là một PWA, tức trang web cài được như ứng dụng. Mọi xử lý (nắn phẳng ảnh, nhận dạng chữ, tạo PDF) đều chạy ngay trên iPhone. App không gửi ảnh hay chữ lên máy chủ nào. Sau lần mở đầu tiên (app tải khoảng 27 MB), app chạy được cả khi không có mạng.

## Chức năng
- **Chụp** bằng camera ngay trong app: khung xanh tự bám mép giấy theo thời gian thực, giữ yên máy khoảng 1 giây là app **tự chụp** (tắt được bằng ô "Tự chụp"). Chụp liên tiếp nhiều trang rồi bấm **Xong**. Nút **App Camera** dùng camera gốc của iPhone nếu cần ảnh nét hơn.
- Hoặc **Chọn ảnh** (nhiều ảnh một lúc) từ thư viện.
- **Tự dò viền giấy** và nắn phẳng ảnh chụp nghiêng. Nếu dò chưa khớp thì kéo 4 góc xanh bằng tay.
- **Làm sạch mép** (bật sẵn): tự cắt sát mép giấy, bỏ dải nền thừa và phần mép cong ở rìa. Dấu đỏ giáp lai và mực xanh được giữ lại. Tắt bằng ô "Làm sạch mép" ở màn Chỉnh trang nếu cần.
- Có 4 bộ lọc: **Gốc**, **Màu rõ** (xoá bóng, nền trắng), **Xám**, **Trắng đen** (rõ chữ nhất, hợp để OCR và in).
- Nút **Xoay** 90°.
- Gộp **nhiều trang** vào một tài liệu. Đổi được thứ tự, sửa lại góc hoặc xoá từng trang.
- **Nhận dạng chữ (OCR)** tiếng Việt và tiếng Anh. Chữ sửa được ngay trong ô văn bản.
- Xuất **PDF có lớp chữ ẩn**: mở bằng Tệp, Sách hoặc Adobe là tìm kiếm và bôi đen được. Xuất được cả **TXT** hoặc chép chữ.
- **Chia sẻ** qua Zalo, Mail, Tệp, AirDrop… bằng bảng chia sẻ của iOS.
- **Lịch sử** tài liệu lưu trong máy (IndexedDB).

## Cách 1 (khuyên dùng): đưa lên host https miễn phí, dùng offline được
Safari chỉ cho chạy offline khi trang mở bằng **https**. Chọn một trong hai cách sau.

### a) Netlify Drop (nhanh nhất, không cần cài gì)
1. Trên máy tính, mở https://app.netlify.com/drop rồi đăng nhập (miễn phí).
2. Kéo **cả thư mục `scan-van-ban`** thả vào trang đó.
3. Netlify cho một địa chỉ dạng `https://ten-ngau-nhien.netlify.app`.

### b) GitHub Pages
1. Tạo một repo **public** mới, ví dụ `scan-van-ban`. GitHub Pages miễn phí chỉ dùng được cho repo public. App không chứa dữ liệu cá nhân nên để public cũng không sao.
2. Repo mới còn trống thì trên trang **Quick setup**, bấm dòng chữ **uploading an existing file**. Repo đã có file thì dùng nút **Add file → Upload files** cạnh nút xanh **Code**. Mở thư mục `scan-van-ban`, bấm Ctrl+A rồi kéo thả vào (nên dùng Chrome hoặc Edge để giữ thư mục con), sau đó bấm **Commit changes**.
3. Vào **Settings → Pages**, phần Source chọn `Deploy from a branch`, nhánh `main`, thư mục `/ (root)`, rồi Save.
4. Khoảng 1–2 phút sau, app có ở địa chỉ `https://<tên-github>.github.io/scan-van-ban/`.

### Cài lên iPhone
1. Mở địa chỉ trên bằng **Safari** (không dùng Chrome hay Zalo).
2. Chờ dòng trạng thái góc trên báo **Sẵn sàng**. Lần đầu mất khoảng 10–30 giây để tải về.
3. Bấm nút **Chia sẻ** (ô vuông có mũi tên) rồi chọn **Thêm vào MH chính**, sau đó chọn **Thêm**.
4. Từ giờ mở app bằng biểu tượng "Scan VB" trên màn hình chính. App chạy được khi không có mạng.
5. Lần đầu bấm **Nhận dạng chữ**, app nạp bộ OCR mất vài giây. Các lần sau sẽ nhanh hơn.

## Cách 2: chạy thử qua mạng Wi-Fi nội bộ (không cần Internet)
1. Trên máy Windows có cài Python 3, bấm đúp `chay_windows.bat` (hoặc chạy `python chay_may_chu.py`).
2. Cửa sổ sẽ hiện địa chỉ, ví dụ `http://192.168.1.10:8080`. Mở địa chỉ đó bằng Safari trên iPhone, với iPhone cùng mạng Wi-Fi với máy tính.
3. Nếu Windows hỏi tường lửa, chọn **Allow**.

Lưu ý: qua `http://` thì app vẫn chụp, OCR và xuất PDF bình thường, nhưng **không chạy offline được**. Muốn dùng lâu dài thì làm theo Cách 1.

## Mẹo chụp để OCR chính xác
- Đặt giấy trên nền tối, tương phản với giấy trắng, để app tự dò viền tốt hơn.
- Đủ sáng, giữ máy song song với tờ giấy, chữ phải nét.
- Chọn bộ lọc **Trắng đen** hoặc **Xám** cho văn bản thuần chữ.
- Mỗi trang A4 mất khoảng 5–20 giây OCR, tuỳ đời iPhone.

## Cập nhật app
Nếu sửa file, hãy tăng số phiên bản `PHIEN_BAN` trong `sw.js` (ví dụ `scan-vb-v2`) rồi tải lên lại. Mở app hai lần là iPhone nhận bản mới.

## Dữ liệu
Tài liệu nằm trong bộ nhớ của app trên iPhone. Nếu xoá app khỏi màn hình chính hoặc xoá dữ liệu Safari thì tài liệu mất theo. Tài liệu quan trọng nên xuất PDF rồi lưu vào Tệp hoặc iCloud.

## Thành phần (mã nguồn mở)
| Thư mục / file | Vai trò |
|---|---|
| `index.html`, `style.css`, `app.js` | Giao diện và xử lý chính |
| `sw.js`, `manifest.json`, `icons/` | Phần PWA: cài lên màn hình chính, chạy offline |
| `lib/opencv.js` | OpenCV 4.10 (dò viền, nắn phẳng, lọc ảnh) |
| `lib/tesseract*.js`, `lib/tesseract-core/` | Tesseract.js 7 (OCR) |
| `lib/lang/` | Dữ liệu nhận dạng tiếng Việt và tiếng Anh |
| `lib/jspdf.umd.min.js`, `fonts/` | Tạo PDF, phông DejaVu Sans có dấu tiếng Việt |
| `chay_may_chu.py`, `chay_windows.bat` | Máy chủ chạy thử qua mạng LAN |

## So sánh với app gốc viết bằng Swift
| | PWA (bản này) | App Swift (VisionKit + Vision) |
|---|---|---|
| Cần máy Mac, Xcode | Không | Có |
| Tài khoản Apple Developer | Không | Miễn phí thì 7 ngày phải cài lại; 99 USD/năm để dùng lâu |
| Dò viền, chụp | Tự làm bằng OpenCV, kéo góc tay | Bộ quét có sẵn của iOS, mượt hơn |
| Tốc độ, độ chính xác OCR | Khá, chậm hơn | Nhanh hơn, tốt với chữ chụp nghiêng hoặc mờ |
| Cập nhật | Sửa file trên host là xong | Build lại và cài lại |
