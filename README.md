<div align="center">
  <img src="src/assets/logo.png" alt="M26 Drive Uploader Logo" width="128" height="128" />
  <h1>M26 Drive Uploader</h1>
  <p><strong>Công cụ tải ảnh RAW/JPG và video 4K/FHD đa luồng lên Google Drive dành cho Photographer &amp; Video Editor</strong></p>
  <p>
    <img src="https://img.shields.io/badge/version-0.1.0-f97316?style=flat-square" alt="Version" />
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-0284c7?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/engine-Tauri%20v2%20%2B%20rclone-16a34a?style=flat-square" alt="Engine" />
  </p>
</div>

> [!WARNING]
> **Thông báo phiên bản `v0.1.0`**
>
> **M26 Drive Uploader** hiện đang trong giai đoạn **phát triển sớm** và vẫn tiếp tục được tối ưu về tốc độ, độ ổn định cũng như trải nghiệm người dùng. Trong quá trình sử dụng có thể phát sinh lỗi nhỏ tùy theo môi trường mạng hoặc cấu hình Google Cloud.
>
> Mọi báo lỗi (bug) hoặc góp ý tính năng đều rất quý giá! Bạn có thể gửi phản hồi trực tiếp tại mục [**GitHub Issues**](https://github.com/Nhatmin2215/M26-Drive-Uploader/issues) kèm thông tin:
>
> - Hệ điều hành đang dùng (Windows 10/11 hoặc macOS Apple Silicon).
> - Loại dữ liệu đang tải (tệp lẻ / thư mục hỗn hợp, số lượng ảnh/video hoặc dung lượng) và chế độ số luồng.
> - Mô tả ngắn thao tác gây lỗi (kèm ảnh chụp màn hình hoặc nội dung trong mục *Nhật ký Cảnh báo & Lỗi* nếu có).

---

## 1. Tính năng nổi bật

- **Tự động tách Ảnh & Video thông minh:** Tách thư mục hỗn hợp thành 2 đợt tối ưu riêng (`Ảnh RAW/JPG` dùng chunk `16MB` + single-request cho tệp nhỏ; `Video` dùng chunk `64MB`).
- **Tải cả thư mục lẫn tệp lẻ:** Kéo thả hoặc bấm nút chọn nhiều thư mục, nhiều tệp lẻ cùng lúc; hỗ trợ chọn mục cụ thể trong hàng đợi bằng `Click`, `Ctrl + Click`, `Shift + Click`.
- **Tùy chỉnh tốc độ linh hoạt:** Chọn nhanh **Số luồng song song** (`2 / 4 / 6 / 8`) và **Giới hạn băng thông** (`Tối đa / 10M / 20M / 50M`) để vừa tải lên vừa làm việc không bị lag mạng.
- **Theo dõi trực tiếp & Tiếp tục (Resume):** Xem đồng thời tab **Tệp đang tải lên** và **Tệp đã tải xong**, đếm số tệp lũy tiến (`45 / 100`) và thời gian còn lại không bị reset khi tạm dừng.
- **Bảo vệ hạn mức 750 GB / 24 giờ:** Đồng hồ theo dõi dung lượng 24 giờ ngay trên thanh tiêu đề (cảnh báo vàng ở 650 GB, đỏ ở 740 GB), tự động dừng an toàn khi chạm giới hạn Google Drive.
- **Tự động cập nhật & Thông báo:** Tự kiểm tra bản mới qua GitHub Releases; phát âm thanh chuông nhẹ & thông báo desktop khi tải xong (có thể bật/tắt trong **Cài đặt**).

---

## 2. Hướng dẫn tải về & cài đặt

Truy cập trang phát hành chính thức:
👉 **[Tải phiên bản mới nhất (GitHub Releases)](https://github.com/Nhatmin2215/M26-Drive-Uploader/releases/latest)**

### Trên Windows 10 / 11 (64-bit)
Chọn 1 trong 2 tệp:
- **Bản cài đặt (Khuyên dùng):** `M26-Drive-Uploader-v0.1.0-x64-setup.exe` (hoặc `.msi`) — bấm đúp để cài như phần mềm bình thường.
- **Bản Portable (Không cần cài):** `M26-Drive-Uploader-v0.1.0-windows-x64-portable.zip` — giải nén ra một thư mục rồi mở `M26 Drive Uploader.exe` chạy ngay.

> **Lưu ý Windows SmartScreen (lần mở đầu tiên):**
> Vì đây là ứng dụng miễn phí chưa mua chứng chỉ ký số thương mại, Windows có thể hiện bảng xanh *"Windows protected your PC"*. Bạn chỉ cần bấm **More info** (Thông tin thêm) → **Run anyway** (Vẫn chạy).

### Trên macOS (Apple Silicon M1/M2/M3/M4)
1. Tải tệp `.dmg`, mở lên và kéo **M26 Drive Uploader** vào thư mục **Applications**.
2. Nếu macOS Gatekeeper báo *"is damaged and can't be opened"* ở lần mở đầu tiên, mở **Terminal** và chạy duy nhất 1 lệnh sau:
   ```bash
   xattr -cr "/Applications/M26 Drive Uploader.app"
   ```
3. Mở lại ứng dụng bình thường.

---

## 3. Hướng dẫn sử dụng (3 bước đơn giản)

### Bước 0: Kết nối tài khoản Google Drive (chỉ làm 1 lần)
Khi mở app lần đầu (hoặc bấm nút **`+ Thêm tài khoản`** ở góc trên bên phải):
- **Cách 1 — Đăng nhập nhanh (1 click):** Giữ nguyên tab **Đăng nhập nhanh**, bấm **`Kết nối Google Drive`**, trình duyệt sẽ mở để bạn chọn tài khoản Gmail và bấm **Cho phép**.
  - *(Mẹo cho bạn bè/team)*: Nếu có sẵn tệp `client_secret.json` đặt cùng thư mục với ứng dụng, app sẽ **tự động nhận diện** cấu hình tốc độ cao mà bạn không cần thao tác gì thêm.
- **Cách 2 — Nâng cao (Gắn Client ID riêng để tải tối đa tốc độ giờ cao điểm):**
  1. Truy cập [Google Cloud Console](https://console.cloud.google.com) → tạo **Project mới** → vào **APIs & Services → Library** → bật **Google Drive API**.
  2. Vào **OAuth consent screen** → chọn **External** → điền tên app & email.
  3. Tại mục **Test users**, thêm email Google của bạn (hoặc bấm **Publish App** để token không bị hết hạn sau 7 ngày).
  4. Vào **Credentials → Create Credentials → OAuth client ID** → chọn **Desktop app** → tải tệp `.json` (hoặc copy Client ID & Secret).
  5. Chuyển sang tab **Nâng cao** trong app → bấm **`Nhập từ file JSON`** → bấm **`Kết nối Google Drive`**.

### Bước 1: Chọn nơi lưu trên Google Drive
- Chọn tài khoản tại mục **Tài khoản** ở thanh trên cùng.
- Bấm **`Duyệt Drive`** để chọn thư mục đích (hoặc tạo thư mục mới ngay trong cửa sổ duyệt). Để trống sẽ tải lên thư mục gốc **My Drive**.

### Bước 2: Thêm tệp lẻ hoặc thư mục vào hàng đợi
- Kéo thả trực tiếp tệp/thư mục vào khung bên trái, hoặc bấm **`+ Tệp lẻ`** / **`+ Thư mục`**.
- Muốn chỉ tải một vài mục nhất định? Dùng **`Click`**, **`Ctrl + Click`** (chọn rời rạc) hoặc **`Shift + Click`** (chọn liên tiếp).

### Bước 3: Chọn chế độ, số luồng & Bắt đầu Upload
- Chọn chế độ: **Tự động (Ảnh+Video)** (khuyên dùng), **Ảnh RAW/JPG**, hoặc **Video 4K/FHD**.
- Tùy chỉnh **Số luồng** (`2 / 4 / 6 / 8`) và **Băng thông** (`Tối đa / 10M / 20M / 50M`).
- Bấm **`Bắt đầu Upload`** (hoặc **`Upload mục đã chọn`**). Nếu cần tạm dừng, bấm **`Dừng`** — lần sau bấm **`Tiếp tục (Resume)`** app sẽ tự bỏ qua các tệp đã tải xong trên Drive.

---

## 4. Quy tắc, Điều khoản & Lưu ý quan trọng

### Quy tắc an toàn & Giới hạn của Google Drive
1. **Giới hạn 750 GB / 24 giờ:** Google Drive áp dụng hạn mức tải lên tối đa **750 GB trong mỗi 24 giờ** cho mỗi tài khoản. App luôn tự động bật cờ `--drive-stop-on-upload-limit` và `--tpslimit 3` để bảo vệ tài khoản của bạn. Khi chạm ngưỡng, vui lòng đợi qua chu kỳ 24 giờ rồi bấm **Tiếp tục (Resume)**.
2. **Phiên đăng nhập 7 ngày (Chế độ Testing):** Nếu bạn tạo Google Client ID riêng mà chưa bấm *Publish App*, Google sẽ tự hủy phiên đăng nhập sau 7 ngày. Khi đó app sẽ hiện thanh cảnh báo màu vàng — bạn chỉ cần bấm **`Đăng nhập lại`** (1 chạm) mà không cần nhập lại Client ID.
3. **Không tắt ngang tiến trình khi đang tải:** Nếu bạn đóng cửa sổ lúc đang upload, app sẽ hỏi xác nhận **Dừng & Thoát** để đóng `rclone` an toàn và lưu lại số liệu dung lượng 24h.

### Bảo mật & Quyền riêng tư
- **100% xử lý cục bộ (Offline-first):** Ứng dụng không gửi dữ liệu, tên tệp, mật khẩu hay token của bạn về bất kỳ máy chủ trung gian nào.
- **Không lưu khóa bí mật trong mã nguồn:** Toàn bộ cấu hình tài khoản OAuth chỉ được lưu trên máy tính cá nhân của bạn trong tệp `rclone.conf`.

### Điều khoản sử dụng & Miễn trừ trách nhiệm
- Ứng dụng được phát triển và chia sẻ **miễn phí** phục vụ mục đích sao lưu, bàn giao ảnh/video cá nhân và công việc hợp pháp.
- Người dùng hoàn toàn chịu trách nhiệm về nội dung dữ liệu tải lên và phải tuân thủ [Điều khoản dịch vụ của Google Drive](https://www.google.com/drive/terms-of-service/).
- Ứng dụng chỉ thực hiện lệnh sao chép (`rclone copy` — **không xóa tệp gốc trên máy tính và không xóa tệp cũ trên Drive**). Tuy nhiên, bạn vẫn nên giữ bản sao lưu cục bộ đối với các dữ liệu quan trọng cho đến khi kiểm tra hoàn tất trên Google Drive.

---

## 5. Dành cho lập trình viên (Build & Phát hành)

1. Yêu cầu: Node.js (>= 20) và Rust toolchain.
2. Đặt tệp thực thi `rclone` vào `src-tauri/binaries/` đúng tên target triple (ví dụ `rclone-x86_64-pc-windows-msvc.exe` trên Windows x64 hoặc `rclone-aarch64-apple-darwin` trên macOS Apple Silicon).
3. Chạy phát triển hoặc đóng gói:
   ```bash
   npm install
   npm run tauri dev
   npm run tauri build
   ```
4. **Cấu hình Auto-Update (1 lần cho chủ repo):**
   - Tạo khóa ký bằng `npx tauri signer generate -w ~/.tauri/m26-updater.key`.
   - Dán public key (`.pub`) vào `plugins.updater.pubkey` trong `src-tauri/tauri.conf.json`.
   - Thêm `TAURI_SIGNING_PRIVATE_KEY` (và `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` nếu có) vào **GitHub Repo → Settings → Secrets and variables → Actions**.
   - Push tag `v*` (vd `v0.1.0`) để GitHub Actions tự build Windows + macOS và đăng lên GitHub Releases.
