import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { Send, Bot, Users, Loader2, Paperclip, FileText, X, Quote, Copy, Undo2, Smile, Check, ListChecks, Search, NotebookPen, Scissors } from 'lucide-react';
import { Socket } from 'socket.io-client';
import { api, getToken } from '../lib/api';
import { API_PREFIX } from '../lib/config';
import { getScrollPos, saveScrollPos } from '../lib/scrollMemory';
import { ChatMessage, ChatReaction, MessageType, User } from '../types';
import { CHAT_FONT_SIZES, getChatFontSize, subscribeChatFontSize } from '../lib/chatFont';
import { cn } from '../lib/cn';
import MarkdownContent from './MarkdownContent';

// 聊天附件访问地址（<img>/<a> 无法带 Authorization 头，走 ?token= 查询参数鉴权）
function chatFileUrl(fileName: string): string {
  return `${API_PREFIX}/chat/file/${fileName}?token=${encodeURIComponent(getToken() ?? '')}`;
}

// 附件是否为图片（决定气泡内缩略图 / 文件卡片两种展示）
function isImageFileName(name: string): boolean {
  return /\.(png|jpe?g|gif|webp)$/i.test(name);
}

// 客户端允许上传的附件类型（与服务端白名单一致）
function isAllowedFileName(name: string): boolean {
  return /\.(png|jpe?g|gif|webp|pdf|docx?|pptx?|xlsx?|xmind)$/i.test(name);
}

// 附件大小展示（KB / MB）
function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// 撤回时限（与服务端一致，微信同款 2 分钟）
const RECALL_WINDOW_MS = 2 * 60 * 1000;

// ===== 截图（微信式框选）=====
// 页面快照：url=视口截图 objectURL（关闭时 revoke），w/h=视口 CSS 尺寸，scale=像素倍率
interface PageShot {
  url: string;
  w: number;
  h: number;
  scale: number;
}

// 截图文件名：截图_20261226-153012.png
function shotFileName(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `截图_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.png`;
}


// 消息表情回应快捷表情（与服务端 REACTION_EMOJIS 白名单一致）
const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '🎉', '🤔'];

// 单条消息附件数上限（与服务端 MAX_ATTACHMENTS 一致）
const MAX_PENDING_FILES = 5;

// ===== 表情面板（参考微信：最近使用 + 分类标签）=====
// 分类与常用表情（unicode emoji，各端原生渲染，无需图片资源）
const EMOJI_CATEGORIES: { key: string; label: string; emojis: string[] }[] = [
  {
    key: 'face',
    label: '笑脸',
    emojis: ['😀','😁','😂','🤣','😊','😇','🙂','😉','😍','😘','😗','😙','😚','😋','😜','🤪','😝','🤗','🤭','🤫','😎','🤓','🥳','😏','😅','😌','😪','😴','🤯','🥺','😢','😭','😤','😠','😡','🤬','😱','😳','🥵','🥶','😒','🤔'],
  },
  {
    key: 'hand',
    label: '手势',
    emojis: ['👋','🤚','🖐','✋','🖖','👌','🤌','🤏','✌️','🤞','🤟','🤘','🤙','👈','👉','👆','👇','☝️','👍','👎','✊','👊','🤛','🤜','👏','🙌','🤝','🙏','💪','🫶','🫡'],
  },
  {
    key: 'animal',
    label: '动物',
    emojis: ['🐶','🐱','🐭','🐹','🐰','🦊','🐻','🐼','🐨','🐯','🦁','🐮','🐷','🐸','🐵','🐔','🐧','🐦','🦆','🦅','🦉','🐴','🦄','🐝','🦋','🐌','🐞','🐢','🐍','🐙','🦀','🐬','🐳','🦈','🐊'],
  },
  {
    key: 'food',
    label: '食物',
    emojis: ['🍎','🍐','🍊','🍋','🍌','🍉','🍇','🍓','🍒','🍑','🥭','🍍','🥥','🥝','🍅','🥑','🥕','🌽','🥔','🍄','🍞','🥐','🥖','🧀','🥚','🍳','🥓','🍗','🍔','🍟','🍕','🍜','🍣','🍩','🍪','🎂','🍰','☕','🍵','🥤','🍺'],
  },
  {
    key: 'activity',
    label: '活动',
    emojis: ['⚽','🏀','🏈','⚾','🎾','🏐','🏓','🏸','🎱','🎯','🎮','🎲','🏆','🥇','🎸','🎹','🎺','🎻','🎤','🎧','🎨','🎬','🎿','🏄','🏊','🚴','🧗','🏹','🎁','🎉','🎊','🎈','🎆','🎇'],
  },
  {
    key: 'object',
    label: '物品',
    emojis: ['⌚','📱','💻','⌨️','🖥','🖨','📷','📹','🎥','📞','☎️','📺','📻','⏰','⏳','🔋','💡','🔦','🕯','💰','💳','💎','🔧','🔨','⚙️','🧰','💊','💉','🩹','🚪','🛏','🚽','🚿','🧹','🧺','🎒','👓','☂️','🔑','🔒'],
  },
  {
    key: 'symbol',
    label: '符号',
    emojis: ['❤️','🧡','💛','💚','💙','💜','🖤','🤍','💔','❣️','💕','💞','💓','💗','💖','💘','💝','💟','✅','❌','❓','❗','⭕','🚫','⛔','💯','⚠️','♻️','⭐','🌟','✨','🔥','💥','🌈','☀️','🌙','⛅','❄️','🌊'],
  },
];

// 最近使用表情（localStorage 持久化，最多 24 个）
const RECENT_EMOJI_KEY = 'chat-recent-emojis';
function loadRecentEmojis(): string[] {
  try {
    const arr = JSON.parse(localStorage.getItem(RECENT_EMOJI_KEY) ?? '[]');
    return Array.isArray(arr) ? arr.filter((e) => typeof e === 'string').slice(0, 24) : [];
  } catch {
    return [];
  }
}

// 该消息当前是否可由我撤回（自己的小组消息、未撤回、2 分钟内）
function canRecallMsg(m: ChatMessage, meId: string): boolean {
  return (
    m.type === 'PEER' &&
    !m.isAiReply &&
    m.senderId === meId &&
    !m.recalledAt &&
    Date.now() - new Date(m.createdAt).getTime() < RECALL_WINDOW_MS
  );
}

// 复制文本到剪贴板：优先 Clipboard API，非安全上下文（http）降级为 execCommand
async function copyText(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // 走降级路径
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  document.body.removeChild(ta);
}

interface Props {
  socket: Socket;
  classroomId: string;
  groupId: string;
  documentId: string | null;
  me: User;
  /** 当前展示的消息类型，由 ReadingRoom 顶部三标签控制 */
  tab: MessageType;
  /** 当前标签的输入草稿（由 ReadingRoom 统一持有，切标签/卸载不丢） */
  draft: string;
  /** 草稿变化回调 */
  onDraftChange: (v: string) => void;
  /** 被引用提醒跳转：需要定位到的消息 id */
  jumpToMessageId?: string | null;
  /** 定位完成后回调（清除外部状态） */
  onJumpDone?: () => void;
  /** 多选转发：把拼接好的聊天记录写入 AI 讨论草稿并切到 AI 标签（由 ReadingRoom 实现） */
  onForwardToAi?: (text: string) => void;
  /** AI 标签多选分享：把 AI 对话记录写入小组讨论草稿并切到小组标签（由 ReadingRoom 实现） */
  onShareToPeerDraft?: (text: string) => void;
  /** 多选消息存入学习笔记成功后回调（ReadingRoom 用它刷新笔记数据） */
  onNotesAdded?: () => void;
}

