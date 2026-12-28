export type Role = 'ADMIN' | 'TEACHER' | 'STUDENT';
export type MessageType = 'PEER' | 'AI';

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
}

// 被引用消息的快照（服务端随引用消息落库并返回）
export interface MessageQuote {
  id: string;
  senderName: string;
  content: string;
  hasImage: boolean;
  /** 被引用消息为文档附件时的原始文件名（旧快照无此字段） */
  fileName?: string | null;
}

// 消息被引用时收到的提醒（服务端 quote:notify 事件）
export interface QuoteNotify {
  messageId: string;
  quotedMessageId: string;
  groupId: string;
  classroomId: string;
  fromName: string;
  snippet: string;
}

// 聊天附件（服务端已归一化：多附件取 attachments 数组，旧消息回退 filePath）
export interface ChatAttachment {
  /** 服务端存储文件名（uploads/chat/ 下，防路径穿越校验过的） */
  path: string;
  /** 原始文件名（气泡展示用；缺失为 null） */
  origName: string | null;
}

// 单条表情回应（微信式消息表态）
export interface ChatReaction {
  emoji: string;
  userId: string;
  userName: string;
}

export interface ChatMessage {
  id: string;
  type: MessageType;
  classroomId: string;
  /** 组被删（重新分组/单组删除）后为 null（消息归档保留） */
  groupId: string | null;
  documentId: string | null;
  senderId: string;
  senderName: string;
  isAiReply: boolean;
  content: string;
  filePath: string | null;
  /** 附件原始文件名（无附件时为 null） */
  fileOrigName: string | null;
  /** 附件数组（服务端归一化，无附件为空数组；旧服务端响应可能缺省，展示层需回退 filePath） */
  attachments?: ChatAttachment[];
  quote: MessageQuote | null;
  /** 表情回应列表（服务端归一化；无回应为空数组，旧响应可能缺省） */
  reactions?: ChatReaction[];
  /** 撤回时间（null=未撤回）；撤回后 content/filePath 为空 */
  recalledAt: string | null;
  createdAt: string;
}

export interface Classroom {
  id: string;
  name: string;
  code: string;
  groupCount: number;
  createdAt: string;
  _count?: { groups: number; documents: number };
}

export interface GroupMemberLite {
  id: string;
  userId: string;
  user: { id: string; name: string };
}

export interface Group {
  id: string;
  name: string;
  classroomId: string;
  classroomName?: string;
  members: GroupMemberLite[];
}

export interface DocumentLite {
  id: string;
  title: string;
  fileType: string;
  fileName?: string;
  createdAt: string;
}

export interface DocumentDetail extends DocumentLite {
  content: string;
}

// 学生学习笔记（学生端视角：本人 + 组内互见）
export interface NoteItem {
  id: string;
  /** 作者 id（组内互见后区分归属） */
  userId?: string;
  studentName?: string;
  /** 是否本人笔记（本人可编辑删除，组员只读） */
  mine?: boolean;
  documentId: string | null;
  documentTitle: string | null;
  content: string;
  kind?: 'text' | 'highlight' | 'underline' | 'remark';
  quote?: string | null;
  page?: number | null;
  rects?: string | null;
  color?: string | null;
  createdAt: string;
  updatedAt: string;
}

// 教师端查看的学生笔记（分析看板用）
export interface NoteLogItem extends NoteItem {
  userId: string;
  studentName: string;
}

export interface WordCloudItem {
  text: string;
  value: number;
}

export interface GroupCompareItem {
  groupId: string;
  name: string;
  peer: number;
  ai: number;
  active: number;
  memberCount: number;
  notes: number;
}

// 发言层级：按课堂内小组讨论发言数百分位分档（silent = 未发言）
export type SpeakTier = 'top15' | 'top15_40' | 'top40_60' | 'top60_90' | 'bottom10' | 'silent';

// 发言层级条目（教师分组管理页用，含未分组学生）
export interface SpeakTierItem {
  userId: string;
  name: string;
  count: number;
  tier: SpeakTier;
}

// 发言层级接口响应：分组标签基于历史课堂（source='history'）或本次课堂（无历史时）
export interface SpeakTiersResult {
  source: 'history' | 'current';
  historyClassroomCount: number;
  items: SpeakTierItem[];
}

export interface PersonalProfileItem {
  userId: string;
  name: string;
  groupName: string;
  peer: number;
  ai: number;
  notes: number;
  tier: SpeakTier;
}

export interface TimelineItem {
  time: string;
  peer: number;
  ai: number;
}

export interface QuestionLogItem {
  id: string;
  senderId: string;
  senderName: string;
  /** 提问时所在组已被删除（重新分组）时为 null */
  groupName: string | null;
  documentTitle: string | null;
  content: string;
  createdAt: string;
  /** 与该提问配对的 AI 回复内容（未收到回复时为 null） */
  aiReply: string | null;
}

// 小组互动记录（学生间聊天原文）；提问记录额外携带配对的 AI 回复，两者结构不再相同
export interface InteractionLogItem {
  id: string;
  senderId: string;
  senderName: string;
  /** 发言时所在组已被删除（重新分组）时为 null */
  groupName: string | null;
  documentTitle: string | null;
  content: string;
  createdAt: string;
}

export interface AnalyticsResult {
  peerMessageCount: number;
  aiUsageCount: number;
  activeGroupCount: number;
  participantCount: number;
  wordCloud: WordCloudItem[];
  groupCompare: GroupCompareItem[];
  personalProfiles: PersonalProfileItem[];
  timeline: TimelineItem[];
  network: {
    nodes: { id: string; name: string; group: string; value: number }[];
    links: { source: string; target: string; value: number }[];
  };
  questions: QuestionLogItem[];
  interactions: InteractionLogItem[];
}
