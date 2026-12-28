// 共享类型定义：角色、消息、分析结果结构

export type Role = 'ADMIN' | 'TEACHER' | 'STUDENT';

export type MessageType = 'PEER' | 'AI';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: Role;
}

export interface JwtPayload {
  id: string;
  role: Role;
}

// 被引用消息的快照（随引用消息落库，展示时不依赖原消息存在）
export interface MessageQuote {
  id: string;
  senderName: string;
  content: string;
  hasImage: boolean;
  /** 被引用消息为文档附件时的原始文件名（旧快照无此字段） */
  fileName?: string | null;
}

// 单个聊天附件（服务端已校验存储名，防路径穿越）
export interface ChatAttachment {
  /** 服务端存储名（uploads/chat/ 下） */
  path: string;
  /** 用户侧原始文件名（气泡展示用） */
  origName: string | null;
}

// 单条表情回应（微信式消息表态；同一用户对同一消息可有多个不同表情）
export interface ChatReaction {
  emoji: string;
  userId: string;
  userName: string;
}

// 实时聊天消息（落库后广播的形态）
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
  /** 附件列表（服务端已归一化：新消息读 attachments 列，旧消息由 filePath 回退；无附件为空数组） */
  attachments: ChatAttachment[];
  quote: MessageQuote | null;
  /** 表情回应列表（无回应为空数组） */
  reactions: ChatReaction[];
  /** 撤回时间（null=未撤回）；撤回后 content/filePath 已清空 */
  recalledAt: string | null;
  createdAt: string;
}

// Socket.IO 事件负载
export interface JoinGroupPayload {
  groupId: string;
}

// 消息被引用时对原作者的提醒（发到其私有房间 user:<id>）
export interface QuoteNotifyPayload {
  /** 引用产生的新消息 id */
  messageId: string;
  /** 被引用的原消息 id（前端跳转定位用） */
  quotedMessageId: string;
  groupId: string;
  classroomId: string;
  /** 引用者姓名 */
  fromName: string;
  /** 被引用内容摘要 */
  snippet: string;
}

export interface SendPeerMessagePayload {
  groupId: string;
  documentId: string | null;
  content: string;
  filePath?: string | null;
  /** 附件原始文件名（随 filePath 一起校验存储） */
  fileOrigName?: string | null;
  /** 多附件数组（新客户端；优先于 filePath，两者都没有时回退 filePath） */
  files?: { path: string; origName?: string | null }[] | null;
  /** 引用的消息 id（须为同小组的 PEER 消息） */
  quoteId?: string | null;
}

export interface SendAiMessagePayload {
  groupId: string;
  documentId: string | null;
  content: string;
  filePath?: string | null;
  fileOrigName?: string | null;
  /** 多附件数组（新客户端；优先于 filePath，两者都没有时回退 filePath） */
  files?: { path: string; origName?: string | null }[] | null;
}

// 撤回自己的小组消息（仅 PEER，2 分钟内）
export interface RecallMessagePayload {
  messageId: string;
}

// 消息表情回应（微信式：同一表情再点一次为取消）
export interface ToggleReactionPayload {
  messageId: string;
  emoji: string;
}

// 分析聚合返回结构
export interface WordCloudItem {
  text: string;
  value: number;
}

export interface GroupCompareItem {
  groupId: string;
  name: string;
  peer: number;
  ai: number;
  active: number; // 活跃成员数
  memberCount: number;
  notes: number; // 组内学生的笔记总数（含普通笔记/高亮/划线）
}

export interface PersonalProfileItem {
  userId: string;
  name: string;
  groupName: string;
  peer: number;
  ai: number;
  notes: number; // 学习笔记数（含普通笔记/高亮/划线）
  tier: SpeakTier; // 小组发言层级（按课堂内发言数百分位分档）
}

// 发言层级：按课堂内小组讨论（PEER）发言数百分位分档，供教师分组参考
// silent = 未发言（0 条，不参与排名）；其余按「发言数严格大于该生的人数 / 发言学生总数」
// 划入 top15 / top15_40 / top40_60 / top60_90 / bottom10 五档（并列同名次取同一档）
export type SpeakTier = 'top15' | 'top15_40' | 'top40_60' | 'top60_90' | 'bottom10' | 'silent';

// 发言层级条目（轻量接口 /analytics/:id/speak-tiers，含未分组学生）
export interface SpeakTierItem {
  userId: string;
  name: string;
  count: number; // 发言条数（历史课堂或本次课堂，取决于 source）
  tier: SpeakTier;
}

// 发言层级接口响应：新课堂分组参考用的标签来自历史课堂表现
export interface SpeakTiersResult {
  source: 'history' | 'current'; // history=按最近历史课堂发言分档；current=无历史课堂时退回本次课堂
  historyClassroomCount: number; // 参与统计的历史课堂数（最多 2）
  items: SpeakTierItem[];
}

export interface TimelineItem {
  time: string;
  peer: number;
  ai: number;
}

export interface InteractionNode {
  id: string;
  name: string;
  group: string;
  value: number;
}

export interface InteractionLink {
  source: string;
  target: string;
  value: number;
}

export interface QuestionLogItem {
  id: string;
  senderId: string;
  senderName: string;
  /** 提问时所在组已被删除（重新分组）时为 null */
  groupName: string | null;
  documentTitle: string | null;
  content: string;
  createdAt: Date;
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
  createdAt: Date;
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
    nodes: InteractionNode[];
    links: InteractionLink[];
  };
  questions: QuestionLogItem[];
  interactions: InteractionLogItem[];
}
