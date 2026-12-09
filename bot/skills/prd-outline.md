---
description: Dùng khi lập, cập nhật, hoặc đọc một PRD Lark song ngữ. Mỗi heading con dưới đúng mục cha là một thẻ có từ khóa. Tách bản tiếng Trung và bản tiếng Anh, rồi ghi thay đổi theo từng thẻ.
---

# Mục lục PRD song ngữ

Đọc trang đã có trước. Heading trong nguyên văn bắt đầu bằng `#`. Đó là mục lục của trang, không phải câu yêu cầu.

## Chia mục

1. Heading cha có heading con thì mỗi heading con là một thẻ. Dòng `##` viết `mục cha / heading con`, ví dụ `标签 / 创建分类`. `标签 / 创建分类` và `快速回答 / 编辑分类` là hai thẻ.
2. Hai cột cùng tên heading trong một cha là một thẻ, không hai id. Cột phải, phần mô tả trường, là nguyên văn. Story chỉ liệt kê tên trường, không thành thẻ thứ hai.
3. Heading không có heading con thì cả heading đó là một thẻ. `##` giữ số và tên heading, ví dụ `1. 欢迎消息`. Trang không có heading thì một mục `Toàn trang`.
4. Một `###` là một heading con. Không gộp hai heading con vào một id. Thẻ đã có id thì giữ id. Thẻ mới lấy id kế tiếp, dạng `R` cộng số.

## Từ khóa

Mỗi thẻ có dòng `Từ khóa`. Ghi tên cha, tên heading, tên trường và ràng buộc nhìn thấy trong section đó. Giữ tiếng Trung và tiếng Anh. Thêm một cách gọi tiếng Việt. Ví dụ: `标签, 创建分类, category name, 50, uniqueness, phân loại`. Không chép cả đoạn nguyên văn vào dòng này.

## Tách ngôn ngữ

1. Dòng có chữ Hán thuộc bản zh. Dòng chữ Latinh không có chữ Hán thuộc bản en.
2. Cùng một ý có cả hai bản thì viết hai khối `#### zh` và `#### en`. Không đặt cả hai vào một khối.
3. Trang chỉ có một bản thì chỉ viết bản đó.
4. `Yêu cầu` là một câu tiếng Việt nói điều của đúng heading con đó. Không chép nguyên văn vào câu đó. Không gộp hai heading con vào một câu.
5. URL, tên nút, và tên trường giữ nguyên trong bản của nó.

## Thay đổi

So với mục lục cũ, không so với trí nhớ.

- Thêm: id, tên mục, bản nào có nguyên văn.
- Sửa: id, tên mục, và chỗ đổi. Nếu chỉ đổi chỗ trong mục lục, ghi mục cũ và mục mới.
- Bỏ: id và tên mục. Chỉ ghi bỏ khi trang mới không còn yêu cầu đó.

Mỗi ý một dòng. Không kể lại cả tài liệu.
