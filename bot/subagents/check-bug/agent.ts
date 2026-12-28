import { defineAgent } from "@grok/agent-sdk";
import { roleModel } from "../../lib/claude-models";

export default defineAgent({
  description:
    "Điều tra bug chưa có log: soi link, id và dữ liệu khách đưa, đọc source FE và BE của repo đã nhận diện, đưa giả thuyết có file và dòng, rồi chứng minh bằng check-log hoặc so link.",
  ...roleModel("check-bug"),
});
