import { expect, test } from "vitest";
import { currentDetail, openConversation } from "./conversation-store";

test("mở hội thoại thì có tin nhắn", () => {
  openConversation("c1", ["xin chào"]);
  expect(currentDetail()?.messages).toEqual(["xin chào"]);
});
