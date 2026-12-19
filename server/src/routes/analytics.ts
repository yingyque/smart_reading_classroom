import { Router, Response } from 'express';
import { prisma } from '../lib/prisma';
import { authRequired, roleRequired, AuthedRequest } from '../middleware/auth';
import { buildAnalytics, computeSpeakTier } from '../services/analyticsService';
import { parseChatAttachments, parseChatReactions } from './chat';
import { SpeakTierItem, SpeakTiersResult } from '../types';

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
// 冷启动思路：新课堂开课时还没有发言数据，用本教师最近 2 个有发言记录的历史课堂统计每个学生
// 的发言数并在「当前课堂学生」内排名分档，教师据此混编分组，避免沉默学生扎堆。
// 无任何历史课堂（首次开课）时退回本次课堂实时数据。
router.get(
  '/:classroomId/speak-tiers',
  authRequired,
  roleRequired('TEACHER'),
  async (req: AuthedRequest, res: Response) => {
    const classroomId = req.params.classroomId;
    const classroom = await prisma.classroom.findUnique({
      where: { id: classroomId },
      select: { teacherId: true },
    });
    if (!classroom || classroom.teacherId !== req.user!.id) {
      return res.status(403).json({ error: '无权操作此课堂' });
    }
    const workspaces = await prisma.workspace.findMany({
      where: { classroomId },
      include: { user: { select: { id: true, name: true } } },
    });

    // 历史课堂：本教师的其他课堂按创建时间倒序，取最近 2 个有小组发言记录的
    const otherClassrooms = await prisma.classroom.findMany({
      where: { teacherId: classroom.teacherId, id: { not: classroomId } },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    const withMsg = otherClassrooms.length
      ? await prisma.message.groupBy({
          by: ['classroomId'],
          where: {
            classroomId: { in: otherClassrooms.map((c) => c.id) },
            type: 'PEER',
            isAiReply: false,
          },
          _count: { _all: true },
        })
      : [];
    const msgByClassroom = new Map(withMsg.map((g) => [g.classroomId, g._count._all]));
    const historyIds = otherClassrooms
      .filter((c) => (msgByClassroom.get(c.id) ?? 0) > 0)
      .slice(0, 2)
      .map((c) => c.id);

    const grouped = await prisma.message.groupBy({
      by: ['senderId'],
      where: historyIds.length
        ? { classroomId: { in: historyIds }, type: 'PEER', isAiReply: false }
        : { classroomId, type: 'PEER', isAiReply: false },
      _count: { _all: true },
    });
    const countByUser = new Map(grouped.map((g) => [g.senderId, g._count._all]));
    const speak = (userId: string) => countByUser.get(userId) ?? 0;
    const speakerTotal = workspaces.filter((w) => speak(w.userId) > 0).length;
    const items: SpeakTierItem[] = workspaces.map((w) => {
      const count = speak(w.userId);
      const greater = workspaces.filter((o) => speak(o.userId) > count).length;
      return { userId: w.userId, name: w.user.name, count, tier: computeSpeakTier(count, greater, speakerTotal) };
    });
    const result: SpeakTiersResult = {
      source: historyIds.length ? 'history' : 'current',
      historyClassroomCount: historyIds.length,
      items,
    };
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
