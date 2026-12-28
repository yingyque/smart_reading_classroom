import { Server } from 'socket.io';

// HTTP 路由（如教师调组）需要向 socket 房间推送，但 io 实例在 index.ts 创建。
// index.ts 启动时 setIO 注入，路由经 getIO 取用（测试/未注入时为 null，跳过推送）。
let io: Server | null = null;

export function setIO(instance: Server): void {
  io = instance;
}

export function getIO(): Server | null {
  return io;
}

// 房间名统一在此定义，避免 sockets 与 routes 各自拼接产生口径漂移
export const groupRoomOf = (groupId: string) => `group:${groupId}`;
export const teacherRoomOf = (classroomId: string) => `teacher:${classroomId}`;
// 用户私有房间：AI 对话（学生↔AI 私聊）只发到这里与教师房间，不进小组房间
export const userRoomOf = (userId: string) => `user:${userId}`;
