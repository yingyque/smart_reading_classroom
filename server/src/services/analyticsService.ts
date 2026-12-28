import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { parseChatAttachments } from '../routes/chat';
import {
  AnalyticsResult,
  GroupCompareItem,
  InteractionLink,
  InteractionLogItem,
  InteractionNode,
  PersonalProfileItem,
  QuestionLogItem,
  SpeakTier,
  SpeakTierItem,
  SpeakTiersResult,
  TimelineItem,
  WordCloudItem,
} from '../types';

// 发言层级分档：count=该生发言数，greater=发言数严格大于该生的发言学生数，
// speakerTotal=实际发过言的学生总数。并列名次取同一档（按「严格大于」口径，
// 并列时取并列组中最靠前的档位）。0 条返回 silent（未发言）。
export function computeSpeakTier(count: number, greater: number, speakerTotal: number): SpeakTier {
  if (count <= 0 || speakerTotal <= 0) return 'silent';
  const p = greater / speakerTotal;
  if (p < 0.15) return 'top15';
  if (p < 0.4) return 'top15_40';
  if (p < 0.6) return 'top40_60';
  if (p < 0.9) return 'top60_90';
  return 'bottom10';
}

// 发言层级标签（课堂维度）：按本教师最近 2 个有发言记录的历史课堂统计学生发言数，
// 在当前课堂学生范围内排名分档；无历史课堂（首次开课）退回本次课堂实时数据。
// speak-tiers 接口与「一键随机分组」混编共用此口径。
export async function speakTiersForClassroom(classroomId: string): Promise<SpeakTiersResult | null> {
  const classroom = await prisma.classroom.findUnique({
    where: { id: classroomId },
    select: { teacherId: true },
  });
  if (!classroom) return null;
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
  return {
    source: historyIds.length ? 'history' : 'current',
    historyClassroomCount: historyIds.length,
    items,
  };
}

// 中文分词：@node-rs/jieba（napi-rs 预编译二进制，兼容容器 GLIBC 2.36）。
// 原用 nodejieba 的预编译产物要求 GLIBC_2.38，在 Debian 12 容器内调用时才抛错，
// 降级为按标点切分后中文整句会进词云。若该模块加载/调用失败，仍退化为简易分词保证可运行。
let jiebaCut: ((text: string) => string[]) | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Jieba } = require('@node-rs/jieba');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { dict } = require('@node-rs/jieba/dict');
  const jieba = Jieba.withDict(dict);
  jiebaCut = (text: string) => jieba.cut(text, false);
} catch (err) {
  console.warn('[analytics] @node-rs/jieba 不可用，词云将使用简易分词:', (err as Error).message);
}

// 中英文停用词（精简常用集）
const STOPWORDS = new Set([
  '的','了','和','是','我','你','他','她','它','我们','你们','他们','这','那','有','在','就','都','而','及','与','着','或','一个','没有','我们','这个','那个','这些','那些','不','也','很','但','还','被','把','对','让','给','到','能','会','可以','这样','那样','什么','怎么','如果','因为','所以','但是','可能','觉得','感觉','就是','还是','这种','一些','知道','大家','老师','同学','问题','觉得',
  'the','a','an','is','are','was','were','be','to','of','and','or','in','on','at','for','with','as','by','that','this','these','those','it','i','you','he','she','we','they','my','your','so','but','not','do','does','did','can','will','would','about','what','how','if','because',
]);

function tokenize(text: string): string[] {
  const words = tokenizeRaw(text);
  return words
    .map((w) => w.trim().toLowerCase())
    // \W 在 JS 正则里等于 [^a-zA-Z0-9_]，中文属于 \W，旧写法 /^[\d\W_]+$/
    // 会把纯中文词全部过滤掉，导致词云只剩英文。改用 Unicode 属性：只要含任意
    // 文字的字母（含中日韩）就保留，纯数字/纯标点仍然丢弃。
    .filter((w) => w.length > 1 && !STOPWORDS.has(w) && /\p{L}/u.test(w));
}

