// 滚动位置记忆（组件外存储）：列表切走/卸载再回来时，恢复上次停留的位置。
// key 由调用方自定义（如 `${groupId}|${tab}`、`notes|${classroomId}`），会话内有效。
const memory = new Map<string, number>();

export function getScrollPos(key: string): number | undefined {
  return memory.get(key);
}

export function saveScrollPos(key: string, pos: number): void {
  memory.set(key, pos);
}
