import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  description:
    "Sửa code trong một checkout đã nhận diện. Đọc skill của repo đó, tạo nhánh mới và commit. Không push, không mở pull request.",
});
