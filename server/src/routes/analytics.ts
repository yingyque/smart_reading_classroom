import { Router, Response } from 'express';
import { prisma } from '../lib/prisma';
import { authRequired, roleRequired, AuthedRequest } from '../middleware/auth';
import { buildAnalytics, speakTiersForClassroom } from '../services/analyticsService';
import { parseChatAttachments, parseChatReactions } from './chat';

const router = Router();

// 简单的短 TTL 缓存，避免频繁全量聚合
const cache = new Map<string, { at: number; data: unknown }>();
const TTL = 5000;

// 课堂分析看板数据
router.get('/:classroomId', authRequired, async (req: AuthedRequest, res: Response) => {
  const key = req.params.classroomId;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) {
    return res.json(hit.data);
  }
  const data = await buildAnalytics(key);
  cache.set(key, { at: Date.now(), data });
  return res.json(data);
});

// 发言层级标签（教师分组参考）：按学生「历史课堂」的发言表现分档，贴到当前课堂的学生卡片上。
// 口径与「一键随机分组」混编一致（见 services/analyticsService.speakTiersForClassroom）。
router.get(
  '/:classroomId/speak-tiers',
  authRequired,
  roleRequired('TEACHER'),
  async (req: AuthedRequest, res: Response) => {
    const classroom = await prisma.classroom.findUnique({
      where: { id: req.params.classroomId },
      select: { teacherId: true },
    });
    if (!classroom || classroom.teacherId !== req.user!.id) {
      return res.status(403).json({ error: '无权操作此课堂' });
    }
    const result = await speakTiersForClassroom(req.params.classroomId);
    if (!result) return res.status(404).json({ error: '课堂不存在' });
    return res.json(result);
  },
);

// 某小组历史消息，支持回看。
// 隐私规则：PEER 小组讨论组内共享；AI 对话属于学生与 AI 的私聊，仅提问者本人可见（教师经 Socket 实时监听）

// 引用快照 JSON 解析（坏数据按无引用处理）
function safeParseQuote(raw: string): { id: string; senderName: string; content: string; hasImage: boolean; fileName?: string | null } | null {
  try {
    const q = JSON.parse(raw) as { id?: unknown; senderName?: unknown; content?: unknown; hasImage?: unknown; fileName?: unknown };
    if (typeof q.id !== 'string' || typeof q.senderName !== 'string') return null;
    return {
      id: q.id,
      senderName: q.senderName,
      content: typeof q.content === 'string' ? q.content : '',
      hasImage: q.hasImage === true,
      fileName: typeof q.fileName === 'string' ? q.fileName : null,
    };
  } catch {
    return null;
  }
}

router.get('/:classroomId/messages/:groupId', authRequired, async (req: AuthedRequest, res: Response) => {
  const messages = await prisma.message.findMany({
    where: {
      classroomId: req.params.classroomId,
      groupId: req.params.groupId,
      OR: [{ type: 'PEER' }, { type: 'AI', senderId: req.user!.id }],
    },
    include: { sender: { select: { id: true, name: true } } },
    orderBy: { createdAt: 'asc' },
  });
  return res.json(
    messages.map((m) => ({
      id: m.id,
      type: m.type,
      classroomId: m.classroomId,
      groupId: m.groupId,
      documentId: m.documentId,
      senderId: m.senderId,
      senderName: m.isAiReply ? 'AI 助手' : m.sender.name,
      isAiReply: m.isAiReply,
      content: m.content,
      filePath: m.filePath,
      fileOrigName: m.fileOrigName,
      attachments: parseChatAttachments(m.attachments, m.filePath, m.fileOrigName),
      quote: m.quote ? safeParseQuote(m.quote) : null,
      reactions: parseChatReactions(m.reactions),
      recalledAt: m.recalledAt ? m.recalledAt.toISOString() : null,
      createdAt: m.createdAt.toISOString(),
    })),
  );
});

export default router;
