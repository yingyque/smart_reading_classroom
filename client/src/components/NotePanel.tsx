import { useEffect, useRef, useState } from 'react';
import { NotebookPen, FileText, Pencil, Trash2, Loader2, X, Check, Users, Download, Search } from 'lucide-react';
import { api } from '../lib/api';
import { getScrollPos, saveScrollPos } from '../lib/scrollMemory';
import { NoteItem, DocumentLite } from '../types';
import { cn } from '../lib/cn';
import { csvCell, localDateStr, saveCsv } from '../lib/csv';

interface Props {
  classroomId: string;
  /** 当前正在阅读的文献（写笔记时自动关联） */
  documentId: string | null;
  documents: DocumentLite[];
  /** 外部笔记变化（如阅读器新增高亮）时递增，触发重新加载 */
  refreshKey?: number;
  /** 本面板增删改笔记后通知外部（阅读器高亮同步刷新） */
  onNotesChanged?: () => void;
  /** 输入框草稿（由 ReadingRoom 统一持有，切标签/卸载不丢） */
  draft: string;
  /** 草稿变化回调 */
  onDraftChange: (v: string) => void;
}

// 高亮颜色 → 引用块样式（左边框 + 底色，浅色系与 PDF 高亮一致；教师端 Analytics 复用）
export const HL_QUOTE_STYLE: Record<string, string> = {
  yellow: 'border-amber-300 bg-amber-50 text-amber-900',
  green: 'border-emerald-300 bg-emerald-50 text-emerald-900',
  blue: 'border-blue-300 bg-blue-50 text-blue-900',
  pink: 'border-pink-300 bg-pink-50 text-pink-900',
  purple: 'border-purple-300 bg-purple-50 text-purple-900',
};

// 划线笔记的引用块样式（左侧灰边 + 原文红色下划线，与 PDF 中的红线呼应）
const UNDERLINE_QUOTE_STYLE = 'border-slate-300 bg-slate-50 text-ink-900';

// 备注笔记的引用块样式（琥珀虚线边 + 底色，与 PDF 中的备注虚线框呼应）
const REMARK_QUOTE_STYLE = 'border-dashed border-amber-400 bg-amber-50 text-amber-900';

// 标注类笔记（高亮/划线/备注）：以 quote 为正文，content 是评论（备注的 content 是备注本身、必填）
const isAnnotation = (n: NoteItem) => n.kind === 'highlight' || n.kind === 'underline' || n.kind === 'remark';

// 标注引用块：高亮按颜色着底色；划线用灰底 + 原文红色下划线；备注用琥珀虚线框
function NoteQuote({ n }: { n: NoteItem }) {
  const isUnderline = n.kind === 'underline';
  const isRemark = n.kind === 'remark';
  return (
    <blockquote
      className={cn(
        'rounded-r-lg border-l-4 px-2.5 py-1.5 text-sm leading-relaxed',
        isUnderline
          ? UNDERLINE_QUOTE_STYLE
          : isRemark
            ? REMARK_QUOTE_STYLE
            : HL_QUOTE_STYLE[n.color || 'yellow'] ?? HL_QUOTE_STYLE.yellow,
      )}
    >
      <span className={isUnderline ? 'underline decoration-red-500 decoration-2 underline-offset-2' : undefined}>
        {n.quote}
      </span>
      {n.page != null && (
        <span className="ml-1.5 whitespace-nowrap text-[11px] font-normal opacity-70">
          （第 {n.page} 页）
        </span>
      )}
    </blockquote>
  );
}

