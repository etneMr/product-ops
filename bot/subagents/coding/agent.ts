import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  description:
    "Đọc repo đã nhận diện và viết bản giao cho AI chạy trong repo đó: chế độ, nguyên nhân sơ bộ, file, tiêu chí xong, lệnh kiểm tra. Không sửa code, không chạy shell.",
});
