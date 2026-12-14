# Load test: N member xem phim đồng thời (k6)

`streaming.k6.js` giả lập N member, mỗi người một tài khoản và một thiết bị riêng, cùng xem một tập phim:

1. `setup()` đăng nhập lần lượt `loadtest+1@aicinema.test` … `loadtest+N@aicinema.test` (với `REGISTER=1` thì tự tạo tài khoản nếu chưa có).
2. Mỗi VU gọi `POST /api/playback/sessions` (có `X-Device-Id` riêng), tải master playlist → variant playlist → AES key.
3. Mỗi VU "xem" trong `HOLD_SECONDS`: tải segment theo đúng nhịp thời gian thực, gửi `PATCH …/heartbeat` mỗi 12 giây, cuối cùng gọi `POST …/stop`.

Script chỉ test API Backend và CDN. Nó không chạy app Mobile.

## Chuẩn bị

- Cài k6: `winget install k6 --source winget`.
- `EPISODE_ID`: chọn một tập mà mọi tài khoản test đều được xem (tập miễn phí, hoặc tài khoản đã có gói).
- Mỗi tài khoản chỉ được mở một số luồng đồng thời giới hạn theo gói, nên mỗi VU phải dùng một tài khoản riêng.
- Trên **server dùng để test** (không dùng VPS production), nới giới hạn rate limit tính theo IP, vì mọi VU chạy chung một IP:

  ```
  RATE_LIMIT_AUTH_MAX=1000
  RATE_LIMIT_MAX=100000
  RATE_LIMIT_PLAYBACK_SESSION_MAX=1000
  ```

  Nếu không nới giới hạn này, `setup()` vẫn chạy được nhưng sẽ chờ theo `Retry-After`, chỉ đăng nhập được khoảng 10 tài khoản mỗi phút.
- `API_PUBLIC_URL` của server phải là địa chỉ mà máy chạy k6 gọi được, vì URL playlist và key trả về là URL tuyệt đối.

## Chế độ một tài khoản (không cần tạo tài khoản test)

Khi truyền `EMAIL`, `setup()` chỉ đăng nhập tài khoản đó và mở **một** phiên xem trên một thiết bị. Sau đó cả N VU dùng chung phiên này: mỗi VU tự tải master playlist, variant playlist, key, segment theo nhịp thời gian thực và gửi heartbeat. Cuối cùng `teardown()` đóng phiên.

```bash
k6 run -e BASE_URL=https://<api> -e EPISODE_ID=<uuid> -e EMAIL=<email> -e PASSWORD=<mật khẩu> -e VUS=50 -e HOLD_SECONDS=300 loadtest/streaming.k6.js
```

- Luôn truyền `DEVICE_ID` cố định (một UUID v4). Nếu không truyền, mỗi lần chạy sẽ đăng ký thêm một thiết bị, và tài khoản sẽ nhanh chóng chạm giới hạn `maxRegisteredDevices`. Test xong, xóa thiết bị "k6 shared viewer" trong mục quản lý thiết bị.
- Tài khoản này phải xem được `EPISODE_ID` và **không** được đang xem ở thiết bị khác (giới hạn luồng đồng thời của gói).
- Chế độ này đo phần đọc khi có N người cùng xem: playlist, key, segment, heartbeat. Nó không đo N lần mở phiên đồng thời.
- `RAMP_SECONDS` phải ≤ 240, vì master URL chỉ có hạn 5 phút.
- Với rate limit mặc định của một IP (300 request/phút cho playlist và key, 1200 heartbeat/phút), không cần sửa `.env` khi N ≤ khoảng 80 và `RAMP_SECONDS=60`. N lớn hơn thì tăng `RAMP_SECONDS`.

## Chạy

```bash
k6 run -e BASE_URL=http://localhost:3000 -e EPISODE_ID=<uuid> -e VUS=50 -e HOLD_SECONDS=300 -e REGISTER=1 loadtest/streaming.k6.js
```

Chạy trên máy cá nhân nhưng đẩy kết quả lên Grafana Cloud k6 (dashboard dùng làm bằng chứng), sau khi đã `k6 cloud login --token <token>`:

```bash
k6 cloud run --local-execution -e BASE_URL=... -e EPISODE_ID=... -e VUS=50 loadtest/streaming.k6.js
```

Phát tải từ máy chủ của Grafana (khi mạng của máy cá nhân không đủ băng thông: mỗi người xem 720p cần khoảng 3 Mbit/s). Bỏ `--local-execution`; các biến `-e`, gồm cả mật khẩu, sẽ được gửi lên Grafana Cloud:

```bash
k6 cloud run -e BASE_URL=... -e EPISODE_ID=... -e EMAIL=... -e PASSWORD=... -e DEVICE_ID=<uuid> -e VUS=50 loadtest/streaming.k6.js
```

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `VUS` | 10 | Số người xem đồng thời (N) |
| `HOLD_SECONDS` | 300 | Thời gian mỗi người xem. `RAMP + HOLD` phải nhỏ hơn 1500 giây vì token hết hạn sau 30 phút |
| `RAMP_SECONDS` | 60 | Khoảng thời gian rải việc mở phiên của N người |
| `FETCH_SEGMENTS` | 1 | Đặt 0 để không tải segment (chỉ test API, tiết kiệm băng thông CDN) |
| `QUALITY` | rendition đầu tiên | Ví dụ `720p` |
| `USER_PREFIX`, `USER_DOMAIN`, `USER_PASSWORD` | `loadtest`, `aicinema.test`, `Loadtest@123` | Tài khoản test |
| `REGISTER` | 0 | Đặt 1 để tự đăng ký tài khoản còn thiếu |
| `LOAD_ZONE` | `amazon:sg:singapore` | Vùng phát tải, chỉ dùng với `k6 cloud run` |
| `DEVICE_PLATFORM` | ANDROID | Phải nằm trong `DEVICE_ALLOWED_PLATFORMS` |

## Đọc kết quả (bằng chứng)

- `streams_opened` = số luồng mở thành công. Bằng chứng đạt khi giá trị này bằng N.
- `stream_start_ok` > 99%, `heartbeat_ok` > 99%.
- `segment_stall` < 1%: tỉ lệ segment tải lâu hơn thời lượng của chính nó, tức người xem sẽ bị giật.
- p95 của `session_open`, `heartbeat`, `master_playlist`, `variant_playlist` và `time_to_first_segment`.
- Khi kết thúc, k6 in bảng tổng kết và ghi file JSON vào `loadtest/results/` (thư mục đã gitignore). Mọi threshold đều có dấu ✓ nghĩa là đạt.