// 学生学习笔记面板：本人笔记可编辑，同小组组员笔记只读互见
export default function NotePanel({ classroomId, documentId, documents, refreshKey, onNotesChanged, draft, onDraftChange }: Props) {
  const [notes, setNotes] = useState<NoteItem[]>([]);
  // 输入草稿由 ReadingRoom 统一持有：切到讨论标签（组件卸载）也不丢
  const input = draft;
  const setInput = onDraftChange;
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editInput, setEditInput] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const editRef = useRef<HTMLTextAreaElement>(null);
  // 用户是否贴近底部（<80px）：新增笔记时仅在此情况下自动跟滚，回看旧笔记不被打断
  const nearBottomRef = useRef(true);
  // 每个课堂只在首次加载完成后恢复一次记忆位置；之后的 load() 刷新由用户操作触发，不抢滚动
  const restoredRef = useRef(false);

  const activeTitle = documents.find((d) => d.id === documentId)?.title;

  // 关键字搜索：过滤内容 / 标注原文 / 文献标题 / 作者包含关键字的笔记
  const [keyword, setKeyword] = useState('');
  const kw = keyword.trim().toLowerCase();
  const filteredNotes = kw
    ? notes.filter(
        (n) =>
          (n.content ?? '').toLowerCase().includes(kw) ||
          (n.quote ?? '').toLowerCase().includes(kw) ||
          (n.documentTitle ?? '').toLowerCase().includes(kw) ||
          (n.studentName ?? '').toLowerCase().includes(kw),
      )
    : notes;

  const load = () => {
    setLoading(true);
    api
      .get(`/notes/${classroomId}/mine`)
      .then((res) => setNotes(res.data))
      .catch((err) => console.error('加载笔记失败', err))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [classroomId, refreshKey]);

  // 新增笔记自动滚底（仅当用户本就贴近底部；回看旧笔记时不打断）
  useEffect(() => {
    if (!nearBottomRef.current) return;
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [notes]);

  // 首次加载完成后恢复上次停留的滚动位置（切走面板再回来不刷新位置）
  useEffect(() => {
    if (loading || restoredRef.current) return;
    restoredRef.current = true;
    const saved = getScrollPos(`notes|${classroomId}`);
    if (saved != null && scrollRef.current) scrollRef.current.scrollTop = saved;
  }, [loading, classroomId]);

  // 切换课堂后允许重新恢复
  useEffect(() => {
    restoredRef.current = false;
  }, [classroomId]);

  // 新建输入框随内容自动增高：先重置再量 scrollHeight，超过 max-h 后内部滚动
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [input]);

  // 编辑输入框同款自动增高（editingId 变化时内容切换也要重算）
  useEffect(() => {
    const el = editRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [editInput, editingId]);

  const add = async () => {
    const content = input.trim();
    if (!content || busy) return;
    setBusy(true);
    try {
      await api.post(`/notes/${classroomId}`, { content, documentId: documentId ?? undefined });
      setInput('');
      load();
      onNotesChanged?.();
    } catch (err: any) {
      console.error('保存笔记失败', err);
      alert(err.response?.data?.error || '保存笔记失败');
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (n: NoteItem) => {
    setEditingId(n.id);
    setEditInput(n.content);
  };

  const saveEdit = async () => {
    if (!editingId || busy) return;
    const content = editInput.trim();
    // 普通笔记与备注内容不能为空；高亮/划线笔记的 content 是评论、允许清空
    const editing = notes.find((n) => n.id === editingId);
    if (editing && !isAnnotation(editing) && !content) return;
    if (editing && editing.kind === 'remark' && !content) return;
    setBusy(true);
    try {
      await api.put(`/notes/${classroomId}/${editingId}`, { content });
      setEditingId(null);
      load();
      onNotesChanged?.();
    } catch (err: any) {
      console.error('修改笔记失败', err);
      alert(err.response?.data?.error || '修改笔记失败');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (noteId: string) => {
    if (!confirm('删除这条笔记？')) return;
    try {
      await api.delete(`/notes/${classroomId}/${noteId}`);
      load();
      onNotesChanged?.();
    } catch (err: any) {
      console.error('删除笔记失败', err);
      alert(err.response?.data?.error || '删除笔记失败');
    }
  };

  // 下载本人的学习笔记 CSV（时间戳 + 内容，标注含原文/页码/颜色），按创建时间升序
  const downloadMyNotes = () => {
    const mine = notes.filter((n) => n.mine !== false);
    if (!mine.length) return;
    const header = ['创建时间', '更新时间', '文献', '类型', '标注原文', '页码', '颜色', '笔记内容'];
    const lines = [header.map(csvCell).join(',')];
    for (const n of [...mine].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      lines.push(
        [
          new Date(n.createdAt).toLocaleString('zh-CN', { hour12: false }),
          new Date(n.updatedAt).toLocaleString('zh-CN', { hour12: false }),
          n.documentTitle ?? '',
          n.kind === 'highlight'
            ? '文献高亮'
            : n.kind === 'underline'
              ? '文献划线'
              : n.kind === 'remark'
                ? '文献备注'
                : '普通笔记',
          n.quote ?? '',
          n.page != null ? String(n.page) : '',
          n.color ?? '',
          n.content ?? '',
        ].map(csvCell).join(','),
      );
    }
    saveCsv(`我的学习笔记_${localDateStr()}.csv`, lines);
  };

  const myNoteCount = notes.filter((n) => n.mine !== false).length;

  return (
    <div className="flex h-full flex-col bg-white">
      {/* 顶部工具条：关键字搜索 + 下载本人的笔记 */}
      <div className="flex shrink-0 items-center gap-2 px-3 py-1.5">
        <Search size={14} className="shrink-0 text-ink-400" />
        <input
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setKeyword('');
          }}
          placeholder="搜索笔记…"
          className="h-7 min-w-0 flex-1 rounded-lg border border-ink-900/10 bg-[#f7f8fa] px-2 text-sm text-ink-900 outline-none transition-colors placeholder:text-ink-500/50 focus:border-amber-500"
        />
        {kw ? (
          <>
            <span className="shrink-0 text-xs text-ink-400">{filteredNotes.length} 条</span>
            <button
              onClick={() => setKeyword('')}
              title="清空搜索"
              className="shrink-0 rounded p-0.5 text-ink-400 transition-colors hover:bg-ink-900/5 hover:text-ink-900"
            >
              <X size={13} />
            </button>
          </>
        ) : null}
        <button
          onClick={downloadMyNotes}
          disabled={!myNoteCount}
          title="导出我的全部笔记（含时间戳与内容）"
          className="flex shrink-0 items-center gap-1.5 rounded-lg border border-ink-900/10 px-2.5 py-1 text-xs text-ink-500 transition-colors hover:border-brand-500 hover:text-brand-600 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Download size={13} /> 下载我的笔记 CSV
        </button>
      </div>
      {/* 笔记时间线 */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          saveScrollPos(`notes|${classroomId}`, el.scrollTop);
        }}
        className="flex-1 space-y-3 overflow-auto p-4"
      >
        {loading ? (
          <div className="flex h-full items-center justify-center text-ink-500">
            <Loader2 className="animate-spin" />
          </div>
        ) : notes.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-sm text-ink-500">
            <NotebookPen size={32} className="mb-2 opacity-30" />
            阅读时随手记下你的想法…
          </div>
        ) : kw && filteredNotes.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-sm text-ink-500">
            <Search size={28} className="mb-2 opacity-30" />
            没有找到包含「{keyword.trim()}」的笔记
          </div>
        ) : (
          filteredNotes.map((n) => {
            const isMine = n.mine !== false;
            return (
            <div
              key={n.id}
              className={cn(
                'group rounded-xl border px-3.5 py-2.5',
                isMine ? 'border-ink-900/5 bg-[#f7f8fa]' : 'border-brand-100 bg-brand-50/40',
              )}
            >
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5 text-xs text-ink-500">
                  {!isMine && n.studentName && (
                    <span className="flex shrink-0 items-center gap-0.5 rounded-full bg-brand-100 px-1.5 py-0.5 font-medium text-brand-700">
                      <Users size={10} />
                      {n.studentName}
                    </span>
                  )}
                  <FileText size={12} className="shrink-0 text-brand-500" />
                  <span className="truncate">{n.documentTitle ?? '未关联文献'}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1 text-xs text-ink-400">
                  {n.updatedAt !== n.createdAt && <span className="italic">已编辑</span>}
                  {new Date(n.updatedAt).toLocaleString('zh-CN', {
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                  {isMine && editingId !== n.id && (
                    <span className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                      <button
                        onClick={() => startEdit(n)}
                        title="编辑"
                        className="rounded p-1 text-ink-400 hover:bg-ink-900/5 hover:text-ink-900"
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        onClick={() => remove(n.id)}
                        title="删除"
                        className="rounded p-1 text-ink-400 hover:bg-red-50 hover:text-red-500"
                      >
                        <Trash2 size={13} />
                      </button>
                    </span>
                  )}
                </span>
              </div>
              {editingId === n.id ? (
                <div className="space-y-2">
                  {isAnnotation(n) && <NoteQuote n={n} />}
                  <textarea
                    ref={editRef}
                    value={editInput}
                    onChange={(e) => setEditInput(e.target.value)}
                    rows={1}
                    autoFocus
                    placeholder={n.kind === 'remark' ? '修改备注内容…' : isAnnotation(n) ? '补充评论（可留空）…' : undefined}
                    className="max-h-72 min-h-[36px] w-full resize-none overflow-y-auto rounded-lg border border-ink-900/10 bg-white px-2.5 py-2 text-sm text-ink-900 outline-none transition-[height] duration-150 ease-out focus:border-brand-500"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      onClick={() => setEditingId(null)}
                      className="flex items items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-ink-500 hover:bg-ink-900/5"
                    >
                      <X size={13} /> 取消
                    </button>
                    <button
                      onClick={saveEdit}
                      disabled={
                        busy ||
                        (n.kind !== 'highlight' && n.kind !== 'underline' && !editInput.trim())
                      }
                      className="flex items-center gap-1 rounded-lg bg-brand-500 px-2.5 py-1 text-xs font-medium text-white hover:bg-brand-600 disabled:opacity-40"
                    >
                      <Check size={13} /> 保存
                    </button>
                  </div>
                </div>
              ) : isAnnotation(n) ? (
                <div className="space-y-1.5">
                  <NoteQuote n={n} />
                  {n.content ? (
                    <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-ink-900">
                      {n.content}
                    </p>
                  ) : isMine ? (
                    <button
                      onClick={() => startEdit(n)}
                      className="text-xs text-ink-400 italic hover:text-brand-600"
                    >
                      点击补充评论…
                    </button>
                  ) : null}
                </div>
              ) : (
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-ink-900">
                  {n.content}
                </p>
              )}
            </div>
            );
          })
        )}
      </div>

      {/* 输入区 */}
      <div className="border-t border-ink-900/5 p-3">
        <div className="flex items-end gap-2 rounded-xl border border-ink-900/10 bg-[#f7f8fa] p-2 focus-within:border-amber-500">
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            rows={1}
            placeholder={activeTitle ? `记录关于《${activeTitle}》的想法…` : '记录你的想法…'}
            className="max-h-40 min-h-[36px] flex-1 resize-none overflow-y-auto bg-transparent px-2 py-1.5 text-sm text-ink-900 outline-none transition-[height] duration-150 ease-out placeholder:text-ink-500/50"
          />
          <button
            onClick={add}
            disabled={!input.trim() || busy}
            className={cn(
              'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-white transition-all active:scale-90 disabled:opacity-40',
              'bg-amber-500 hover:bg-amber-600',
            )}
          >
            {busy ? <Loader2 size={16} className="animate-spin" /> : <NotebookPen size={16} />}
          </button>
        </div>
        {activeTitle && (
          <p className="mt-1.5 px-1 text-xs text-ink-400">
            将关联文献《{activeTitle}》
          </p>
        )}
      </div>
    </div>
  );
}