function tokenizeRaw(text: string): string[] {
  // 原生模块可能在调用时才暴露运行环境不兼容（如 GLIBC 版本过低），
  // 此时永久降级为简易分词，避免 buildAnalytics 整体失败
  if (jiebaCut) {
    try {
      return jiebaCut(text);
    } catch (err) {
      console.warn('[analytics] @node-rs/jieba 调用失败，已切换为简易分词:', (err as Error).message);
      jiebaCut = null;
    }
  }
  return text.split(/[\s，。！？、；：,.!?;:()\[\]{}"'\n\r]+/);
}

// 附件消息在记录里的展示文案（无文字的纯附件消息用；多附件合并为一条摘要）
function attachmentLabel(m: {
  attachments: Prisma.JsonValue | null;
  filePath: string | null;
  fileOrigName: string | null;
}): string {
  const files = parseChatAttachments(m.attachments, m.filePath, m.fileOrigName);
  if (!files.length) return '';
  const images = files.filter((f) => /\.(png|jpg|gif|webp)$/.test(f.path));
  const docs = files.filter((f) => !/\.(png|jpg|gif|webp)$/.test(f.path));
  const parts: string[] = [];
  if (images.length === 1) parts.push('[发送了一张图片]');
  else if (images.length > 1) parts.push(`[发送了 ${images.length} 张图片]`);
  for (const d of docs) {
    parts.push(d.origName ? `[发送了文件《${d.origName}》]` : '[发送了一个文件]');
  }
  return parts.join(' ');
}

export async function buildAnalytics(classroomId: string): Promise<AnalyticsResult> {
  const [messages, groups, notes] = await Promise.all([
    prisma.message.findMany({
      where: { classroomId },
      include: { sender: true, group: true, document: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.group.findMany({
      where: { classroomId },
      include: { members: { include: { user: true } } },
    }),
    // 学生笔记按作者聚合到所在小组（Note 无 groupId，通过成员关系归属）
    prisma.note.findMany({
      where: { classroomId },
      select: { userId: true },
    }),
  ]);

  const noteCountByUser = new Map<string, number>();
  for (const n of notes) {
    noteCountByUser.set(n.userId, (noteCountByUser.get(n.userId) ?? 0) + 1);
  }

  const peerMessages = messages.filter((m) => m.type === 'PEER' && !m.isAiReply);
  const aiMessages = messages.filter((m) => m.type === 'AI' && !m.isAiReply);

  // 词云：仅统计学生发出的内容（PEER + 向 AI 提问），排除 AI 回复
  const studentTexts = messages.filter((m) => !m.isAiReply).map((m) => m.content).join('\n');
  const wordCloud = buildWordCloud(studentTexts);

  // 时间线：按小时聚合
  const timeline = buildTimeline(peerMessages, aiMessages);

  // 小组对比与个人画像
  const groupCompare: GroupCompareItem[] = [];
  const personalProfiles: PersonalProfileItem[] = [];
  const activeUserIds = new Set<string>();

  for (const g of groups) {
    // 发言按人归属到当前所在组：学生课中被教师调组后，历史消息的 groupId
    // 仍是调组前的旧组（客户端不感知调组），按 groupId 过滤会漏统计/算错组
    const memberIds = new Set(g.members.map((m) => m.userId));
    const gPeer = peerMessages.filter((m) => memberIds.has(m.senderId));
    const gAi = aiMessages.filter((m) => memberIds.has(m.senderId));
    const activeMembers = new Set<string>();

    for (const member of g.members) {
      const uPeer = gPeer.filter((m) => m.senderId === member.userId).length;
      const uAi = gAi.filter((m) => m.senderId === member.userId).length;
      if (uPeer + uAi > 0) {
        activeMembers.add(member.userId);
        activeUserIds.add(member.userId);
      }
      personalProfiles.push({
        userId: member.userId,
        name: member.user.name,
        groupName: g.name,
        peer: uPeer,
        ai: uAi,
        notes: noteCountByUser.get(member.userId) ?? 0,
        tier: 'silent', // 占位，下方按发言数统一分档覆盖
      });
    }

    groupCompare.push({
      groupId: g.id,
      name: g.name,
      peer: gPeer.length,
      ai: gAi.length,
      active: activeMembers.size,
      memberCount: g.members.length,
      notes: g.members.reduce((sum, member) => sum + (noteCountByUser.get(member.userId) ?? 0), 0),
    });
  }

  const network = buildNetwork(peerMessages, groups);

  // 发言层级：按课堂内小组发言数（peer 列）分档，未发言标 silent
  const speakers = personalProfiles.filter((p) => p.peer > 0);
  const speakerTotal = speakers.length;
  for (const p of personalProfiles) {
    p.tier = computeSpeakTier(p.peer, speakers.filter((s) => s.peer > p.peer).length, speakerTotal);
  }

  // 提问与 AI 回复配对：消息按时间升序，同一学生同一小组内，
  // 每条 AI 回复归属其之前最近一条尚未配对的提问（单用户提问串行，一一对应）
  const replyByQuestion = new Map<string, string>();
  const pendingQuestion = new Map<string, string>(); // key: senderId:groupId -> 待配对提问 id
  for (const m of messages) {
    if (m.type !== 'AI') continue;
    const key = `${m.senderId}:${m.groupId}`;
    if (!m.isAiReply) {
      pendingQuestion.set(key, m.id);
    } else {
      const qId = pendingQuestion.get(key);
      if (qId) {
        replyByQuestion.set(qId, m.content);
        pendingQuestion.delete(key);
      }
    }
  }

  // 学生原始提问记录（向 AI 提问的原文 + 配对的 AI 回复），最新在前
  const questions: QuestionLogItem[] = aiMessages
    .map((m) => ({
      id: m.id,
      senderId: m.senderId,
      senderName: m.sender.name,
      // 组被删（重新分组）后消息归档保留、group 置空，展示层显示「已解散」
      groupName: m.group?.name ?? null,
      documentTitle: m.document?.title ?? null,
      content: m.content || attachmentLabel(m),
      createdAt: m.createdAt,
      aiReply: replyByQuestion.get(m.id) ?? null,
    }))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  // 小组互动记录（学生间聊天的原文，已撤回的不展示），最新在前
  const interactions: InteractionLogItem[] = peerMessages
    .filter((m) => !m.recalledAt)
    .map((m) => ({
      id: m.id,
      senderId: m.senderId,
      senderName: m.sender.name,
      // 同上：组被删后归档消息的 group 为空
      groupName: m.group?.name ?? null,
      documentTitle: m.document?.title ?? null,
      content: m.content || attachmentLabel(m),
      createdAt: m.createdAt,
    }))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  return {
    peerMessageCount: peerMessages.length,
    aiUsageCount: aiMessages.length,
    activeGroupCount: groupCompare.filter((g) => g.peer + g.ai > 0).length,
    participantCount: activeUserIds.size,
    wordCloud,
    groupCompare,
    personalProfiles: personalProfiles.sort((a, b) => b.peer + b.ai - (a.peer + a.ai)),
    timeline,
    network,
    questions,
    interactions,
  };
}

function buildWordCloud(text: string): WordCloudItem[] {
  const freq = new Map<string, number>();
  for (const token of tokenize(text)) {
    freq.set(token, (freq.get(token) ?? 0) + 1);
  }
  return Array.from(freq.entries())
    .map(([t, v]) => ({ text: t, value: v }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 80);
}

function buildTimeline(peer: { createdAt: Date }[], ai: { createdAt: Date }[]): TimelineItem[] {
  const bucket = new Map<string, { peer: number; ai: number }>();
  const key = (d: Date) => {
    // 转北京时间（UTC+8）再取整点，避免容器 UTC 环境导致横轴比北京时间差 8 小时
    const beijing = new Date(d.getTime() + 8 * 60 * 60 * 1000);
    return beijing.toISOString().slice(0, 13).replace('T', ' ') + ':00';
  };
  for (const m of peer) {
    const k = key(m.createdAt);
    const b = bucket.get(k) ?? { peer: 0, ai: 0 };
    b.peer += 1;
    bucket.set(k, b);
  }
  for (const m of ai) {
    const k = key(m.createdAt);
    const b = bucket.get(k) ?? { peer: 0, ai: 0 };
    b.ai += 1;
    bucket.set(k, b);
  }
  return Array.from(bucket.entries())
    .map(([time, v]) => ({ time, peer: v.peer, ai: v.ai }))
    .sort((a, b) => a.time.localeCompare(b.time));
}

// 小组内成员互动网络：同组学生之间建立连边，节点大小按发言量
function buildNetwork(
  peerMessages: { senderId: string; groupId: string | null }[],
  groups: { id: string; name: string; members: { userId: string; user: { name: string } }[] }[],
): { nodes: InteractionNode[]; links: InteractionLink[] } {
  const nodes: InteractionNode[] = [];
  const links: InteractionLink[] = [];
  const sendCount = new Map<string, number>();
  for (const m of peerMessages) {
    sendCount.set(m.senderId, (sendCount.get(m.senderId) ?? 0) + 1);
  }

  for (const g of groups) {
    const active = g.members.filter((mem) => (sendCount.get(mem.userId) ?? 0) > 0);
    for (const mem of active) {
      nodes.push({
        id: mem.userId,
        name: mem.user.name,
        group: g.name,
        value: sendCount.get(mem.userId) ?? 0,
      });
    }
    // 组内两两连边（无向，取一次）
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        links.push({ source: active[i].userId, target: active[j].userId, value: 1 });
      }
    }
  }
  return { nodes, links };
}