export default function DiscussionPanel({ socket, classroomId, groupId, documentId, me, tab, draft, onDraftChange, jumpToMessageId, onJumpDone, onForwardToAi, onShareToPeerDraft, onNotesAdded }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  // 输入草稿由 ReadingRoom 统一持有：小组/AI/学习笔记三标签互切（组件卸载重挂）都不丢
  const input = draft;
  const setInput = onDraftChange;
  const [aiTyping, setAiTyping] = useState(false);
  // 排队位次（null = 不在排队）：全班并发高时 AI 请求进全局队列，显示位次
  const [queuePos, setQueuePos] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  // 待发送附件列表（fileName=服务端存储名，preview=图片的本地 blob 预览，origName/size=原始文件名与大小）
  const [pendingFiles, setPendingFiles] = useState<
    {
      fileName: string;
      preview: string | null;
      isImage: boolean;
      origName: string;
      size: number;
    }[]
  >([]);
  // 正在上传的附件数（>0 时回形针转圈）
  const [uploadCount, setUploadCount] = useState(0);
  // 待发送附件镜像：上传队列/容量检查里读最新值，避免闭包过期
  const pendingFilesRef = useRef(pendingFiles);
  pendingFilesRef.current = pendingFiles;
  // 上传队列：第一张还在传时又粘贴/拖入/选择了新文件，进队列等传完自动接着传（不再静默丢弃）
  const uploadQueueRef = useRef<File[]>([]);
  const uploadingRef = useRef(false);
  // 拖拽附件悬停高亮
  const [dragOver, setDragOver] = useState(false);
  // 正在引用的消息（小组讨论：引用自己或组员说过的话）
  const [quoting, setQuoting] = useState<ChatMessage | null>(null);
  // 右键/双指点击消息弹出的操作菜单（Mac 双指点击与 Windows 右键均触发 contextmenu）
  // selectedText：打开菜单时若正选中该消息内的文字，记录选中内容（复制时只复制选中部分）
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; msg: ChatMessage; selectedText: string | null } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // 消息列表镜像：socket 事件回调里读最新列表，避免闭包过期
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  // 自己撤回的文本消息原文：供「重新编辑」一键回填输入框（仅本次会话内有效）
  const [recalledDrafts, setRecalledDrafts] = useState<Record<string, string>>({});
  // 聊天字号：设置弹窗里改档位（localStorage 持久化），事件广播后这里立即生效
  const [fontPx, setFontPx] = useState(() => CHAT_FONT_SIZES.find((s) => s.key === getChatFontSize())!.px);
  useEffect(
    () =>
      subscribeChatFontSize(() => {
        setFontPx(CHAT_FONT_SIZES.find((s) => s.key === getChatFontSize())!.px);
      }),
    [],
  );

  // ===== 表情面板 =====
  const [emojiOpen, setEmojiOpen] = useState(false);
  // 当前分类：有最近使用记录时默认停在「最近」，否则停在第一个分类
  const [emojiCat, setEmojiCat] = useState(() => (loadRecentEmojis().length ? 'recent' : EMOJI_CATEGORIES[0].key));
  const [recentEmojis, setRecentEmojis] = useState<string[]>(loadRecentEmojis);

  // ===== 截图（微信式框选）=====
  // 捕获中（按钮转圈）；shot 非空时显示全屏框选遮罩
  const [shotting, setShotting] = useState(false);
  const [shot, setShot] = useState<PageShot | null>(null);

  // 点击截图：html2canvas 冻结当前视口（按需动态加载，不进主 bundle）
  const startScreenshot = async () => {
    if (shotting || shot) return;
    setShotting(true);
    try {
      const { default: html2canvas } = await import('html2canvas');
      const canvas = await html2canvas(document.body, {
        x: 0,
        y: 0,
        width: window.innerWidth,
        height: window.innerHeight,
        scale: Math.min(window.devicePixelRatio || 1, 2),
        useCORS: true,
        logging: false,
      });
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('toBlob failed');
      setShot({
        url: URL.createObjectURL(blob),
        w: window.innerWidth,
        h: window.innerHeight,
        scale: canvas.width / window.innerWidth,
      });
    } catch (err) {
      console.error('截图失败', err);
      alert('截图失败，请重试；也可以用微信/系统截图后直接粘贴（Ctrl+V）');
    } finally {
      setShotting(false);
    }
  };

  // 关闭框选遮罩（释放 objectURL）
  const closeShot = () => {
    setShot((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
  };

  // 框选确认：裁剪后的 PNG 文件走附件上传，出现在待发送区
  const onShotConfirm = (file: File) => {
    uploadFiles([file]);
    closeShot();
  };


  // 表情插入光标处，记入「最近使用」，并收起面板（选完即消失，无需再点一下）
  const insertEmoji = (emoji: string) => {
    const el = textareaRef.current;
    if (el) {
      const { selectionStart, selectionEnd } = el;
      setInput(input.slice(0, selectionStart) + emoji + input.slice(selectionEnd));
      requestAnimationFrame(() => {
        el.focus();
        el.selectionStart = el.selectionEnd = selectionStart + emoji.length;
      });
    } else {
      setInput(input + emoji);
    }
    setEmojiOpen(false);
    setRecentEmojis((prev) => {
      const next = [emoji, ...prev.filter((e) => e !== emoji)].slice(0, 24);
      try {
        localStorage.setItem(RECENT_EMOJI_KEY, JSON.stringify(next));
      } catch {
        // 存储失败不影响本次会话使用
      }
      return next;
    });
  };

  // 表情面板：点击面板与表情按钮以外区域 / 按 Esc 关闭
  useEffect(() => {
    if (!emojiOpen) return;
    const close = () => setEmojiOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [emojiOpen]);

  // 输入框随内容自动增高：先重置再量 scrollHeight；超过 max-h-72 后出现内部滚动条
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [input]);

  // 加载历史消息（silent=true 为静默同步：按 id 合并去重、不显示加载态；
  // 无新消息时返回原数组引用，避免触发无谓的重渲染和滚动）
  const loadHistory = useCallback(
    (silent = false) => {
      if (!silent) setLoading(true);
      api
        .get(`/analytics/${classroomId}/messages/${groupId}`)
        .then((res) => {
          const incoming = res.data as ChatMessage[];
          setMessages((prev) => {
            const byId = new Map(prev.map((m) => [m.id, m]));
            let changed = false;
            for (const m of incoming) {
              const old = byId.get(m.id);
              // 新消息追加；已撤回状态同步（socket 事件丢失时靠这里兜底）
              if (!old || (!!old.recalledAt !== !!m.recalledAt)) {
                byId.set(m.id, m);
                changed = true;
              } else if (JSON.stringify(old.reactions ?? []) !== JSON.stringify(m.reactions ?? [])) {
                // 表情回应兜底同步（socket reaction 事件丢失时）
                byId.set(m.id, { ...old, reactions: m.reactions });
                changed = true;
              }
            }
            if (!changed) return prev;
            return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
          });
          // 静默同步发现最新一条 AI 消息已是回复：清除可能卡住的"思考中/排队中"
          // （断线期间回复已到达、但 message:new 事件没收到的情况）
          if (silent) {
            const lastAi = [...incoming].reverse().find((m) => m.type === 'AI');
            if (lastAi?.isAiReply) {
              setAiTyping(false);
              setQueuePos(null);
            }
          }
        })
        .catch((err) => console.error('加载历史失败', err))
        .finally(() => {
          if (!silent) setLoading(false);
        });
    },
    [classroomId, groupId],
  );

  // 挂载 / 切换小组：全量加载
  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  // 加入房间 + 监听。
  // 关键：socket 断线重连后（手机锁屏/切后台/网络抖动/服务器重启），
  // 服务端房间成员随旧连接丢失，必须重新 group:join，并补拉断线期间漏掉的消息
  useEffect(() => {
    let joined = false;
    const onConnect = () => {
      socket.emit('group:join', { groupId });
      if (joined) loadHistory(true); // 重连补拉（首次连接由挂载加载负责）
      joined = true;
    };
    socket.on('connect', onConnect);
    if (socket.connected) onConnect();

    const onNew = (msg: ChatMessage) => {
      if (msg.groupId !== groupId) return;
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
      if (msg.type === 'AI' && msg.isAiReply) {
        setAiTyping(false);
        setQueuePos(null);
      }
    };
    // 消息被撤回：原位替换为撤回态；正在引用它时取消引用。
    // 若撤回的是有文字的消息，先在本地留一份原文，供「重新编辑」回填
    const onRecalled = (msg: ChatMessage) => {
      if (msg.groupId !== groupId) return;
      const old = messagesRef.current.find((m) => m.id === msg.id);
      if (old?.content) {
        setRecalledDrafts((d) => ({ ...d, [msg.id]: old.content }));
      }
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, ...msg } : m)));
      setQuoting((q) => (q && q.id === msg.id ? null : q));
    };
    const onTyping = (p: { groupId: string }) => {
      if (p.groupId === groupId) {
        setAiTyping(true);
        setQueuePos(null);
      }
    };
    const onQueued = (p: { groupId: string; position: number }) => {
      if (p.groupId === groupId) setQueuePos(p.position);
    };
    // 表情回应更新：按消息 id 原位替换回应列表（AI 私聊消息只发到本人房间，列表里没有就不处理）
    const onReaction = (p: { messageId: string; reactions: ChatReaction[] }) => {
      setMessages((prev) => prev.map((m) => (m.id === p.messageId ? { ...m, reactions: p.reactions } : m)));
    };

    socket.on('message:new', onNew);
    socket.on('message:recalled', onRecalled);
    socket.on('message:reaction', onReaction);
    socket.on('ai:typing', onTyping);
    socket.on('ai:queued', onQueued);
    return () => {
      socket.off('connect', onConnect);
      socket.off('message:new', onNew);
      socket.off('message:recalled', onRecalled);
      socket.off('message:reaction', onReaction);
      socket.off('ai:typing', onTyping);
      socket.off('ai:queued', onQueued);
    };
  }, [socket, groupId, loadHistory]);

  // 兜底同步：页面可见时每 15 秒静默拉一次 + 回到前台/窗口聚焦时立即拉。
  // socket 事件万一丢失（弱网/代理/事件漏发）也能把组员消息补回来
  useEffect(() => {
    const sync = () => {
      if (document.visibilityState === 'visible') loadHistory(true);
    };
    const timer = setInterval(sync, 15000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') sync();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [loadHistory]);

  // 用户是否贴近列表底部：新消息到达时只在贴近底部才自动滚底，回看历史时不打断
  const nearBottomRef = useRef(true);

  // 新消息自动滚底（不再依赖 tab：切标签不强制滚底，由下方恢复逻辑接管）
  useEffect(() => {
    if (!nearBottomRef.current) return;
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, aiTyping, queuePos]);

  // 滚动位置记忆：切标签 / 切去学习笔记再回来时，恢复该标签上次停留的位置
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || loading) return;
    const saved = getScrollPos(`${groupId}|${tab}`);
    if (saved != null) el.scrollTop = saved;
  }, [tab, groupId, loading]);

  // ===== 多选转发/分享（微信式）：右键消息进入，勾选多条后合并转发 =====
  // 小组标签 → 转发到 AI 讨论（写入 AI 草稿）；AI 标签 → 分享到小组讨论（直接发出）
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // 关键字搜索：过滤当前标签的消息（发送者或内容包含关键字）
  const [keyword, setKeyword] = useState('');
  // 多选存入笔记进行中（按钮转圈防重复提交）
  const [savingNotes, setSavingNotes] = useState(false);
  // 「已添加到学习笔记」浮动提示（自动消失）
  const [noteSavedTip, setNoteSavedTip] = useState(false);

  // 当前标签下可见消息
  const shown = messages.filter((m) => m.type === tab);
  // 关键字过滤：搜索时只显示匹配的消息（已撤回的不参与搜索）
  const kw = keyword.trim().toLowerCase();
  const matched = kw
    ? shown.filter(
        (m) =>
          !m.recalledAt &&
          ((m.content ?? '').toLowerCase().includes(kw) || (m.senderName ?? '').toLowerCase().includes(kw)),
      )
    : shown;

  // 切换标签（小组/AI）时退出多选模式：引用清除 + 多选状态复位 + 清空搜索
  useEffect(() => {
    setQuoting(null);
    setSelectMode(false);
    setSelectedIds(new Set());
    setKeyword('');
  }, [tab]);

  // 多选模式下按 Esc 退出
  useEffect(() => {
    if (!selectMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectMode(false);
        setSelectedIds(new Set());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectMode]);

  // 进入多选模式（右键菜单「多选」）：默认勾选触发菜单的那条
  const enterSelectMode = (msg: ChatMessage) => {
    setSelectMode(true);
    setSelectedIds(new Set([msg.id]));
    setCtxMenu(null);
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // 当前标签下可转发的消息（搜索时仅在匹配结果里全选，排除已撤回的）
  const selectableMessages = () => matched.filter((m) => !m.recalledAt);

  // 全选 / 取消全选
  const selectAll = () => {
    const all = selectableMessages();
    setSelectedIds((prev) => (prev.size === all.length ? new Set() : new Set(all.map((m) => m.id))));
  };

  // 勾选的消息 → 聊天记录文本（两条转发路径共用；附件以 [图片]/[文件] 标注）
  const buildTranscript = (sel: ChatMessage[]) =>
    sel
      .map((m) => {
        let body = (m.content || '').trim();
        const files = m.attachments?.length
          ? m.attachments
          : m.filePath
            ? [{ path: m.filePath, origName: m.fileOrigName }]
            : [];
        const attachLabel = files
          .map((f) => (isImageFileName(f.path) ? '[图片]' : `[文件] ${f.origName ?? ''}`))
          .join(' ');
        if (attachLabel) body = body ? `${body} ${attachLabel}` : attachLabel;
        return `${m.isAiReply ? 'AI 助手' : m.senderName}：${body}`;
      })
      .join('\n');

  // 选中的消息（按时间排序，排除已撤回）
  const selectedMessages = () =>
    selectableMessages()
      .filter((m) => selectedIds.has(m.id))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  // 把勾选的消息按时间顺序拼成聊天记录，写入 AI 讨论草稿（由 ReadingRoom 切标签）
  const forwardSelectedToAi = () => {
    const sel = selectedMessages();
    if (!sel.length) return;
    const transcript = `【小组讨论记录】\n${buildTranscript(sel)}\n\n请结合以上聊天记录：`;
    onForwardToAi?.(transcript);
    setSelectMode(false);
    setSelectedIds(new Set());
  };

  // AI 标签多选分享：把勾选的 AI 对话拼成聊天记录，写入小组讨论草稿
  // （由 ReadingRoom 切到小组标签，学生可编辑/补充后再手动发送）
  const shareSelectedToPeer = () => {
    const sel = selectedMessages();
    if (!sel.length) return;
    const transcript = `【AI 讨论记录】\n${buildTranscript(sel)}`;
    onShareToPeerDraft?.(transcript);
    setSelectMode(false);
    setSelectedIds(new Set());
  };

  // AI 标签多选存入学习笔记：拼成聊天记录保存为一条普通笔记（自动关联当前文献）
  const addSelectedToNotes = async () => {
    const sel = selectedMessages();
    if (!sel.length || savingNotes) return;
    const transcript = `【AI 讨论记录】\n${buildTranscript(sel)}`;
    setSavingNotes(true);
    try {
      await api.post(`/notes/${classroomId}`, { content: transcript, documentId: documentId ?? undefined });
      onNotesAdded?.();
      setSelectMode(false);
      setSelectedIds(new Set());
      setNoteSavedTip(true);
      setTimeout(() => setNoteSavedTip(false), 2500);
    } catch (err: any) {
      console.error('存入笔记失败', err);
      alert(err.response?.data?.error || '存入笔记失败');
    } finally {
      setSavingNotes(false);
    }
  };

  // 消息表情回应（微信式：同一表情再点一次取消）

  // 上传聊天附件（粘贴 / 拖拽 / 附件按钮共用；图片与文档统一走 /chat/file，一次最多 5 个）
  // 队列式：上传中再来新文件不丢弃，排到当前批次后面按顺序依次上传
  const uploadFiles = (files: File[]) => {
    const valid = files.filter((file) => {
      if (!isAllowedFileName(file.name)) {
        alert(`「${file.name}」不支持：仅支持图片（PNG / JPG / GIF / WebP）与 PDF / Word / PPT / Excel / XMind 文件`);
        return false;
      }
      if (file.size > 50 * 1024 * 1024) {
        alert(`「${file.name}」超过 50MB，已忽略`);
        return false;
      }
      return true;
    });
    if (!valid.length) return;
    const room = MAX_PENDING_FILES - pendingFilesRef.current.length - uploadQueueRef.current.length;
    if (room <= 0) {
      alert(`一次最多发送 ${MAX_PENDING_FILES} 个文件或图片`);
      return;
    }
    const list = valid.slice(0, room);
    if (valid.length > room) {
      alert(`一次最多发送 ${MAX_PENDING_FILES} 个文件或图片，已忽略多余的 ${valid.length - room} 个`);
    }
    uploadQueueRef.current.push(...list);
    setUploadCount((n) => n + list.length);
    // 已有队列在跑：追加后由它处理
    if (uploadingRef.current) return;
    uploadingRef.current = true;
    void (async () => {
      try {
        while (uploadQueueRef.current.length) {
          const file = uploadQueueRef.current.shift()!;
          try {
            const fd = new FormData();
            fd.append('file', file);
            const res = await api.post('/chat/file', fd);
            const isImage = isImageFileName(file.name);
            const entry = {
              fileName: res.data.fileName,
              preview: isImage ? URL.createObjectURL(file) : null,
              isImage,
              origName: file.name,
              size: file.size,
            };
            // ref 同步先行：循环内连续上传时容量检查读到的是最新值
            pendingFilesRef.current = [...pendingFilesRef.current, entry];
            setPendingFiles(pendingFilesRef.current);
          } catch (err: any) {
            console.error('附件上传失败', err);
            const status: number | undefined = err.response?.status;
            const msg: string | undefined = err.response?.data?.error;
            // nginx（>55m 直接 413）与 multer（>50m 中文报错）都归一成大小限制提醒
            if (status === 413 || /过大|too large/i.test(String(msg))) {
              alert(`「${file.name}」过大，单个附件不能超过 50MB`);
            } else {
              alert(`「${file.name}」上传失败：${msg || '请稍后重试'}`);
            }
          } finally {
            setUploadCount((n) => n - 1);
          }
        }
      } finally {
        uploadingRef.current = false;
      }
    })();
  };

  const pickFile = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length) uploadFiles(files);
    e.target.value = ''; // 允许连续选择同一个
  };

  const removePendingFile = (index: number) => {
    setPendingFiles((prev) => {
      const f = prev[index];
      if (f?.preview) URL.revokeObjectURL(f.preview);
      const next = prev.filter((_, i) => i !== index);
      pendingFilesRef.current = next;
      return next;
    });
  };

  // 拖拽附件进入输入区：高亮提示；松手即上传（仅取第一个支持的文件，其余忽略）
  // 注意 dragover 阶段浏览器不暴露 files，只能通过 types 判断是否携带文件
  const onDragOver = (e: DragEvent) => {
    e.preventDefault();
    if (Array.from(e.dataTransfer.types).includes('Files')) {
      setDragOver(true);
    }
  };
  const onDragLeave = (e: DragEvent) => {
    e.preventDefault();
    // 拖动经过子元素时也会触发 dragleave，仅当真正离开容器才取消高亮
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDragOver(false);
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files).filter((f) => isAllowedFileName(f.name));
    if (files.length) uploadFiles(files);
  };

  const send = () => {
    const content = input.trim();
    const files = pendingFiles;
    if (!content && !files.length && !quoting) return;
    // files 数组优先；同时冗余发首附件的 filePath/fileOrigName，
    // 升级部署瞬间旧服务端仍按单附件兼容处理
    const payload = {
      groupId,
      documentId,
      content,
      filePath: files[0]?.fileName ?? null,
      fileOrigName: files[0]?.origName ?? null,
      files: files.map((f) => ({ path: f.fileName, origName: f.origName })),
    };
    if (tab === 'PEER') {
      socket.emit('peer:send', { ...payload, quoteId: quoting?.id ?? null });
    } else {
      socket.emit('ai:send', payload);
    }
    setInput('');
    for (const f of files) {
      if (f.preview) URL.revokeObjectURL(f.preview);
    }
    pendingFilesRef.current = [];
    setPendingFiles([]);
    setQuoting(null);
  };

  // 消息表情回应（微信式：同一表情再点一次取消）
  const toggleReaction = (messageId: string, emoji: string) => {
    socket.emit('reaction:toggle', { messageId, emoji });
    setCtxMenu(null);
  };

  // 点击引用块跳回原消息并高亮
  const jumpToQuoted = (quoteId: string) => {
    const el = document.getElementById(`msg-${quoteId}`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.remove('msg-quote-flash');
    // 强制重排以重新触发动画
    void el.offsetWidth;
    el.classList.add('msg-quote-flash');
    setTimeout(() => el.classList.remove('msg-quote-flash'), 1600);
  };

  // 被引用提醒跳转：消息列表就绪后定位到目标消息
  useEffect(() => {
    if (!jumpToMessageId || loading) return;
    if (document.getElementById(`msg-${jumpToMessageId}`)) {
      jumpToQuoted(jumpToMessageId);
    }
    onJumpDone?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpToMessageId, messages, loading]);

  // 右键/双指点击消息 → 弹出操作菜单（引用 / 复制 / 粘贴 / 撤回）
  const openContextMenu = (e: ReactMouseEvent, msg: ChatMessage) => {
    e.preventDefault();
    e.stopPropagation();
    // 若正选中该消息内的文字，记录下来：复制时只复制选中部分
    let selectedText: string | null = null;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && e.currentTarget.contains(sel.anchorNode)) {
      const t = sel.toString();
      if (t.trim()) selectedText = t;
    }
    setCtxMenu({
      x: Math.min(e.clientX, window.innerWidth - 130),
      y: Math.min(e.clientY, window.innerHeight - 160),
      msg,
      selectedText,
    });
  };

  // 撤回自己的小组消息（服务端二次校验时限与归属）
  const recall = (msg: ChatMessage) => {
    socket.emit('peer:recall', { messageId: msg.id });
    setCtxMenu(null);
  };

  // 重新编辑：把撤回前保存的原文回填输入框并聚焦（发送后生成新消息）
  const reEdit = (id: string) => {
    const draft = recalledDrafts[id];
    if (!draft) return;
    setInput(draft);
    setRecalledDrafts((d) => {
      const { [id]: _removed, ...rest } = d;
      return rest;
    });
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  // 菜单外点击 / 滚动 / Esc 关闭
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('wheel', close, { passive: true });
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('wheel', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  return (
    <div className="relative flex h-full flex-col bg-white">
      {/* 关键字搜索条：过滤当前标签的消息 */}
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-ink-900/5 px-3">
        <Search size={14} className="shrink-0 text-ink-400" />
        <input
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setKeyword('');
          }}
          placeholder={tab === 'PEER' ? '搜索小组消息…' : '搜索 AI 对话…'}
          className="h-7 min-w-0 flex-1 rounded-lg border border-ink-900/10 bg-[#f7f8fa] px-2 text-sm text-ink-900 outline-none transition-colors placeholder:text-ink-500/50 focus:border-brand-500"
        />
        {kw ? (
          <>
            <span className="shrink-0 text-xs text-ink-400">{matched.length} 条</span>
            <button
              onClick={() => setKeyword('')}
              title="清空搜索"
              className="shrink-0 rounded p-0.5 text-ink-400 transition-colors hover:bg-ink-900/5 hover:text-ink-900"
            >
              <X size={13} />
            </button>
          </>
        ) : null}
      </div>
      {/* 消息流 */}
      <div
        ref={scrollRef}
        onScroll={() => {
          const el = scrollRef.current;
          if (!el) return;
          nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          // 持续记录当前标签的停留位置（组件外存储，卸载重挂也不丢）
          saveScrollPos(`${groupId}|${tab}`, el.scrollTop);
        }}
        className="flex-1 space-y-3 overflow-auto p-4"
      >
        {loading ? (
          <div className="flex h-full items-center justify-center text-ink-500">
            <Loader2 className="animate-spin" />
          </div>
        ) : shown.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-sm text-ink-500">
            {tab === 'PEER' ? (
              <>
                <Users size={32} className="mb-2 opacity-30" />
                和小组成员边读边聊，分享你的想法
              </>
            ) : (
              <>
                <Bot size={32} className="mb-2 opacity-30" />
                向 AI 提问，它会结合当前文献与你讨论
              </>
            )}
          </div>
        ) : kw && matched.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-sm text-ink-500">
            <Search size={28} className="mb-2 opacity-30" />
            没有找到包含「{keyword.trim()}」的消息
          </div>
        ) : (
          matched.map((m) => (
            <Bubble
              key={m.id}
              msg={m}
              mine={m.senderId === me.id && !m.isAiReply}
              meId={me.id}
              canQuote={tab === 'PEER'}
              canRecall={canRecallMsg(m, me.id)}
              reEditDraft={m.senderId === me.id && !m.isAiReply ? recalledDrafts[m.id] : undefined}
              fontPx={fontPx}
              selectMode={selectMode && !m.recalledAt}
              selected={selectedIds.has(m.id)}
              onToggleSelect={toggleSelect}
              onQuote={setQuoting}
              onRecall={recall}
              onReEdit={reEdit}
              onToggleReaction={toggleReaction}
              onJumpToQuoted={jumpToQuoted}
              onContextMenu={openContextMenu}
            />
          ))
        )}
        {tab === 'AI' && queuePos !== null && (
          <div className="flex items-center gap-2 text-sm text-violet-500">
            <Bot size={16} />
            <span className="flex gap-1">
              <Dot /> <Dot delay="0.15s" /> <Dot delay="0.3s" />
            </span>
            提问人数较多，排队中，第 {queuePos} 位…
          </div>
        )}
        {tab === 'AI' && aiTyping && queuePos === null && (
          <div className="flex items-center gap-2 text-sm text-violet-500">
            <Bot size={16} />
            <span className="flex gap-1">
              <Dot /> <Dot delay="0.15s" /> <Dot delay="0.3s" />
            </span>
            AI 正在思考…
          </div>
        )}
      </div>

      {/* 多选模式底部操作栏（微信式）：替代输入区 */}
      {selectMode ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-ink-900/5 bg-white px-3 py-3">
          <button
            onClick={() => {
              setSelectMode(false);
              setSelectedIds(new Set());
            }}
            className="rounded-lg px-2.5 py-1.5 text-sm text-ink-500 transition-colors hover:bg-ink-900/5 hover:text-ink-900"
          >
            取消
          </button>
          <button
            onClick={selectAll}
            className="rounded-lg px-2.5 py-1.5 text-sm text-ink-700 transition-colors hover:bg-ink-900/5"
          >
            {selectableMessages().length > 0 && selectedIds.size === selectableMessages().length ? '取消全选' : '全选'}
          </button>
          <span className="hidden min-w-0 flex-1 text-center text-xs text-ink-500 md:inline">
            已选 {selectedIds.size} 条{selectedIds.size > 0 ? '，点击消息可勾选/取消' : '，点击消息勾选'}
          </span>
          {tab === 'AI' ? (
            <>
              <button
                onClick={addSelectedToNotes}
                disabled={selectedIds.size === 0 || savingNotes}
                className={cn(
                  'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-white transition-all active:scale-95 disabled:opacity-40',
                  'bg-amber-500 hover:bg-amber-600',
                )}
              >
                {savingNotes ? <Loader2 size={14} className="animate-spin" /> : <NotebookPen size={14} />} 添加到学习笔记
              </button>
              <button
                onClick={shareSelectedToPeer}
                disabled={selectedIds.size === 0}
                className={cn(
                  'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-white transition-all active:scale-95 disabled:opacity-40',
                  'bg-brand-500 hover:bg-brand-600',
                )}
              >
                <Users size={14} /> 分享到小组讨论
              </button>
            </>
          ) : (
            <button
              onClick={forwardSelectedToAi}
              disabled={selectedIds.size === 0}
              className={cn(
                'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-white transition-all active:scale-95 disabled:opacity-40',
                'bg-violet-500 hover:brightness-110',
              )}
            >
              <Bot size={14} /> 转发到AI讨论
            </button>
          )}
        </div>
      ) : (
        // 输入区（支持拖拽附件进来）
        <div className="border-t border-ink-900/5 p-3">
        <div
          onDragOver={onDragOver}          onDragLeave={onDragLeave}
          onDrop={onDrop}
          className={cn(
            'relative rounded-xl border p-2',
            dragOver
              ? 'border-brand-500 border-dashed bg-brand-50/60'
              : 'border-ink-900/10 bg-[#f7f8fa] focus-within:border-brand-500',
          )}
        >
          {dragOver && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center text-sm font-medium text-brand-600">拖拽文件到此处发送</div>
          )}
          {/* 引用条：正在引用的消息 */}
          {quoting && (
            <div className="mb-1.5 flex items-center gap-1.5 rounded-lg border-l-2 border-brand-500 bg-brand-50 px-2 py-1 text-xs text-ink-700">
              <Quote size={12} className="shrink-0 text-brand-500" />
              <span className="shrink-0 font-medium text-brand-700">{quoting.senderName}</span>
              <span className="min-w-0 flex-1 truncate">
                {quoting.content ||
                  (quoting.attachments?.length || quoting.filePath
                    ? isImageFileName(quoting.attachments?.[0]?.path ?? quoting.filePath ?? '')
                      ? '[图片]'
                      : `[文件] ${quoting.attachments?.[0]?.origName ?? quoting.fileOrigName ?? ''}`
                    : '')}
              </span>
              <button
                onClick={() => setQuoting(null)}
                title="取消引用"
                className="shrink-0 rounded p-0.5 text-ink-400 hover:bg-ink-900/5 hover:text-ink-900"
              >
                <X size={12} />
              </button>
            </div>
          )}
          {/* 待发送附件预览：图片缩略图 / 文件卡片（多附件平铺，各自可移除） */}
          {pendingFiles.length > 0 && (
            <div className="mb-1.5 flex flex-wrap gap-1.5">
              {pendingFiles.map((f, i) =>
                f.isImage ? (
                  <div key={f.fileName} className="relative inline-block">
                    <img
                      src={f.preview!}
                      alt="待发送图片"
                      className="h-20 max-w-[160px] rounded-lg border border-ink-900/10 object-cover"
                    />
                    <button
                      onClick={() => removePendingFile(i)}
                      title="移除图片"
                      className="absolute -right-1.5 -top-1.5 rounded-full bg-ink-900/70 p-0.5 text-white transition-colors hover:bg-ink-900"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ) : (
                  <div
                    key={f.fileName}
                    className="relative inline-flex max-w-[280px] items-center gap-2 rounded-lg border border-ink-900/10 bg-white px-2.5 py-1.5"
                  >
                    <FileText size={18} className="shrink-0 text-brand-500" />
                    <span className="min-w-0 flex-1 truncate text-xs text-ink-900" title={f.origName}>
                      {f.origName}
                    </span>
                    <span className="shrink-0 text-[10px] text-ink-400">{formatSize(f.size)}</span>
                    <button
                      onClick={() => removePendingFile(i)}
                      title="移除文件"
                      className="shrink-0 rounded p-0.5 text-ink-400 transition-colors hover:bg-ink-900/5 hover:text-ink-900"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ),
              )}
            </div>
          )}
          {/* 表情面板（微信风格：上方表情网格 + 底部分类标签，最近使用排最前） */}
          {emojiOpen && (
            <div className="mb-1.5" onClick={(e) => e.stopPropagation()}>
              <div className="grid h-40 grid-cols-10 content-start gap-0.5 overflow-y-auto rounded-lg border border-ink-900/10 bg-white p-1.5">
                {(emojiCat === 'recent' ? recentEmojis : EMOJI_CATEGORIES.find((c) => c.key === emojiCat)!.emojis).map((emoji, i) => (
                  <button
                    key={`${emoji}-${i}`}
                    onClick={() => insertEmoji(emoji)}
                    className="rounded p-0.5 text-xl leading-none transition-colors hover:bg-ink-900/5"
                  >
                    {emoji}
                  </button>
                ))}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-0.5 px-0.5">
                {recentEmojis.length > 0 && (
                  <button
                    onClick={() => setEmojiCat('recent')}
                    className={cn(
                      'rounded px-1.5 py-0.5 text-xs transition-colors',
                      emojiCat === 'recent' ? 'bg-ink-900/10 text-ink-900' : 'text-ink-500 hover:bg-ink-900/5',
                    )}
                  >
                    最近
                  </button>
                )}
                {EMOJI_CATEGORIES.map((c) => (
                  <button
                    key={c.key}
                    onClick={() => setEmojiCat(c.key)}
                    className={cn(
                      'rounded px-1.5 py-0.5 text-xs transition-colors',
                      emojiCat === c.key ? 'bg-ink-900/10 text-ink-900' : 'text-ink-500 hover:bg-ink-900/5',
                    )}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="flex items-end gap-2">
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onPaste={(e) => {
                // 支持直接粘贴截图/图片文件（文档仍需点击 📎 或拖拽）
                const files = Array.from(e.clipboardData.files).filter((f) =>
                  isImageFileName(f.name) || f.type.startsWith('image/'),
                );
                if (files.length) {
                  e.preventDefault();
                  uploadFiles(files);
                }
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                // Ctrl+Enter / Cmd+Enter（Mac）：换行不发送
                if (e.ctrlKey || e.metaKey) {
                  e.preventDefault();
                  const el = textareaRef.current;
                  if (!el) return;
                  const { selectionStart, selectionEnd } = el;
                  setInput(input.slice(0, selectionStart) + '\n' + input.slice(selectionEnd));
                  requestAnimationFrame(() => {
                    el.selectionStart = el.selectionEnd = selectionStart + 1;
                  });
                  return;
                }
                if (!e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              rows={1}
              placeholder={tab === 'PEER' ? '对小组成员说点什么…' : '向 AI 提问…'}
              style={{ fontSize: fontPx }}
              className="max-h-72 min-h-[36px] flex-1 resize-none overflow-y-auto bg-transparent px-2 py-1.5 leading-relaxed text-ink-900 outline-none transition-[height] duration-150 ease-out placeholder:text-ink-500/50"
            />
            <button
              onClick={(e) => {
                e.stopPropagation();
                setEmojiOpen((v) => !v);
              }}
              title="表情"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-ink-400 transition-colors hover:bg-ink-900/5 hover:text-ink-900"
            >
              <Smile size={16} />
            </button>
            <button
              onClick={startScreenshot}
              title="截图（框选页面区域发送）"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-ink-400 transition-colors hover:bg-ink-900/5 hover:text-ink-900"
            >
              {shotting ? <Loader2 size={16} className="animate-spin" /> : <Scissors size={16} />}
            </button>
            <button
              onClick={() => fileInputRef.current?.click()}
              title="发送图片或文件（一次最多 5 个）"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-ink-400 transition-colors hover:bg-ink-900/5 hover:text-ink-900"
            >
              {uploadCount > 0 ? <Loader2 size={16} className="animate-spin" /> : <Paperclip size={16} />}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp,.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.xmind"
              multiple
              className="hidden"
              onChange={pickFile}
            />
            <button
              onClick={send}
              disabled={!input.trim() && pendingFiles.length === 0 && !quoting}
              className={cn(
                'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-white transition-all active:scale-90 disabled:opacity-40',
                tab === 'PEER' ? 'bg-brand-500 hover:bg-brand-600' : 'bg-violet-500 hover:brightness-110',
              )}
            >
              <Send size={16} />
            </button>
          </div>
        </div>
      </div>
      )}

      {/* 右键/双指点击消息的操作菜单：快捷表情回应 / 引用 / 复制 / 撤回 */}
      {ctxMenu && (
        <div
          className="fixed z-[90] min-w-[112px] rounded-lg border border-ink-900/10 bg-white py-1 shadow-lg"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
        >
          {!ctxMenu.msg.recalledAt && (
            <div className="flex items-center gap-0.5 border-b border-ink-900/5 px-2 py-1.5">
              {REACTION_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleReaction(ctxMenu.msg.id, emoji);
                  }}
                  title="回应"
                  className="rounded p-0.5 text-lg leading-none transition-transform hover:scale-125"
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}
          {tab === 'PEER' && !ctxMenu.msg.isAiReply && !ctxMenu.msg.recalledAt && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                setQuoting(ctxMenu.msg);
                setCtxMenu(null);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-ink-900 hover:bg-ink-900/5"
            >
              <Quote size={13} className="text-brand-500" /> 引用
            </button>
          )}
          <button
            onClick={(e) => {
              e.stopPropagation();
              void copyText(ctxMenu.selectedText || ctxMenu.msg.content);
              setCtxMenu(null);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-ink-900 hover:bg-ink-900/5"
          >
            <Copy size={13} className="text-ink-500" />
            {ctxMenu.selectedText ? '复制选中文字' : '复制'}
          </button>
          {!ctxMenu.msg.recalledAt && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                enterSelectMode(ctxMenu.msg);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-ink-900 hover:bg-ink-900/5"
            >
              <ListChecks size={13} className="text-brand-500" /> 多选
            </button>
          )}
          {canRecallMsg(ctxMenu.msg, me.id) && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                recall(ctxMenu.msg);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-red-500 hover:bg-red-500/5"
            >
              <Undo2 size={13} className="text-red-500" /> 撤回
            </button>
          )}
        </div>
      )}

      {/* 存入笔记成功提示（自动消失） */}
      {noteSavedTip && (
        <div className="pointer-events-none absolute left-1/2 top-16 z-30 -translate-x-1/2 rounded-full bg-ink-900/85 px-3.5 py-1.5 text-xs font-medium text-white shadow-lg">
          已添加到学习笔记
        </div>
      )}

      {/* 截图框选遮罩（微信式）：拖动画框/移动选区，双击或 ✓ 确认，Esc 取消 */}
      {shot && <ShotOverlay shot={shot} onConfirm={onShotConfirm} onCancel={closeShot} />}
    </div>
  );
}

// AI 回复的 Markdown 渲染已抽取为共享组件 MarkdownContent（与教师端问答详情共用样式）

// ===== 截图框选遮罩（微信式）=====
// 全屏显示页面快照，拖动鼠标/手指画框选区（选区外压暗），拖动选区内部可平移；
// 双击 / Enter / ✓ 确认裁剪并回调文件，Esc / ✕ 取消
function ShotOverlay({
  shot,
  onConfirm,
  onCancel,
}: {
  shot: PageShot;
  onConfirm: (file: File) => void;
  onCancel: () => void;
}) {
  // 选区（CSS px，相对视口）；null = 尚未框选
  const [sel, setSel] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  // 拖动状态：draw=画新框，move=平移已有选区
  const dragRef = useRef<{ mode: 'draw' | 'move'; startX: number; startY: number; orig: { x: number; y: number } | null } | null>(null);
  // 快照 <img> 加载完成才能裁剪
  const imgRef = useRef<HTMLImageElement>(null);
  const [imgReady, setImgReady] = useState(false);

  // Enter 确认 / Esc 取消
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCancel();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        confirm();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, imgReady]);

  // 裁剪选区 → PNG 文件
  const confirm = () => {
    if (!sel || sel.w < 8 || sel.h < 8 || !imgReady) return;
    const img = imgRef.current;
    if (!img) return;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(sel.w * shot.scale));
    c.height = Math.max(1, Math.round(sel.h * shot.scale));
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(
      img,
      sel.x * shot.scale,
      sel.y * shot.scale,
      sel.w * shot.scale,
      sel.h * shot.scale,
      0,
      0,
      c.width,
      c.height,
    );
    c.toBlob((blob) => {
      if (!blob) return;
      onConfirm(new File([blob], shotFileName(), { type: 'image/png' }));
    }, 'image/png');
  };

  const clampSel = (x: number, y: number, w: number, h: number) => {
    const cw = Math.min(Math.max(w, 0), shot.w - Math.max(x, 0));
    const ch = Math.min(Math.max(h, 0), shot.h - Math.max(y, 0));
    return { x: Math.max(0, Math.min(x, shot.w - 1)), y: Math.max(0, Math.min(y, shot.h - 1)), w: cw, h: ch };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const px = e.clientX;
    const py = e.clientY;
    if (sel && px >= sel.x && px <= sel.x + sel.w && py >= sel.y && py <= sel.y + sel.h) {
      dragRef.current = { mode: 'move', startX: px, startY: py, orig: { x: sel.x, y: sel.y } };
    } else {
      dragRef.current = { mode: 'draw', startX: px, startY: py, orig: null };
      setSel({ x: px, y: py, w: 0, h: 0 });
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const px = Math.min(Math.max(e.clientX, 0), shot.w);
    const py = Math.min(Math.max(e.clientY, 0), shot.h);
    if (drag.mode === 'draw') {
      const x = Math.min(drag.startX, px);
      const y = Math.min(drag.startY, py);
      setSel(clampSel(x, y, Math.abs(px - drag.startX), Math.abs(py - drag.startY)));
    } else if (drag.orig && sel) {
      const nx = drag.orig.x + (px - drag.startX);
      const ny = drag.orig.y + (py - drag.startY);
      setSel(clampSel(Math.min(Math.max(nx, 0), shot.w - sel.w), Math.min(Math.max(ny, 0), shot.h - sel.h), sel.w, sel.h));
    }
  };

  const onPointerUp = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    // 画框松手时区域过小视为点击：清除选区（回到十字光标状态）
    if (drag?.mode === 'draw') {
      setSel((s) => (s && (s.w < 8 || s.h < 8) ? null : s));
    }
  };

  const hasSel = !!sel && sel.w >= 8 && sel.h >= 8;

  return (
    <div
      className="fixed inset-0 z-[100] touch-none select-none bg-ink-900/30"
      style={{ cursor: hasSel ? 'move' : 'crosshair' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={(e) => {
        // 双击选区内确认（pointer capture 会把 click/dblclick 重定向到本根元素，
        // 所以确认逻辑必须挂在根上，按坐标判断是否落在选区内）
        if (
          sel &&
          e.clientX >= sel.x &&
          e.clientX <= sel.x + sel.w &&
          e.clientY >= sel.y &&
          e.clientY <= sel.y + sel.h
        ) {
          confirm();
        }
      }}
    >
      {/* 页面快照（objectURL，加载完成才能裁剪） */}
      <img
        ref={imgRef}
        src={shot.url}
        alt="页面截图"
        draggable={false}
        onLoad={() => setImgReady(true)}
        className="pointer-events-none absolute left-0 top-0"
        style={{ width: shot.w, height: shot.h }}
      />
      {/* 未框选时的操作提示 */}
      {!hasSel && (
        <div className="pointer-events-none absolute left-1/2 top-6 z-10 -translate-x-1/2 whitespace-nowrap rounded-full bg-ink-900/80 px-4 py-1.5 text-xs font-medium text-white shadow-lg">
          拖动框选要发送的区域，双击或按 ✓ 完成，按 Esc 取消
        </div>
      )}
      {/* 选区：白色边框 + 巨大投影把四周压暗（微信式） */}
      {sel && (
        <div
          className="absolute border border-white/90"
          style={{
            left: sel.x,
            top: sel.y,
            width: sel.w,
            height: sel.h,
            boxShadow: '0 0 0 9999px rgba(15, 23, 42, 0.5)',
            cursor: hasSel ? 'move' : 'crosshair',
          }}
        >
          {/* 尺寸标签（微信式：显示在选区左上角上方） */}
          {hasSel && (
            <span
              className="pointer-events-none absolute -top-7 left-0 whitespace-nowrap rounded bg-ink-900/80 px-1.5 py-0.5 text-[11px] leading-none text-white"
              style={sel.y < 30 ? { top: 2 } : undefined}
            >
              {Math.round(sel.w * shot.scale)} × {Math.round(sel.h * shot.scale)}
            </span>
          )}
          {/* 确认 / 取消工具条（跟随选区右下角，超出视口时翻转） */}
          {hasSel && (
            <div
              className="absolute flex items-center gap-1"
              style={
                sel.x + sel.w + 76 > shot.w || sel.y + sel.h + 40 > shot.h
                  ? { right: 0, bottom: 4 }
                  : { left: sel.w + 4, top: sel.h + 4 }
              }
            >
              <button
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  confirm();
                }}
                title="完成截图（双击或 Enter）"
                className="flex h-7 w-7 items-center justify-center rounded bg-brand-500 text-white shadow transition-colors hover:bg-brand-600"
              >
                <Check size={14} strokeWidth={3} />
              </button>
              <button
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onCancel();
                }}
                title="取消截图（Esc）"
                className="flex h-7 w-7 items-center justify-center rounded bg-ink-900/80 text-white shadow transition-colors hover:bg-ink-900"
              >
                <X size={14} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Bubble({
  msg,
  mine,
  meId,
  canQuote,
  canRecall,
  reEditDraft,
  fontPx,
  selectMode,
  selected,
  onToggleSelect,
  onQuote,
  onRecall,
  onReEdit,
  onToggleReaction,
  onJumpToQuoted,
  onContextMenu,
}: {
  msg: ChatMessage;
  mine: boolean;
  /** 当前用户 id（高亮自己点过的回应、点胶囊切换自己的回应） */
  meId: string;
  /** 小组讨论标签下显示「引用」按钮 */
  canQuote: boolean;
  /** 自己 2 分钟内的小组消息显示「撤回」按钮 */
  canRecall: boolean;
  /** 自己撤回的文本消息原文：存在则显示「重新编辑」 */
  reEditDraft?: string;
  /** 聊天字号（设置里三档可调，立即生效） */
  fontPx: number;
  /** 多选转发模式：整条消息可点击勾选，内部交互（图片/引用跳转等）禁用 */
  selectMode: boolean;
  /** 多选模式下是否已勾选 */
  selected: boolean;
  onToggleSelect: (id: string) => void;
  onQuote: (m: ChatMessage) => void;
  onRecall: (m: ChatMessage) => void;
  onReEdit: (id: string) => void;
  onToggleReaction: (messageId: string, emoji: string) => void;
  onJumpToQuoted: (quoteId: string) => void;
  /** 右键/双指点击（Mac）/Windows 右键 → 操作菜单 */
  onContextMenu: (e: ReactMouseEvent, msg: ChatMessage) => void;
}) {
  const isAi = msg.isAiReply;
  // 转发到小组讨论的 AI 记录（多选分享拼接，以「【AI 讨论记录】」标记，可能追加在草稿后）：
  // 内容含 AI 回复的 Markdown，需按 Markdown 渲染而不是纯文本
  const isAiTranscript = !isAi && (msg.content ?? '').includes('【AI 讨论记录】');
  // 附件列表：新消息走 attachments 数组；旧服务端响应/旧消息回退 filePath
  const files = msg.attachments?.length
    ? msg.attachments
    : msg.filePath
      ? [{ path: msg.filePath, origName: msg.fileOrigName }]
      : [];
  // 表情回应按 emoji 聚合（计数 + 名单；点胶囊切换自己的回应）
  const reactionGroups = Object.values(
    (msg.reactions ?? []).reduce<Record<string, { emoji: string; users: string[]; count: number; mine: boolean }>>((acc, r) => {
      const g = (acc[r.emoji] ??= { emoji: r.emoji, users: [], count: 0, mine: false });
      g.users.push(r.userName);
      g.count += 1;
      if (r.userId === meId) g.mine = true;
      return acc;
    }, {}),
  );
  // 已撤回：仅保留灰色提示（id 供引用跳转定位）；有保存原文时可「重新编辑」
  if (msg.recalledAt) {
    return (
      <div
        id={`msg-${msg.id}`}
        className={cn('flex items-center gap-2', mine ? 'justify-end' : 'justify-start')}
      >
        <span className="px-1 text-xs text-ink-400">
          {mine ? '你' : msg.senderName}撤回了一条消息
        </span>
        {mine && reEditDraft && (
          <button
            onClick={() => onReEdit(msg.id)}
            className="rounded px-1 text-xs font-medium text-brand-500 transition-colors hover:bg-brand-50 hover:text-brand-600"
          >
            重新编辑
          </button>
        )}
      </div>
    );
  }
  return (
    <div
      id={`msg-${msg.id}`}
      className={cn('group flex animate-fade-in-up flex-col', mine ? 'items-end' : 'items-start', selectMode && 'cursor-pointer')}
      onClick={selectMode ? () => onToggleSelect(msg.id) : undefined}
      onContextMenu={(e) => {
        if (selectMode) return;
        onContextMenu(e, msg);
      }}
    >
      <div className="mb-0.5 flex items-center gap-1.5 px-1 text-xs text-ink-500">
        {selectMode && (
          <span
            className={cn(
              'flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors',
              selected ? 'border-brand-500 bg-brand-500 text-white' : 'border-ink-900/25 bg-white',
            )}
          >
            {selected && <Check size={10} strokeWidth={3} />}
          </span>
        )}
        {isAi && <Bot size={12} className="text-violet-500" />}
        <span>{msg.senderName}</span>
        <span className="opacity-60">{new Date(msg.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>
        {canRecall && (
          <button
            onClick={() => onRecall(msg)}
            title="撤回这条消息（2 分钟内）"
            className="rounded p-0.5 text-ink-400 opacity-0 transition-opacity hover:bg-ink-900/5 hover:text-red-500 group-hover:opacity-100"
          >
            <Undo2 size={12} />
          </button>
        )}
        {canQuote && !isAi && (
          <button
            onClick={() => onQuote(msg)}
            title="引用这条消息"
            className="rounded p-0.5 text-ink-400 opacity-0 transition-opacity hover:bg-ink-900/5 hover:text-ink-900 group-hover:opacity-100"
          >
            <Quote size={12} />
          </button>
        )}
      </div>
      <div
        style={{ fontSize: fontPx }}
        className={cn(
          'max-w-[85%] rounded-2xl px-3.5 py-2 leading-relaxed',
          selectMode && selected && 'ring-2 ring-brand-400',
          selectMode && 'pointer-events-none',
          isAi
            ? 'rounded-tl-sm bg-violet-500/10 text-ink-900'
            : mine
              ? 'rounded-tr-sm bg-brand-500 text-white'
              : 'rounded-tl-sm bg-ink-900/5 text-ink-900',
          // AI 回复与转发的 AI 记录走 Markdown 渲染（自带段落间距），其余保持纯文本换行
          isAi || isAiTranscript ? '' : 'whitespace-pre-wrap',
          // 自己发出的 AI 记录在深色气泡里：链接/引用等元素强制继承白色，保证对比度
          mine && isAiTranscript && '[&_a]:text-inherit [&_blockquote]:text-inherit',
        )}
      >
        {isAi ? (
          <MarkdownContent content={msg.content} />
        ) : msg.quote ? (
          <button
            onClick={() => onJumpToQuoted(msg.quote!.id)}
            title="跳到原消息"
            className={cn(
              'mb-1 block w-full rounded-lg border-l-2 px-2 py-1 text-left text-xs leading-relaxed',
              mine ? 'border-white/60 bg-white/15' : 'border-ink-900/20 bg-black/5',
            )}
          >
            <span className="font-medium opacity-90">{msg.quote.senderName}：</span>
            <span className="opacity-75">
              {msg.quote.content
                ? truncate(msg.quote.content, 80)
                : msg.quote.hasImage
                  ? '[图片]'
                  : msg.quote.fileName
                    ? `[文件] ${truncate(msg.quote.fileName, 40)}`
                    : '[图片]'}
            </span>
          </button>
        ) : null}
        {!isAi && isAiTranscript && <MarkdownContent content={msg.content} />}
        {!isAi && !isAiTranscript && msg.content}
        {!isAi && files.length > 0 && (
          <div className={cn('flex flex-wrap gap-1.5', msg.content && 'mt-1')}>
            {files.map((f) =>
              isImageFileName(f.path) ? (
                <a
                  key={f.path}
                  href={chatFileUrl(f.path)}
                  target="_blank"
                  rel="noreferrer"
                  title="点击查看大图"
                >
                  <img
                    src={chatFileUrl(f.path)}
                    alt="聊天图片"
                    loading="lazy"
                    className="max-h-52 max-w-full rounded-lg bg-white/10 object-contain"
                  />
                </a>
              ) : (
                <a
                  key={f.path}
                  href={chatFileUrl(f.path)}
                  target="_blank"
                  rel="noreferrer"
                  download
                  title="点击下载文件"
                  className={cn(
                    'flex max-w-[240px] items-center gap-2 rounded-lg px-2.5 py-1.5 transition-colors',
                    mine ? 'bg-white/15 hover:bg-white/25' : 'bg-black/5 hover:bg-black/10',
                  )}
                >
                  <FileText size={18} className={mine ? 'shrink-0 text-white/80' : 'shrink-0 text-brand-500'} />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-xs font-medium" title={f.origName ?? undefined}>
                      {f.origName || '点击下载文件'}
                    </span>
                  </span>
                </a>
              ),
            )}
          </div>
        )}
      </div>
      {/* 表情回应胶囊（微信式：点一下加上/取消自己的同款回应，悬停看名单） */}
      {reactionGroups.length > 0 && (
        <div className={cn('mt-0.5 flex flex-wrap gap-1 px-1', mine ? 'justify-end' : 'justify-start', selectMode && 'pointer-events-none')}>
          {reactionGroups.map((g) => (
            <button
              key={g.emoji}
              onClick={() => onToggleReaction(msg.id, g.emoji)}
              title={g.users.join('、')}
              className={cn(
                'flex items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-xs leading-none transition-colors',
                g.mine
                  ? 'border-brand-500 bg-brand-50 text-brand-700'
                  : 'border-ink-900/10 bg-ink-900/5 text-ink-700 hover:bg-ink-900/10',
              )}
            >
              <span className="text-sm">{g.emoji}</span>
              {g.count > 1 && <span>{g.count}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

function Dot({ delay = '0s' }: { delay?: string }) {
  return (
    <span
      className="inline-block h-1.5 w-1.5 animate-bounce rounded-full bg-violet-500"
      style={{ animationDelay: delay }}
    />
  );
}
