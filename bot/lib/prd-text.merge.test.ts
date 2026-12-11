import assert from "node:assert/strict";
import test from "node:test";
import { mergePrdDigest, parsePrdDigest, selectPrdDocument, summarizeMergedPut } from "./prd-text";

const catalog = `
Source: https://project.larksuite.com/onjs37/story/detail/16640855

# Tài liệu A

## Toàn trang

### R1
- Trạng thái: mới
- Yêu cầu: Việc A
- Từ khóa: a

#### nguồn
nội dung A

Source: https://project.larksuite.com/onjs37/story/detail/16637276

# Tài liệu B

## Toàn trang

### R2
- Trạng thái: mới
- Yêu cầu: Việc B
- Từ khóa: b

#### nguồn
nội dung B
`;

const story = `
Source: https://project.larksuite.com/onjs37/story/detail/16669446

# Tài liệu C

## Toàn trang

### R2
- Trạng thái: mới
- Yêu cầu: Việc C
- Từ khóa: c

#### nguồn
nội dung C
`;

test("gộp một tài liệu mới và giữ tài liệu cũ", () => {
  const existing = parsePrdDigest(catalog);
  const incoming = parsePrdDigest(story);
  const merged = mergePrdDigest(existing, incoming);
  assert.deepEqual(
    merged.rows.map((row) => row.id),
    ["R1", "R2", "R3"],
  );
  assert.equal(merged.rows[2]?.requirement, "Việc C");
  assert.equal(merged.rows[1]?.requirement, "Việc B");
  assert.match(summarizeMergedPut(merged, incoming), /Đã ghi 1 thẻ/);
  assert.match(summarizeMergedPut(merged, incoming), /Mục lục còn 3 thẻ/);
});

test("cùng link thì thay thẻ của tài liệu đó", () => {
  const existing = parsePrdDigest(catalog);
  const incoming = parsePrdDigest(`
Source: https://project.larksuite.com/onjs37/story/detail/16640855

# Tài liệu A

## Toàn trang

### R1
- Trạng thái: sửa
- Yêu cầu: Việc A đã sửa
- Từ khóa: a

#### nguồn
nội dung mới
`);
  const merged = mergePrdDigest(existing, incoming);
  assert.deepEqual(
    merged.rows.map((row) => `${row.id}:${row.requirement}`),
    ["R2:Việc B", "R1:Việc A đã sửa"],
  );
});

test("get theo URL chỉ lấy một tài liệu", () => {
  const rows = parsePrdDigest(catalog).rows;
  const picked = selectPrdDocument(rows, "https://project.larksuite.com/onjs37/story/detail/16637276");
  assert.ok(Array.isArray(picked));
  assert.equal(picked.length, 1);
  assert.equal(picked[0]?.id, "R2");
});

test("chuỗi $file không thành thẻ", () => {
  const parsed = parsePrdDigest("$file:/tmp/prd-digest.md");
  assert.equal(parsed.rows.length, 0);
});
