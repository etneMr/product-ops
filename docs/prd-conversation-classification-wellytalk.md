# WellyTalk — Rule phân loại conversation và đối chiếu PRD

Cập nhật ngày 28/12/2026 sau khi khôi phục kho PRD và tra bằng vai cửa ngõ product-ops trên Codex.

**Tính chất:** tổng hợp PRD đã có; không phải PRD mới được duyệt. Nội dung này thay thế bản nháp trước khi có kết nối kho. Trạng thái production bên dưới là trạng thái được kho ghi nhận khi đồng bộ, chưa xác minh deployment trực tiếp ngày 28/12.

## 1. Kết quả khôi phục kết nối

- `product-ops` mặc định gọi `http://127.0.0.1:8790`; token PRD đã có.
- Docker Desktop chưa chạy, PostgreSQL không truy cập được; REST/MCP PRD cũng chưa chạy.
- Đã bật Docker Desktop, chạy `docker compose up -d --wait` trong repo rag-be, rồi chạy `.venv/bin/prd serve`.
- Kiểm tra lại: `/health/ready` trả HTTP 200, database và embedding đều sẵn sàng; API có token trả HTTP 200; MCP không token trả HTTP 401.
- Client `createPrdSearch` có sẵn trong product-ops tìm kiếm thành công và trả 8 nhóm kết quả.
- Codex dùng đăng nhập ChatGPT sẵn có, cấu hình MCP truyền riêng cho mỗi tiến trình tạm. Không đổi cấu hình Claude chung, không sao chép hoặc in token đăng nhập.
- Đã chạy hai lượt: tra chung ba loại; tra bổ sung riêng Other. Bằng chứng là các lời gọi MCP thực tế, không chỉ dựa vào câu trả lời cuối của model.

Đây là khôi phục vận hành trên máy hiện tại. Chưa cài cơ chế tự chạy sau reboot hoặc sau khi đóng server; nếu dừng Docker/server thì kết nối lại mất. Không cần sửa code tìm kiếm hay thay token để giải quyết sự cố này.

## 2. Nguồn PRD và phạm vi áp dụng

