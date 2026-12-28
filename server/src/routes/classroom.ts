import { Router, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { prisma } from '../lib/prisma';
import { authRequired, roleRequired, AuthedRequest } from '../middleware/auth';
import { config } from '../config/env';
import { ensureWorkspace, removeClassroomContainers } from '../services/containerService';
import { speakTiersForClassroom } from '../services/analyticsService';
import { getIO, groupRoomOf, userRoomOf } from '../sockets/io';
import type { SpeakTier } from '../types';

const router = Router();

// 生成 6 位课堂码
function genCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

// 汇总课堂分组状态：各组名单（按创建顺序）+ 已加入但未分组的学生（来自 Workspace）
async function groupingState(classroomId: string) {
  const [groups, workspaces] = await Promise.all([
    prisma.group.findMany({
      where: { classroomId },
      orderBy: { createdAt: 'asc' },
      include: { members: { include: { user: { select: { id: true, name: true } } } } },
    }),
    prisma.workspace.findMany({
      where: { classroomId },
      include: { user: { select: { id: true, name: true } } },
    }),
  ]);
  const assigned = new Set(groups.flatMap((g) => g.members.map((m) => m.userId)));
  const unassigned = workspaces
    .filter((w) => !assigned.has(w.userId))
    .map((w) => ({ id: w.user.id, name: w.user.name }));
  return { groups, unassigned };
}

// 教师创建课堂
router.post('/', authRequired, roleRequired('TEACHER'), async (req: AuthedRequest, res: Response) => {
  const { name } = req.body as { name?: string };
  if (!name) return res.status(400).json({ error: '请填写课堂名称' });

  let code = genCode();
  // 避免极小概率冲突
  while (await prisma.classroom.findUnique({ where: { code } })) {
    code = genCode();
  }

  const classroom = await prisma.classroom.create({
    data: { name, code, teacherId: req.user!.id, order: 0 },
  });
  // 排到该教师课堂列表最后（order = max + 1）
  const maxOrder = await prisma.classroom.findFirst({
    where: { teacherId: req.user!.id },
    orderBy: { order: 'desc' },
    select: { order: true },
  });
  const last = await prisma.classroom.update({
    where: { id: classroom.id },
    data: { order: (maxOrder?.order ?? -1) + 1 },
  });
  return res.json(last);
});

// 教师查看自己的课堂列表（手动排序优先，其次创建时间倒序）
router.get('/mine', authRequired, roleRequired('TEACHER'), async (req: AuthedRequest, res: Response) => {
  const classrooms = await prisma.classroom.findMany({
    where: { teacherId: req.user!.id },
    orderBy: [{ order: 'asc' }, { createdAt: 'desc' }],
    include: { _count: { select: { groups: true, documents: true } } },
  });
  return res.json(classrooms);
});

// 教师手动排序侧栏课堂：接收完整顺序的课堂 id 数组
router.post(
  '/reorder',
  authRequired,
  roleRequired('TEACHER'),
  async (req: AuthedRequest, res: Response) => {
    const { orderedIds } = req.body as { orderedIds?: unknown };
    if (
      !Array.isArray(orderedIds) ||
      orderedIds.length === 0 ||
      orderedIds.some((id) => typeof id !== 'string')
    ) {
      return res.status(400).json({ error: '参数错误' });
    }
    const mine = await prisma.classroom.findMany({
      where: { teacherId: req.user!.id },
      select: { id: true },
    });
    const mineIds = new Set(mine.map((c) => c.id));
    if (orderedIds.length !== mine.length || orderedIds.some((id) => !mineIds.has(id as string))) {
      return res.status(400).json({ error: '课堂列表已变化，请刷新后重试' });
    }
    await prisma.$transaction(
      (orderedIds as string[]).map((id, i) =>
        prisma.classroom.update({ where: { id }, data: { order: i } }),
      ),
    );
    return res.json({ ok: true });
  },
);

// 学生查看自己已加入的课堂列表（GroupMember ∪ Workspace 去重，与分组口径一致）
// 注意：必须注册在 GET /:id 之前，否则 'joined' 会被当作 :id 吞掉
router.get('/joined', authRequired, async (req: AuthedRequest, res: Response) => {
  const [memberships, workspaces] = await Promise.all([
    prisma.groupMember.findMany({
      where: { userId: req.user!.id },
      include: {
        group: {
          include: {
            classroom: { select: { id: true, name: true } },
            members: { include: { user: { select: { id: true, name: true } } } },
          },
        },
      },
    }),
    prisma.workspace.findMany({
      where: { userId: req.user!.id },
      include: { classroom: { select: { id: true, name: true } } },
    }),
  ]);

  const map = new Map<string, { id: string; name: string; groupName: string | null; members: { id: string; name: string }[] }>();
  for (const m of memberships) {
    map.set(m.group.classroom.id, {
      id: m.group.classroom.id,
      name: m.group.classroom.name,
      groupName: m.group.name,
      members: m.group.members.map((mem) => ({ id: mem.user.id, name: mem.user.name })),
    });
  }
  // 教师首次分组前加入的学生只有 Workspace 记录，需补齐
  for (const w of workspaces) {
    if (!map.has(w.classroom.id)) {
      map.set(w.classroom.id, { id: w.classroom.id, name: w.classroom.name, groupName: null, members: [] });
    }
  }
  return res.json(Array.from(map.values()));
});

// 学生凭课堂码加入
router.post('/join', authRequired, async (req: AuthedRequest, res: Response) => {
  const { code } = req.body as { code?: string };
  if (!code) return res.status(400).json({ error: '请输入课堂码' });

  const classroom = await prisma.classroom.findUnique({
    where: { code: code.toUpperCase() },
    include: { groups: { include: { members: true } } },
  });
  if (!classroom) return res.status(404).json({ error: '课堂码无效' });

  // 为该学生创建专属 AI 工作台容器（幂等；失败不阻断加入流程）
  ensureWorkspace(classroom.id, req.user!.id).catch((err) => {
    console.error('[classroom] 创建工作台容器失败:', (err as Error).message);
  });

  // 已在某组则直接返回
  const existing = await prisma.groupMember.findFirst({
    where: { userId: req.user!.id, group: { classroomId: classroom.id } },
    include: {
      group: { include: { members: { include: { user: { select: { id: true, name: true } } } } } },
    },
  });
  if (existing) {
    return res.json({ classroom: { id: classroom.id, name: classroom.name }, group: existing.group });
  }

  // 未分组阶段：先登记为无组成员（放入临时"待分组"集合）。
  // 这里策略：若已有分组，则加入人数最少的组；否则提示等待教师分组。
  if (classroom.groups.length > 0) {
    const target = classroom.groups.reduce((min, g) =>
      g.members.length < min.members.length ? g : min,
    );
    await prisma.groupMember.create({
      data: { groupId: target.id, userId: req.user!.id },
    });
    const fullGroup = await prisma.group.findUnique({
      where: { id: target.id },
      include: { members: { include: { user: { select: { id: true, name: true } } } } },
    });
    return res.json({ classroom: { id: classroom.id, name: classroom.name }, group: fullGroup });
  }

  return res.json({
    classroom: { id: classroom.id, name: classroom.name },
    group: null,
    message: '已加入课堂，等待教师分组',
  });
});

// 教师设定组数并随机分组（对课堂内所有已加入学生重新随机分配）
router.post('/:id/group', authRequired, roleRequired('TEACHER'), async (req: AuthedRequest, res: Response) => {
  const classroomId = req.params.id;
  const { groupCount } = req.body as { groupCount?: number };
  const count = Number(groupCount);
  if (!count || count < 1) return res.status(400).json({ error: '请填写有效的组数' });

  const classroom = await prisma.classroom.findUnique({ where: { id: classroomId } });
  if (!classroom || classroom.teacherId !== req.user!.id) {
    return res.status(403).json({ error: '无权操作此课堂' });
  }

  // 收集课堂内所有学生：已分组的成员 + 已创建工作台容器的加入者
  // （学生在教师首次分组前加入时没有 GroupMember 记录，需从 Workspace 补齐）
  const [existingMembers, workspaceUsers] = await Promise.all([
    prisma.groupMember.findMany({
      where: { group: { classroomId } },
      select: { userId: true },
    }),
    prisma.workspace.findMany({
      where: { classroomId },
      select: { userId: true },
    }),
  ]);
  const studentIds = Array.from(
    new Set([...existingMembers, ...workspaceUsers].map((m) => m.userId)),
  );

  // 清除旧分组
  await prisma.group.deleteMany({ where: { classroomId } });

  // 创建新组
  const groups = [];
  for (let i = 0; i < count; i++) {
    const g = await prisma.group.create({
      data: { name: `第 ${i + 1} 组`, classroomId },
    });
    groups.push(g);
  }

  // 按发言层级混编分配：层级分桶 → 桶内随机 → 逐桶轮转分配到各组，
  // 保证每组各层级人数尽量均衡（活跃者与沉默者分散到不同组）。
  // 层级口径与分组管理页色点一致（历史课堂优先，首次开课退回本次课堂）；
  // 层级数据不可用时退化为纯随机，分组功能不受影响。
  const tiers = await speakTiersForClassroom(classroomId).catch(() => null);
  const tierOf = new Map((tiers?.items ?? []).map((t) => [t.userId, t.tier]));
  const TIER_ORDER: SpeakTier[] = ['top15', 'top15_40', 'top40_60', 'top60_90', 'bottom10', 'silent'];
  const buckets = new Map<SpeakTier, string[]>(
    TIER_ORDER.map((t) => [t, []]),
  );
  for (const id of studentIds) {
    buckets.get(tierOf.get(id) ?? 'silent')!.push(id);
  }
  const shuffled: string[] = [];
  for (const t of TIER_ORDER) {
    const bucket = buckets.get(t)!;
    for (let i = bucket.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [bucket[i], bucket[j]] = [bucket[j], bucket[i]];
    }
    shuffled.push(...bucket);
  }
  for (let i = 0; i < shuffled.length; i++) {
    await prisma.groupMember.create({
      data: { groupId: groups[i % count].id, userId: shuffled[i] },
    });
  }

  await prisma.classroom.update({ where: { id: classroomId }, data: { groupCount: count } });

  return res.json(await groupingState(classroomId));
});

// 教师手动添加一个空组（组名自动顺延编号）
router.post('/:id/groups', authRequired, roleRequired('TEACHER'), async (req: AuthedRequest, res: Response) => {
  const classroom = await prisma.classroom.findUnique({ where: { id: req.params.id } });
  if (!classroom || classroom.teacherId !== req.user!.id) {
    return res.status(403).json({ error: '无权操作此课堂' });
  }
  const groups = await prisma.group.findMany({ where: { classroomId: classroom.id } });
  const maxNum = groups.reduce((max, g) => {
    const m = g.name.match(/(\d+)\s*组/);
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0);
  await prisma.group.create({
    data: { name: `第 ${maxNum + 1} 组`, classroomId: classroom.id },
  });
  return res.json(await groupingState(classroom.id));
});

// 教师删除一个组（组内成员回到未分组池）
router.delete('/:id/groups/:groupId', authRequired, roleRequired('TEACHER'), async (req: AuthedRequest, res: Response) => {
  const grp = await prisma.group.findUnique({ where: { id: req.params.groupId } });
  const classroom = grp && await prisma.classroom.findUnique({ where: { id: grp.classroomId } });
  if (!grp || !classroom || classroom.teacherId !== req.user!.id) {
    return res.status(403).json({ error: '无权操作此课堂' });
  }
  await prisma.$transaction([
    prisma.groupMember.deleteMany({ where: { groupId: grp.id } }),
    prisma.group.delete({ where: { id: grp.id } }),
  ]);
  return res.json(await groupingState(grp.classroomId));
});

// 教师拖拽调整分组：把学生移到指定组（toGroupId 为 null 表示移回未分组池）
router.post('/:id/groups/move', authRequired, roleRequired('TEACHER'), async (req: AuthedRequest, res: Response) => {
  const classroomId = req.params.id;
  const { userId, toGroupId } = req.body as { userId?: string; toGroupId?: string | null };
  if (!userId) return res.status(400).json({ error: '缺少学生信息' });

  const classroom = await prisma.classroom.findUnique({ where: { id: classroomId } });
  if (!classroom || classroom.teacherId !== req.user!.id) {
    return res.status(403).json({ error: '无权操作此课堂' });
  }
  // 目标组必须属于本课堂
  if (toGroupId) {
    const target = await prisma.group.findUnique({ where: { id: toGroupId } });
    if (!target || target.classroomId !== classroomId) {
      return res.status(400).json({ error: '目标分组不存在' });
    }
  }
  // 学生必须已加入本课堂（有工作台容器或已在某组）
  const [ws, member] = await Promise.all([
    prisma.workspace.findFirst({ where: { classroomId, userId } }),
    prisma.groupMember.findFirst({ where: { userId, group: { classroomId } } }),
  ]);
  if (!ws && !member) return res.status(400).json({ error: '该学生未加入本课堂' });

  await prisma.$transaction(async (tx) => {
    await tx.groupMember.deleteMany({ where: { userId, group: { classroomId } } });
    if (toGroupId) {
      await tx.groupMember.create({ data: { groupId: toGroupId, userId } });
    }
  });

  // 通知被调组的学生（多端同时在线都能收到）：
  // 1) 服务端直接修正 socket 房间——离开旧组房间、加入新组房间，
  //    即使旧版客户端不认识 group:moved 事件，后续组消息路由也已正确；
  // 2) 推 group:moved 让客户端刷新分组状态（组名/组员/讨论历史随新组切换），
  //    之后学生发的消息才会带新组 groupId（否则继续落库到旧组）。
  const io = getIO();
  if (io) {
    const userRoom = userRoomOf(userId);
    const fromGroupId = member?.groupId ?? null;
    if (fromGroupId) io.in(userRoom).socketsLeave(groupRoomOf(fromGroupId));
    if (toGroupId) io.in(userRoom).socketsJoin(groupRoomOf(toGroupId));
    io.to(userRoom).emit('group:moved', { classroomId, groupId: toGroupId ?? null });
  }
  return res.json(await groupingState(classroomId));
});

// 教师修改课堂名称
router.put('/:id', authRequired, roleRequired('TEACHER'), async (req: AuthedRequest, res: Response) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name) return res.status(400).json({ error: '请填写课堂名称' });
  if (name.length > 60) return res.status(400).json({ error: '课堂名称不能超过 60 字' });

  const classroom = await prisma.classroom.findUnique({ where: { id: req.params.id } });
  if (!classroom) return res.status(404).json({ error: '课堂不存在' });
  if (classroom.teacherId !== req.user!.id) {
    return res.status(403).json({ error: '无权操作此课堂' });
  }
  const updated = await prisma.classroom.update({
    where: { id: classroom.id },
    data: { name },
  });
  return res.json(updated);
});

