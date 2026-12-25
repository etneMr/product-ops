---
description: Dùng khi người dùng hỏi ô nhập, input, trường, hoặc dialog của một màn hình. Trả cây markdown tiếng Anh theo cột phải của đúng mục cha. Không dùng cho câu lúc chạy, điều kiện, hoặc cập nhật mục lục.
---

# Ô nhập và dialog

Đọc skill này khi câu hỏi là ô nhập, input, trường, hoặc dialog của một màn hình. Câu về lúc chạy, điều kiện, hoặc cập nhật mục lục không dùng skill này. Những câu đó giữ cách trả lời hiện tại.

Mục lục và phần thay đổi không phải nguồn của câu trả lời này. Câu `Yêu cầu` gộp nhiều ô. Nguyên văn trong mục lục bị trải phẳng. Hai mục cha có thể trùng tên heading. Không lấy ba chỗ đó để đối chiếu ô.

## Đọc tài liệu

1. Kho PRD dùng được: dựng cây từ `get_requirement` `view` `fields` theo skill `prd-lookup`. Mỗi dòng thụt là ràng buộc của dòng trên nó. Không gọi `prd-table`, không gọi `lark`. Kho không dùng được: gọi `find`, thẻ có nguyên văn section thì dựng cây từ nguyên văn đó, không mở lại cả wiki.
2. Khi kho không dùng được và thẻ chưa có nguyên văn, gọi `lark` `document` với `scope` `outline`. Outline phải có block id. Không tải cả docx. Không truyền `keyword`.
3. Chọn mục cha chứa màn hình được hỏi. Cùng một heading con có thể nằm dưới hai mục cha, nên không tìm keyword trần. Trang Labels là ví dụ: `创建分类` nằm cả trong `标签` và `快速回答`. Câu Inbox Labels chỉ lấy mục cha `标签`.
4. Gọi `lark` `document` với `scope` `section` và block id của mục cha đó. Chỉ đọc section này.
5. Story chỉ liệt kê tên trường, như story đếm ký tự. Story không phải đặc tả. Lấy phần mô tả trường ở cột phải của heading đó.

## Trả lời

Cả reply là tiếng Anh. Không mở đầu: ký tự đầu tiên của reply là `#`. Tên trong câu hỏi khác tên trong PRD thì nói ở dòng nguồn cuối reply. Không mã R. Không dòng `Sát ý`.

- Một `#` là một dialog trên trang, theo thứ tự trang. Tên dialog dịch sang tiếng Anh.
- Mỗi ô là `- **Field name**`. Dòng con là ràng buộc của đúng ô đó: Required, loại control, độ dài, Uniqueness, autofill, lỗi. Dịch từng dòng. Không gộp hai ô vào một câu.
- Giữ mọi ô trong phần mô tả trường của heading đó, kể cả ô chọn và checkbox. Bỏ cột ảnh. Câu chỉ xin ô nhập thì không kể nút và toast.
- Không lấy bullet của mục cha khác.
- Cuối reply là một dòng nguồn: `Source: <link ở dòng Cite as> · On production: yes, not yet, or unknown`. Kho báo `UNRESOLVED`, `low_confidence`, hay luật đã bị ticket thay thì thêm một dòng tiếng Anh nói điều đó. Lấy từ `find` thì dòng nguồn là link của thẻ và `Saved outline, PRD service unavailable; may be out of date`.

Khuôn dưới đây chỉ là ví dụ hình, lấy từ cột phải của một dialog. Không phải danh sách heading cố định, và không áp cho mọi màn hình.

```markdown
# Create Category

- **Category Name**
  - Required
  - Text input box
  - Maximum 50 characters allowed
  - **Uniqueness:** Unique among all tag categories of the current CID. The name after deletion can be ignored
```