Nguồn chính: [PRD 26.1.12 — Báo cáo / Tổng chat / Các thẻ tổng quan](https://cj62s8fxu2l.sg.larksuite.com/wiki/CrKxwNM3liDsabkNcPPlEKb5gXg#GCFvdDqS6oxMv5xFnGAlT4big1c).

- Kho ghi bản 26.1.12 đã lên production; story phát hành 14661369 có bước kiểm thử production hoàn tất ngày 25/11/2026.
- Nguồn được đồng bộ ngày 22/12/2026 lúc 19:05 UTC, tương ứng 23/12 lúc 02:05 giờ Việt Nam.
- PRD chỉ đặc tả cách tính cho Widget trong mục này.
- Chưa đối chiếu code đang deploy hoặc đồng bộ lại trạng thái Meegle trong lượt này.

Nguồn thay đổi: [Ticket 16781560 — Điều chỉnh thống kê Missed conversation](https://project.larksuite.com/onjs37/story/detail/16781560). Kho ghi **chưa lên production**, đang ở bước review kỹ thuật, có phần **chưa xác nhận**. Lần đồng bộ: 22/12/2026 lúc 19:06 UTC.

## 3. Bảng phân biệt

| Loại | Rule theo nguồn đã lên production | Thời điểm xét |
| --- | --- | --- |
| Other conversation | Chưa tìm thấy định nghĩa trong các nguồn đã kiểm tra | Chưa xác định |
| Valid — AI | Đã chuyển AI, chưa chuyển người; visitor ≥3 tin, AI ≥3 tin; tin cuối trước khi đóng do AI gửi; không tính tin automation | Hội thoại đã đóng |
| Valid — người | Đã chuyển người; visitor ≥1 tin, agent người ≥1 tin; tin cuối trước khi đóng do agent người gửi; không tính tin automation | Hội thoại đã đóng |
| Missed — AI | Đã chuyển AI, chưa chuyển người; visitor ≥1 tin hợp lệ; tin cuối trước khi đóng là tin hợp lệ của visitor; từ lúc chuyển AI đến đóng >30 giây | Hội thoại đã đóng |
| Missed — người | Đã chuyển người; visitor ≥1 tin hợp lệ; tin cuối trước khi đóng là tin hợp lệ của visitor; từ lúc chuyển tới agent người cuối cùng đến đóng >30 giây | Hội thoại đã đóng |

Nguồn: [PRD 26.1.12, các thẻ tổng quan](https://cj62s8fxu2l.sg.larksuite.com/wiki/CrKxwNM3liDsabkNcPPlEKb5gXg#GCFvdDqS6oxMv5xFnGAlT4big1c).

Các điều kiện trên là điều kiện đồng thời. **Đúng 30 giây chưa thỏa điều kiện “hơn 30 giây”.** Rule Missed hiện được ghi trong PRD không chỉ kiểm tra việc agent từng trả lời hay chưa; còn xét người gửi tin cuối.

## 4. Tin nhắn hợp lệ trong định nghĩa Missed

Theo [cùng mục PRD 26.1.12](https://cj62s8fxu2l.sg.larksuite.com/wiki/CrKxwNM3liDsabkNcPPlEKb5gXg#GCFvdDqS6oxMv5xFnGAlT4big1c):

| Người gửi | Các tin được tính hợp lệ |
| --- | --- |
| Visitor | Emoji, text, ảnh, file, biểu mẫu visitor nộp |
| Agent người | Emoji, text, ảnh, file, tin gửi biểu mẫu |
| AI | Emoji, text, ảnh, file |

Automation, ghi chú, tin đã thu hồi và tin gửi thất bại không phải tin hợp lệ.

Phạm vi của bảng này là định nghĩa tin hợp lệ đi kèm Missed. Mục Valid nêu rõ loại trừ automation; không tự mở rộng mọi chi tiết còn thiếu của Valid bằng suy đoán.

## 5. Thống kê và chuyển giao

Theo [PRD 26.1.12, các thẻ tổng quan](https://cj62s8fxu2l.sg.larksuite.com/wiki/CrKxwNM3liDsabkNcPPlEKb5gXg#GCFvdDqS6oxMv5xFnGAlT4big1c):

- Total conversation gồm hội thoại đã vào hệ thống CS và đi vào luồng AI/người, bao gồm cả đang mở và đã đóng.
- Total, Valid và Missed của phần này thống kê theo **thời gian tạo conversation**.
- Theo chiều agent, Total và Valid tính cho agent được phân công cuối cùng; agent từng được phân công trước đó không được tính.
- Missed quy cho agent phụ trách chính cuối cùng; không quy cho agent trung gian.
- Với Missed người, mốc thời gian là lúc chuyển đến agent người cuối cùng, không phải mặc định từ tin visitor đầu tiên.
- Valid Widget bằng Valid AI cộng Valid người; Missed Widget bằng Missed AI cộng Missed người.

Không được tự đặt `Other = Total - Valid - Missed`: PRD chưa xác nhận phép tính này, và Total còn chứa conversation đang mở.

## 6. Other conversation: kết quả tra bổ sung

Đã tra riêng nhãn tiếng Anh cùng các biến thể ngôn ngữ và đọc các mục liên quan đến danh sách, hội thoại và lịch sử. **Chưa tìm thấy định nghĩa đủ để xác định Other là một loại phân loại, bộ lọc hay số còn lại.** Lượt tìm riêng có cảnh báo khớp yếu.

Các mục đã đối chiếu gồm:

- [PRD 26.1.6 — Tất cả bản ghi](https://cj62s8fxu2l.sg.larksuite.com/wiki/QbbowkCHziaIHJkvIYslcuTOgOf#QxUidSN0rowGb0xuVeXl4OdMgtg): mô tả danh sách đã đóng và bộ lọc Missed.
- [PRD 26.1.6 — Liên kết hội thoại](https://cj62s8fxu2l.sg.larksuite.com/wiki/QbbowkCHziaIHJkvIYslcuTOgOf#K1jAdbH9uo47dSxDywolsFUKgSg): mô tả danh sách lịch sử.

Các mục trên không đủ chứng minh ý nghĩa nhãn Other. Không tự coi Other là spam, hội thoại rỗng hoặc mọi hội thoại không Valid/Missed.

**Đề xuất bổ sung PRD, chưa phải rule hiện hành:** nếu sản phẩm cần một nhãn Other bên cạnh Valid/Missed, cần chốt cùng đơn vị tính và cùng phạm vi trạng thái. Có thể xem xét nhóm “đã đóng nhưng không thỏa Valid hoặc Missed”; conversation đang mở phải được đặc tả riêng. Cần xác nhận tên nhãn, mục đích và ngoại lệ trước khi dùng đề xuất này.

## 7. Thay đổi Missed chưa lên production

[Ticket 16781560](https://project.larksuite.com/onjs37/story/detail/16781560) đề xuất thay một phần rule hiện hành:

| Nội dung | Quy tắc trong ticket, chưa lên production |
| --- | --- |
| Điều kiện chính | Đã chuyển người; visitor ≥1 tin hợp lệ; đến lúc đóng yêu cầu chưa có phản hồi công khai hợp lệ từ người hoặc AI |
| Ngưỡng | Đạt FRT cấu hình ở SLA website; chưa có thì mặc định 5 phút |
| Quan hệ với SLA | Chỉ dùng giá trị thời gian FRT, không dùng kết quả đạt/trượt SLA |
| Bắt đầu đếm | Lúc tin hợp lệ đầu tiên vào luồng phục vụ người: tin đến trước chuyển người thì lấy lúc chuyển; tin đến sau thì lấy lúc tin đến |
| Chuyển giao | Không đặt lại đồng hồ khi đổi agent, đổi nhóm hoặc visitor nhắn thêm |
| Trả lời trễ | Có phản hồi hợp lệ trước lúc đóng thì không Missed, dù đã quá ngưỡng |
| Loại trừ | Automation, thông báo hệ thống, ghi chú nội bộ không tính là phản hồi hợp lệ |
| Số lần đếm | Tối đa một lượt cho cùng conversation |

Phần quy trách nhiệm cá nhân có dấu hỏi và cảnh báo chưa xác nhận. Không trình bày như quyết định đã chốt. Không dùng ngưỡng 5 phút để thay rule >30 giây trong cột hiện hành khi kho chưa ghi nhận phát hành.

## 8. Ví dụ và case kiểm thử suy ra từ PRD

Đây là diễn giải để kiểm thử đặc tả; **chưa chạy test trên sản phẩm**.

| Case | Kịch bản | Kết quả theo rule đã lưu |
| --- | --- | --- |
| TC01 | Đã đóng, chuyển người; visitor 1 tin, người 1 tin; người gửi cuối | Valid người, giả thiết các tin không phải automation |
| TC02 | Đã đóng, chỉ AI; visitor 3 tin, AI 3 tin; AI gửi cuối | Valid AI, giả thiết các tin không phải automation |
| TC03 | Đã đóng, chỉ AI; visitor 2 tin, AI 2 tin; AI gửi cuối | Không đạt ngưỡng Valid AI; chưa có cơ sở gán Other |
| TC04 | Đã đóng, chuyển người; visitor có tin hợp lệ cuối; đóng sau khi gán người cuối 31 giây | Missed người |
| TC05 | Như TC04 nhưng đúng 30 giây | Chưa đạt điều kiện thời gian của Missed |
| TC06 | Người đã trả lời, visitor hỏi tiếp và là người gửi cuối; đóng sau khi gán người cuối >30 giây | Vẫn thỏa Missed nếu đủ các điều kiện còn lại; không đồng nghĩa “agent chưa từng trả lời” |
| TC07 | Hội thoại đang mở | Có thể thuộc Total nếu đã vào luồng phục vụ; chưa Valid/Missed theo rule này |
| TC08 | Visitor không có bất kỳ tin hợp lệ nào | Không thỏa điều kiện Missed |
| TC09 | Visitor chỉ nộp biểu mẫu | Biểu mẫu được tính là tin visitor hợp lệ khi xét Missed; cần kiểm tra các điều kiện còn lại |
| TC10 | Chỉ có lời chào automation, không có phản hồi người/AI | Automation không thay thế điều kiện tin agent |
| TC11 | AI xử lý rồi chuyển người | Không dùng nhánh chỉ AI; kiểm tra nhánh người |
| TC12 | A giữ lâu, chuyển B, đóng sau B đúng 20 giây; visitor gửi cuối | Chưa đạt điều kiện >30 giây của Missed người hiện hành |
| TC13 | Conversation tạo ngày trước, đóng ngày sau | Dữ liệu báo cáo nêu trên thuộc ngày tạo, không mặc định ngày đóng |
| TC14 | Đóng rồi mở lại cùng ID | Nguồn đã đọc chưa đủ đặc tả cách tính lại |

Nguồn suy ra: [PRD 26.1.12](https://cj62s8fxu2l.sg.larksuite.com/wiki/CrKxwNM3liDsabkNcPPlEKb5gXg#GCFvdDqS6oxMv5xFnGAlT4big1c).

## 9. Điểm còn thiếu cần chốt

1. Định nghĩa chính thức và màn hình cụ thể có nhãn Other.
2. Cách tính lại khi mở lại cùng conversation ID.
3. Cách xử lý tin hệ thống khi xác định tin cuối cho rule hiện hành.
4. Chi tiết loại tin được đếm ở Valid ngoài điều kiện loại trừ automation đã ghi rõ.
5. Trạng thái phát hành mới hơn lần đồng bộ nguồn ngày 22/12.
6. Quy trách nhiệm cá nhân của ticket Missed mới, đang được đánh dấu chưa xác nhận.

## 10. Bằng chứng và kiểm tra

Dẫn chứng gốc và lời gọi MCP được giữ trong `rag-be/var/reports/conversation-rules-20261228/`, không đưa nguyên văn PRD vào repo để commit.

- `gateway-answer.md`, `gateway-events.ndjson`: tra Valid/Missed và thay đổi liên quan.
- `other-answer.md`, `other-events.ndjson`: tra bổ sung Other.
- `host-client-passages.json`: client PRD gốc của product-ops đã đọc được dữ liệu.

`npm run check` và `npm run validate` đạt; validate có cảnh báo môi trường khi chạy ngoài wrapper nạp `.env.local`. Không thay logic host, không thêm dependency, không sửa cấu hình Claude, không commit/push.
