import { defineAgent } from "@grok/agent-sdk";
import { roleModel } from "../../lib/claude-models";

export default defineAgent({
  description:
    "Đọc repo đã nhận diện và viết bản giao cho AI chạy trong repo đó: chế độ, đường chạy thật, nguyên nhân sơ bộ, file, tiêu chí nghiệm thu nguyên văn, lệnh kiểm tra. Không sửa code, không chạy shell.",
  ...roleModel("coding"),
});
