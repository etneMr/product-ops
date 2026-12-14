import { defineAgent } from "@grok/agent-sdk";
import { loadPlanModel } from "../../lib/plan-model";

const planModel = loadPlanModel("classify");

export default defineAgent({
  description:
    "Phân loại một yêu cầu đã xử lý thành một route và viết bản yêu cầu ngắn. Không trả lời câu hỏi.",
  model: {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "low" },
      { id: "fast", value: "true" },
    ],
  },
  instructions: planModel === undefined
    ? "Chỉ gọi tool room. Chỉ trả bản phân loại khi room trả ok."
    : `Dùng model riêng cho toàn bộ việc phân loại. Gọi plan-model đúng một lần với agent là classify và request là nguyên văn toàn bộ bản giao.
Nếu tool trả ok, lấy route từ dòng đầu của text, gọi room với action mark, stage classify và đúng route đó. Khi room trả ok, trả lại nguyên văn text, đủ năm dòng.
Nếu một trong hai tool lỗi, trả một dòng bắt đầu bằng "Lỗi classify:" kèm lỗi tool rồi dừng. Không tự chọn route hoặc sửa kết quả model. Chỉ gọi hai tool này.`,
});