// 教师删除课堂：销毁全部学生工作台容器、清理磁盘文件（文献 + 聊天附件）、级联删除关联数据
// 注意 AiUsage.classroomId 无外键关联（不会级联），需手动删除
router.delete('/:id', authRequired, roleRequired('TEACHER'), async (req: AuthedRequest, res: Response) => {
  const classroom = await prisma.classroom.findUnique({ where: { id: req.params.id } });
  if (!classroom) return res.status(404).json({ error: '课堂不存在' });
  if (classroom.teacherId !== req.user!.id) {
    return res.status(403).json({ error: '无权操作此课堂' });
  }

  // 1. 先取磁盘文件路径与消息附件（记录删除后查不到了）
  const [docs, messages] = await Promise.all([
    prisma.document.findMany({
      where: { classroomId: classroom.id },
      select: { filePath: true },
    }),
    prisma.message.findMany({
      where: { classroomId: classroom.id },
      select: { filePath: true, attachments: true },
    }),
  ]);

  // 2. 销毁学生容器（失败不阻断，孤儿容器可按容器名清理）
  await removeClassroomContainers(classroom.id).catch((err) => {
    console.error('[classroom] 销毁学生容器失败:', (err as Error).message);
  });

  // 3. 删除数据库记录（Workspace/Group/GroupMember/Document/Message/Note 随 Classroom 级联）
  await prisma.$transaction([
    prisma.aiUsage.deleteMany({ where: { classroomId: classroom.id } }),
    prisma.classroom.delete({ where: { id: classroom.id } }),
  ]);

  // 4. 磁盘文件清理（DB 已删，失败只记日志）：文献 + 聊天附件（去重）
  const chatDir = path.join(config.uploadDir, 'chat');
  const chatFiles = new Set<string>();
  for (const m of messages) {
    if (m.filePath) chatFiles.add(m.filePath);
    const atts = m.attachments;
    if (Array.isArray(atts)) {
      for (const a of atts) {
        const p = (a as { path?: unknown }).path;
        if (typeof p === 'string' && p) chatFiles.add(p);
      }
    }
  }
  const unlinkQuiet = (p: string) =>
    fs.promises.unlink(p).catch((err) => {
      console.error('[classroom] 删除文件失败:', p, (err as Error).message);
    });
  for (const d of docs) unlinkQuiet(d.filePath);
  for (const name of chatFiles) {
    // 附件仅存文件名，需拼接到聊天附件目录；防路径穿越
    if (!name.includes('/') && !name.includes('\\')) {
      unlinkQuiet(path.join(chatDir, name));
    }
  }

  return res.json({ ok: true });
});

// 课堂详情（含分组名单与未分组学生）—教师用
router.get('/:id', authRequired, async (req: AuthedRequest, res: Response) => {
  const classroom = await prisma.classroom.findUnique({
    where: { id: req.params.id },
    include: {
      documents: { select: { id: true, title: true, fileType: true, createdAt: true } },
    },
  });
  if (!classroom) return res.status(404).json({ error: '课堂不存在' });
  const { groups, unassigned } = await groupingState(classroom.id);
  return res.json({ ...classroom, groups, unassigned });
});

// 学生查询自己在某课堂的小组
router.get('/:id/my-group', authRequired, async (req: AuthedRequest, res: Response) => {
  const member = await prisma.groupMember.findFirst({
    where: { userId: req.user!.id, group: { classroomId: req.params.id } },
    include: {
      group: {
        include: {
          classroom: { select: { name: true } },
          members: { include: { user: { select: { id: true, name: true } } } },
        },
      },
    },
  });
  if (!member) return res.status(404).json({ error: '尚未分组' });
  return res.json({ ...member.group, classroomName: member.group.classroom.name });
});

export default router;
