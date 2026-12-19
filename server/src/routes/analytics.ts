import { Router, Response } from 'express';
import { prisma } from '../lib/prisma';
import { authRequired, roleRequired, AuthedRequest } from '../middleware/auth';
import { buildAnalytics, computeSpeakTier } from '../services/analyticsService';
import { parseChatAttachments, parseChatReactions } from './chat';
import { SpeakTierItem } from '../types';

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

// 发言层级标签（教师分组参考）：课堂全体学生（含未分组）按小组讨论发言数分档。
// 轻量接口：一次 groupBy 聚合 + 学生名单，分组管理页拖拽分组时随选课堂刷新。
router.get(
  '/:classroomId/speak-tiers',
  authRequired,
  roleRequired('TEACHER'),
  async (req: AuthedRequest, res: Response) => {
    const classroomId = req.params.classroomId;
    const [grouped, workspaces] = await Promise.all([
      prisma.message.groupBy({
        by: ['senderId'],
        where: { classroomId, type: 'PEER', isAiReply: false },
        _count: { _all: true },
      }),
      prisma.workspace.findMany({
        where: { classroomId },
        include: { user: { select: { id: true, name: true } } },
      }),
    ]);
    const countByUser = new Map(grouped.map((g) => [g.senderId, g._count._all]));
    const speak = (userId: string) => countByUser.get(userId) ?? 0;
    const speakerTotal = workspaces.filter((w) => speak(w.userId) > 0).length;
    const items: SpeakTierItem[] = workspaces.map((w) => {
      const count = speak(w.userId);
      const greater = workspaces.filter((o) => speak(o.userId) > count).length;
      return { userId: w.userId, name: w.user.name, count, tier: computeSpeakTier(count, greater, speakerTotal) };
    });
    return res.json(items);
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
