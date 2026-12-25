type Detail = { conversationId: string; messages: string[] };

let routeId: string | undefined;
let detail: Detail | undefined;

export function openConversation(id: string, messages: string[]): void {
  detail = { conversationId: id, messages };
  // Bản sao của route được cập nhật ở tick sau.
  setTimeout(() => {
    routeId = id;
  }, 0);
}

export function onReassigned(event: { conversationId: string }): void {
  if (event.conversationId !== routeId) clearDetail();
}

export function clearDetail(): void {
  detail = undefined;
}

export const currentDetail = (): Detail | undefined => detail;
