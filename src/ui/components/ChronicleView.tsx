import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CornerDownRight,
  ExternalLink,
  FileText,
  Loader2,
  Play,
  RefreshCw,
  Scissors,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  ChapterSummaryNode,
  ExtractionJobInfo,
  FloorChronicleItem,
  FloorTimeMark,
  FloorZone,
  MemoGraphController,
  TimeSlot,
  TruncationPlan,
} from '../../types';
import { FocusDrawer } from './FocusDrawer';
import { DELTA_STATUS_LABELS, FLOOR_ZONE_LABELS, JOB_STAGE_LABELS } from './labels';

interface ChronicleViewProps {
  chatId: string | null;
  chronicle: FloorChronicleItem[];
  truncationPlan: TruncationPlan | null;
  activeJobs: ExtractionJobInfo[];
  chapters: ChapterSummaryNode[];
  compactingChapter: boolean;
  extractUserFloors: boolean;
  includeFloor0InGraph: boolean;
  controller: MemoGraphController;
}

const PAGE_SIZE = 50;
const TIME_SLOTS: readonly TimeSlot[] = ['晨', '午', '暮', '夜'];

type ChronicleDrawerMode = 'batch' | 'chapters' | 'floor' | null;

export function ChronicleView({
  chatId,
  chronicle,
  truncationPlan,
  activeJobs,
  chapters,
  compactingChapter,
  extractUserFloors,
  includeFloor0InGraph,
  controller,
}: ChronicleViewProps) {
  const [zoneFilter, setZoneFilter] = useState<FloorZone | 'all'>('all');
  const [onlyNeedsAction, setOnlyNeedsAction] = useState(false);
  const [syncingRegex, setSyncingRegex] = useState(false);
  const [activeDrawer, setActiveDrawer] = useState<ChronicleDrawerMode>(null);

  // Batch extraction state
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchFloorStart, setBatchFloorStart] = useState('');
  const [batchFloorEnd, setBatchFloorEnd] = useState('');
  const [batchFeedback, setBatchFeedback] = useState<{
    level: 'success' | 'info' | 'warning' | 'error';
    text: string;
  } | null>(null);

  // Pagination & floor jump
  const [page, setPage] = useState(1);
  const [jumpInput, setJumpInput] = useState('');
  const [jumpFeedback, setJumpFeedback] = useState<string | null>(null);
  const [highlightedFloorId, setHighlightedFloorId] = useState<number | null>(null);

  // Single-floor detail & time mark drawer state
  const [detailTarget, setDetailTarget] = useState<{
    key: string;
    floorId: number;
    swipeId: number;
    role: FloorChronicleItem['role'];
    speaker: string;
    rawText: string;
  } | null>(null);
  const [detailTextTab, setDetailTextTab] = useState<'cleaned' | 'raw'>('cleaned');
  const [timeDaysInput, setTimeDaysInput] = useState('');
  const [timeSlotInput, setTimeSlotInput] = useState<TimeSlot | ''>('');
  const [timeJumpInput, setTimeJumpInput] = useState('');
  const [timeAnchorInput, setTimeAnchorInput] = useState('');
  const [timeMarkSaving, setTimeMarkSaving] = useState(false);
  const [timeMarkError, setTimeMarkError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const chatIdRef = useRef(chatId);
  chatIdRef.current = chatId;
  const chatSeqRef = useRef(0);
  const drawerSessionRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const resetFloorDetailDrawer = () => {
    drawerSessionRef.current += 1;
    setDetailTarget(null);
    setTimeDaysInput('');
    setTimeSlotInput('');
    setTimeJumpInput('');
    setTimeAnchorInput('');
    setTimeMarkError(null);
    setTimeMarkSaving(false);
    setActiveDrawer((curr) => (curr === 'floor' ? null : curr));
  };

  const activeDetailItem = useMemo(() => {
    if (!detailTarget) return null;
    return (
      chronicle.find(
        (item) =>
          item.floorId === detailTarget.floorId && item.swipeId === detailTarget.swipeId,
      ) ?? null
    );
  }, [chronicle, detailTarget]);

  // Guard against stale floor identity while drawer is open
  useEffect(() => {
    if (!detailTarget) return;
    if (
      !activeDetailItem ||
      activeDetailItem.role !== detailTarget.role ||
      activeDetailItem.speaker !== detailTarget.speaker ||
      activeDetailItem.rawText !== detailTarget.rawText
    ) {
      resetFloorDetailDrawer();
    }
  }, [activeDetailItem, detailTarget]);

  const detailCleanPreview = useMemo(() => {
    if (!activeDetailItem) return null;
    return controller.previewTagCleaning(activeDetailItem.rawText);
  }, [controller, activeDetailItem]);

  // Chapter arc summary state
  const [rangeTouched, setRangeTouched] = useState(false);
  const [regeneratingChapterId, setRegeneratingChapterId] = useState<string | null>(null);
  const [deletingChapterId, setDeletingChapterId] = useState<string | null>(null);
  const [chapterFeedback, setChapterFeedback] = useState<{
    level: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);

  const sortedChapters = useMemo(
    () =>
      [...chapters].sort(
        (a, b) => a.floorStart - b.floorStart || a.floorEnd - b.floorEnd,
      ),
    [chapters],
  );
  const staleChapterCount = useMemo(
    () => sortedChapters.filter((ch) => ch.status === 'stale').length,
    [sortedChapters],
  );

  const suggestedChapterRange = useMemo(() => {
    if (chronicle.length === 0) return { start: 0, end: 0 };
    let minFloor = chronicle[0].floorId;
    let maxFloor = chronicle[0].floorId;
    for (const item of chronicle) {
      if (item.floorId < minFloor) minFloor = item.floorId;
      if (item.floorId > maxFloor) maxFloor = item.floorId;
    }
    const maxCoveredEnd = chapters.reduce(
      (acc, ch) => Math.max(acc, ch.floorEnd),
      minFloor - 1,
    );
    const start = Math.min(maxFloor, Math.max(minFloor, maxCoveredEnd + 1));
    const end = Math.min(maxFloor, start + 39);
    return { start, end };
  }, [chronicle, chapters]);

  const [chapterStartInput, setChapterStartInput] = useState(() =>
    String(suggestedChapterRange.start),
  );
  const [chapterEndInput, setChapterEndInput] = useState(() =>
    String(suggestedChapterRange.end),
  );
  const suggestedChapterRangeRef = useRef(suggestedChapterRange);
  suggestedChapterRangeRef.current = suggestedChapterRange;

  useEffect(() => {
    if (!rangeTouched) {
      setChapterStartInput(String(suggestedChapterRange.start));
      setChapterEndInput(String(suggestedChapterRange.end));
    }
  }, [suggestedChapterRange.start, suggestedChapterRange.end, rangeTouched]);

  const listTopRef = useRef<HTMLDivElement>(null);
  const floorCardRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const pendingScrollFloorRef = useRef<number | null>(null);
  const pendingJumpAfterResetRef = useRef<number | null>(null);

  // Full chat-scoped state reset & async sequence guard on chat switch
  useEffect(() => {
    chatSeqRef.current += 1;
    resetFloorDetailDrawer();
    setActiveDrawer(null);
    setBatchRunning(false);
    setBatchFloorStart('');
    setBatchFloorEnd('');
    setBatchFeedback(null);
    setRangeTouched(false);
    setChapterStartInput(String(suggestedChapterRangeRef.current.start));
    setChapterEndInput(String(suggestedChapterRangeRef.current.end));
    setChapterFeedback(null);
    setRegeneratingChapterId(null);
    setDeletingChapterId(null);
    setPage(1);
    setJumpInput('');
    setJumpFeedback(null);
    setHighlightedFloorId(null);
    pendingScrollFloorRef.current = null;
    pendingJumpAfterResetRef.current = null;
  }, [chatId]);

  const activeJobByFloor = useMemo(() => {
    const map = new Map<number, ExtractionJobInfo>();
    for (const j of activeJobs) {
      map.set(j.floorId, j);
    }
    return map;
  }, [activeJobs]);

  const isUserAutoMerged = (item: FloorChronicleItem) =>
    item.role === 'user' && !extractUserFloors && item.status === 'unextracted';

  const isFloor0Excluded = (item: FloorChronicleItem) =>
    item.floorId === 0 && !includeFloor0InGraph && item.status === 'unextracted';

  const isAutoSkipped = (item: FloorChronicleItem) =>
    isUserAutoMerged(item) || isFloor0Excluded(item);

  const metrics = useMemo(() => {
    let active = 0;
    let bridge = 0;
    let far = 0;
    let extracted = 0;
    let pendingNeedsWork = 0;

    for (const item of chronicle) {
      if (item.zone === 'active') active += 1;
      else if (item.zone === 'bridge') bridge += 1;
      else if (item.zone === 'far') far += 1;

      if (item.status === 'ok') extracted += 1;

      const eligibleForBatch =
        (item.floorId !== 0 || includeFloor0InGraph) &&
        (item.role !== 'user' || extractUserFloors);

      if (
        !isAutoSkipped(item) &&
        eligibleForBatch &&
        (item.status === 'unextracted' ||
          item.status === 'stale_edit' ||
          item.status === 'error')
      ) {
        pendingNeedsWork += 1;
      }
    }

    return {
      total: chronicle.length,
      active: truncationPlan ? truncationPlan.sentFloorIds.length : active,
      bridge: truncationPlan ? truncationPlan.bridgeFloorIds.length : bridge,
      far: truncationPlan ? truncationPlan.farTruncatedFloorIds.length : far,
      extracted,
      pendingNeedsWork,
    };
  }, [chronicle, truncationPlan, extractUserFloors, includeFloor0InGraph]);

  const filteredFloors = useMemo(() => {
    return chronicle
      .filter((item) => {
        if (zoneFilter !== 'all' && item.zone !== zoneFilter) return false;
        if (onlyNeedsAction) {
          if (isAutoSkipped(item)) return false;
          return item.status !== 'ok';
        }
        return true;
      })
      .slice()
      .reverse();
  }, [chronicle, zoneFilter, onlyNeedsAction, extractUserFloors, includeFloor0InGraph]);

  const totalPages = Math.max(1, Math.ceil(filteredFloors.length / PAGE_SIZE));
  const currentPage = Math.min(Math.max(1, page), totalPages);

  useEffect(() => {
    if (page > totalPages) {
      setPage(totalPages);
    } else if (page < 1) {
      setPage(1);
    }
  }, [page, totalPages]);

  const paginatedFloors = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredFloors.slice(start, start + PAGE_SIZE);
  }, [filteredFloors, currentPage]);

  useEffect(() => {
    const targetFloor = pendingJumpAfterResetRef.current;
    if (targetFloor === null) return;
    const idx = filteredFloors.findIndex((item) => item.floorId === targetFloor);
    if (idx === -1) return;
    pendingJumpAfterResetRef.current = null;
    const targetPage = Math.floor(idx / PAGE_SIZE) + 1;
    pendingScrollFloorRef.current = targetFloor;
    setPage(targetPage);
    setHighlightedFloorId(targetFloor);
  }, [filteredFloors]);

  useEffect(() => {
    if (highlightedFloorId === null) return;
    if (pendingScrollFloorRef.current === highlightedFloorId) {
      const el = floorCardRefs.current.get(highlightedFloorId);
      if (el) {
        pendingScrollFloorRef.current = null;
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
    const timer = window.setTimeout(() => {
      setHighlightedFloorId((curr) => (curr === highlightedFloorId ? null : curr));
    }, 2600);
    return () => window.clearTimeout(timer);
  }, [highlightedFloorId, currentPage, paginatedFloors]);

  const goToPage = (nextPage: number, scrollToTop = false) => {
    const clamped = Math.min(Math.max(1, nextPage), totalPages);
    setPage(clamped);
    setJumpFeedback(null);
    if (scrollToTop && listTopRef.current) {
      listTopRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleJumpToFloor = (e?: Event) => {
    e?.preventDefault();
    const raw = jumpInput.trim().replace(/^#/, '');
    if (!raw || !/^\d+$/.test(raw)) {
      setJumpFeedback('请输入有效楼层号');
      return;
    }
    const targetFloor = Number.parseInt(raw, 10);
    const idx = filteredFloors.findIndex((item) => item.floorId === targetFloor);
    if (idx !== -1) {
      const targetPage = Math.floor(idx / PAGE_SIZE) + 1;
      setJumpFeedback(null);
      pendingScrollFloorRef.current = targetFloor;
      setPage(targetPage);
      setHighlightedFloorId(targetFloor);
      if (targetPage === currentPage) {
        const el = floorCardRefs.current.get(targetFloor);
        if (el) {
          pendingScrollFloorRef.current = null;
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
      return;
    }

    const existsInChronicle = chronicle.some((item) => item.floorId === targetFloor);
    if (existsInChronicle) {
      setJumpFeedback(null);
      pendingJumpAfterResetRef.current = targetFloor;
      setZoneFilter('all');
      setOnlyNeedsAction(false);
      return;
    }

    setJumpFeedback(`未找到 #${targetFloor} 楼`);
  };

  const hasBatchRangeInput = batchFloorStart.trim() !== '' || batchFloorEnd.trim() !== '';

  const parseBatchRange = ():
    | { ok: true; range?: { floorStart?: number; floorEnd?: number } }
    | { ok: false } => {
    const startRaw = batchFloorStart.trim();
    const endRaw = batchFloorEnd.trim();

    if (startRaw === '' && endRaw === '') {
      return { ok: true, range: undefined };
    }

    const parsedStart = startRaw === '' ? undefined : Number(startRaw);
    const parsedEnd = endRaw === '' ? undefined : Number(endRaw);
    if (
      (parsedStart !== undefined && (!Number.isInteger(parsedStart) || parsedStart < 0)) ||
      (parsedEnd !== undefined && (!Number.isInteger(parsedEnd) || parsedEnd < 0))
    ) {
      setBatchFeedback({
        level: 'error',
        text: '起止楼层须为非负整数（留空表示不限制）',
      });
      return { ok: false };
    }
    if (parsedStart !== undefined && parsedEnd !== undefined && parsedStart > parsedEnd) {
      setBatchFeedback({
        level: 'error',
        text: '起始楼层不能大于结束楼层',
      });
      return { ok: false };
    }
    return { ok: true, range: { floorStart: parsedStart, floorEnd: parsedEnd } };
  };

  const handleBatchExtract = async () => {
    const parsed = parseBatchRange();
    if (!parsed.ok) return;
    const { range } = parsed;
    const opChatSeq = chatSeqRef.current;

    setBatchRunning(true);
    setBatchFeedback(null);
    try {
      const res = await controller.extractPendingFloors(range);
      if (!mountedRef.current || chatSeqRef.current !== opChatSeq) return;
      const skipped = res.skipped ?? 0;
      const cancelled = Boolean(res.cancelled);
      const rangeTag = range
        ? `（f${range.floorStart ?? 0} ~ ${range.floorEnd !== undefined ? `f${range.floorEnd}` : '末楼'}）`
        : '';

      if (cancelled) {
        setBatchFeedback({
          level: 'warning',
          text: `区间补抽已中止${rangeTag}：成功 ${res.processed} · 跳过 ${skipped} · 失败 ${res.failed}（可保持同区间再次点击继续断点续抽）`,
        });
      } else if (res.failed > 0) {
        setBatchFeedback({
          level: res.processed > 0 ? 'warning' : 'error',
          text: `批量补抽结束${rangeTag}：成功 ${res.processed} · 跳过 ${skipped} · 失败 ${res.failed}`,
        });
      } else if (res.processed > 0) {
        setBatchFeedback({
          level: 'success',
          text: `批量补抽完成${rangeTag}：成功 ${res.processed} · 跳过 ${skipped} · 失败 0`,
        });
      } else {
        setBatchFeedback({
          level: 'info',
          text: `本次无可补抽楼层${rangeTag}：成功 0 · 跳过 ${skipped} · 失败 0`,
        });
      }
    } catch (err) {
      if (!mountedRef.current || chatSeqRef.current !== opChatSeq) return;
      setBatchFeedback({
        level: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current && chatSeqRef.current === opChatSeq) {
        setBatchRunning(false);
      }
    }
  };

  const handleSyncRegex = async () => {
    setSyncingRegex(true);
    try {
      await controller.syncTruncationRegexNow();
    } finally {
      if (mountedRef.current) {
        setSyncingRegex(false);
      }
    }
  };

  const handleGenerateChapter = async (e?: Event) => {
    e?.preventDefault();
    const startRaw = chapterStartInput.trim();
    const endRaw = chapterEndInput.trim();
    const start = Number(startRaw);
    const end = Number(endRaw);
    if (
      startRaw === '' ||
      endRaw === '' ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      start > end
    ) {
      setChapterFeedback({
        level: 'error',
        text: '请输入有效的起止楼层（起始楼层须为非负整数且不大于结束楼层）',
      });
      return;
    }
    const opChatSeq = chatSeqRef.current;
    setChapterFeedback(null);
    try {
      const chapter = await controller.generateChapterSummary(start, end);
      if (!mountedRef.current || chatSeqRef.current !== opChatSeq) return;
      if (chapter) {
        setRangeTouched(false);
        setChapterFeedback({
          level: 'success',
          text: `已生成章节弧「${chapter.title}」（f${chapter.floorStart} ~ f${chapter.floorEnd}）`,
        });
      } else {
        setChapterFeedback({
          level: 'info',
          text: '章节弧生成已取消或期间楼层状态发生变化',
        });
      }
    } catch (err) {
      if (!mountedRef.current || chatSeqRef.current !== opChatSeq) return;
      setChapterFeedback({
        level: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleRegenerateChapter = async (ch: ChapterSummaryNode) => {
    const opChatSeq = chatSeqRef.current;
    setRegeneratingChapterId(ch.id);
    setChapterFeedback(null);
    try {
      const updated = await controller.generateChapterSummary(ch.floorStart, ch.floorEnd, {
        force: true,
      });
      if (!mountedRef.current || chatSeqRef.current !== opChatSeq) return;
      if (updated) {
        setChapterFeedback({
          level: 'success',
          text: `已重生成章节弧「${updated.title}」（f${updated.floorStart} ~ f${updated.floorEnd}）`,
        });
      } else {
        setChapterFeedback({
          level: 'info',
          text: '章节弧重生成已取消或期间楼层状态发生变化',
        });
      }
    } catch (err) {
      if (!mountedRef.current || chatSeqRef.current !== opChatSeq) return;
      setChapterFeedback({
        level: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current && chatSeqRef.current === opChatSeq) {
        setRegeneratingChapterId(null);
      }
    }
  };

  const handleDeleteChapter = async (ch: ChapterSummaryNode) => {
    const opChatSeq = chatSeqRef.current;
    setDeletingChapterId(ch.id);
    setChapterFeedback(null);
    try {
      await controller.deleteChapterSummary(ch.id);
      if (!mountedRef.current || chatSeqRef.current !== opChatSeq) return;
      setRangeTouched(false);
      setChapterFeedback({
        level: 'info',
        text: `已删除章节弧「${ch.title}」（f${ch.floorStart} ~ f${ch.floorEnd}）`,
      });
    } catch (err) {
      if (!mountedRef.current || chatSeqRef.current !== opChatSeq) return;
      setChapterFeedback({
        level: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (mountedRef.current && chatSeqRef.current === opChatSeq) {
        setDeletingChapterId(null);
      }
    }
  };

  const matchesDetailTarget = (item: FloorChronicleItem) =>
    detailTarget !== null &&
    detailTarget.key === `${chatId ?? ''}:${item.floorId}:${item.swipeId}` &&
    detailTarget.role === item.role &&
    detailTarget.speaker === item.speaker &&
    detailTarget.rawText === item.rawText;

  const openFloorDetailDrawer = (item: FloorChronicleItem) => {
    drawerSessionRef.current += 1;
    const key = `${chatId ?? ''}:${item.floorId}:${item.swipeId}`;
    setDetailTarget({
      key,
      floorId: item.floorId,
      swipeId: item.swipeId,
      role: item.role,
      speaker: item.speaker,
      rawText: item.rawText,
    });
    setDetailTextTab('cleaned');
    setTimeDaysInput(item.timeMark?.days !== undefined ? String(item.timeMark.days) : '');
    setTimeSlotInput(item.timeMark?.slot ?? '');
    setTimeJumpInput(item.timeMark?.jump ?? '');
    setTimeAnchorInput(item.timeMark?.anchor ?? '');
    setTimeMarkError(null);
    setTimeMarkSaving(false);
    setActiveDrawer('floor');
  };

  const handleSaveTimeMark = async (item: FloorChronicleItem, e?: Event) => {
    e?.preventDefault();
    if (!matchesDetailTarget(item)) {
      resetFloorDetailDrawer();
      return;
    }
    const jump = timeJumpInput.trim();
    const anchor = timeAnchorInput.trim();
    const daysRaw = timeDaysInput.trim();
    const mark: FloorTimeMark = {};

    if (!jump && daysRaw !== '') {
      if (!/^[1-9]\d*$/.test(daysRaw)) {
        setTimeMarkError('推进天数须为正整数（留空表示同日）');
        return;
      }
      mark.days = Number.parseInt(daysRaw, 10);
    }
    if (timeSlotInput) {
      mark.slot = timeSlotInput;
    }
    if (jump) {
      mark.jump = jump;
    }
    if (anchor) {
      mark.anchor = anchor;
    }

    const opSession = drawerSessionRef.current;
    const opChatId = chatId;
    setTimeMarkSaving(true);
    setTimeMarkError(null);
    try {
      await controller.applyManualOverride({
        type: 'set_floor_time_mark',
        floorId: item.floorId,
        swipeId: item.swipeId,
        mark: Object.keys(mark).length > 0 ? mark : null,
      });
    } catch (err) {
      if (
        mountedRef.current &&
        chatIdRef.current === opChatId &&
        drawerSessionRef.current === opSession
      ) {
        setTimeMarkError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (
        mountedRef.current &&
        chatIdRef.current === opChatId &&
        drawerSessionRef.current === opSession
      ) {
        setTimeMarkSaving(false);
      }
    }
  };

  const handleClearTimeMark = async (item: FloorChronicleItem) => {
    if (!matchesDetailTarget(item)) {
      resetFloorDetailDrawer();
      return;
    }
    const opSession = drawerSessionRef.current;
    const opChatId = chatId;
    setTimeMarkSaving(true);
    setTimeMarkError(null);
    try {
      await controller.applyManualOverride({
        type: 'set_floor_time_mark',
        floorId: item.floorId,
        swipeId: item.swipeId,
        mark: null,
      });
      if (
        mountedRef.current &&
        chatIdRef.current === opChatId &&
        drawerSessionRef.current === opSession
      ) {
        setTimeDaysInput('');
        setTimeSlotInput('');
        setTimeJumpInput('');
        setTimeAnchorInput('');
      }
    } catch (err) {
      if (
        mountedRef.current &&
        chatIdRef.current === opChatId &&
        drawerSessionRef.current === opSession
      ) {
        setTimeMarkError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (
        mountedRef.current &&
        chatIdRef.current === opChatId &&
        drawerSessionRef.current === opSession
      ) {
        setTimeMarkSaving(false);
      }
    }
  };

  const handleResetTimeMark = async (item: FloorChronicleItem) => {
    if (!matchesDetailTarget(item)) {
      resetFloorDetailDrawer();
      return;
    }
    const opSession = drawerSessionRef.current;
    const opChatId = chatId;
    setTimeMarkSaving(true);
    setTimeMarkError(null);
    try {
      await controller.applyManualOverride({
        type: 'clear_floor_time_override',
        floorId: item.floorId,
        swipeId: item.swipeId,
      });
      if (
        mountedRef.current &&
        chatIdRef.current === opChatId &&
        drawerSessionRef.current === opSession
      ) {
        const fallback = item.extractedTimeMark;
        setTimeDaysInput(fallback?.days !== undefined ? String(fallback.days) : '');
        setTimeSlotInput(fallback?.slot ?? '');
        setTimeJumpInput(fallback?.jump ?? '');
        setTimeAnchorInput(fallback?.anchor ?? '');
      }
    } catch (err) {
      if (
        mountedRef.current &&
        chatIdRef.current === opChatId &&
        drawerSessionRef.current === opSession
      ) {
        setTimeMarkError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (
        mountedRef.current &&
        chatIdRef.current === opChatId &&
        drawerSessionRef.current === opSession
      ) {
        setTimeMarkSaving(false);
      }
    }
  };

  const renderClockBadge = (item: FloorChronicleItem) => {
    if (item.storyClock) {
      const hasMark = Boolean(item.timeMark);
      const titleParts = [
        hasMark ? `时间标桩：${item.storyClock}` : `楼层时钟：${item.storyClock}`,
        item.timeMark?.anchor ? `历法注脚：${item.timeMark.anchor}` : null,
        item.timeMarkOverridden ? (hasMark ? '已人工修正' : '已人工清空标桩') : null,
      ].filter(Boolean);
      return (
        <span
          class={`mg-badge mg-mono mg-floor-clock${hasMark ? ' mg-floor-clock--mark' : ''}${item.timeMarkOverridden ? ' mg-floor-clock--overridden' : ''}`}
          title={titleParts.join(' · ')}
        >
          <Clock size={11} />
          <span>{item.storyClock}</span>
          {item.timeMarkOverridden && <span class="mg-floor-clock-tag">已修正</span>}
        </span>
      );
    }
    if (item.timeMarkOverridden) {
      return (
        <span
          class="mg-badge mg-badge--muted mg-floor-clock mg-floor-clock--overridden"
          title="已人工清空本楼时间标桩，可在详情抽屉重新设置或恢复默认"
        >
          <Clock size={11} />
          <span>标桩已清 · 已修正</span>
        </span>
      );
    }
    return null;
  };

  const renderStatusBadge = (item: FloorChronicleItem) => {
    const liveJob = activeJobByFloor.get(item.floorId);
    if (liveJob || item.status === 'pending') {
      return (
        <span class="mg-badge mg-badge--loop">
          <Loader2 size={11} class="mg-spin" />
          {liveJob ? JOB_STAGE_LABELS[liveJob.stage] ?? '处理中' : '抽取中'}
        </span>
      );
    }
    if (item.status === 'stale_edit') {
      return (
        <span class="mg-badge mg-badge--warning">
          <AlertTriangle size={11} />
          {DELTA_STATUS_LABELS.stale_edit}
        </span>
      );
    }
    if (item.status === 'error') {
      return (
        <span class="mg-badge mg-badge--danger" title={item.errorMessage}>
          <AlertCircle size={11} />
          抽取失败
        </span>
      );
    }
    if (item.status === 'ok') {
      return (
        <span class="mg-badge mg-badge--success">
          <CheckCircle2 size={11} />
          已入图
        </span>
      );
    }
    if (isUserAutoMerged(item)) {
      return (
        <span
          class="mg-badge mg-badge--muted"
          title="默认不单抽用户楼层，随下一楼 AI 回复合抽；也可点击右侧手动单抽"
        >
          随下轮合抽
        </span>
      );
    }
    if (isFloor0Excluded(item)) {
      return (
        <span class="mg-badge mg-badge--muted" title="已在设置中关闭第 0 楼入图">
          未纳入图谱
        </span>
      );
    }
    return <span class="mg-badge">{DELTA_STATUS_LABELS[item.status]}</span>;
  };

  const renderZoneBadge = (zone: FloorZone) => {
    if (zone === 'active') {
      return <span class="mg-badge mg-badge--entity">{FLOOR_ZONE_LABELS[zone]}</span>;
    }
    if (zone === 'bridge') {
      return <span class="mg-badge mg-badge--loop">{FLOOR_ZONE_LABELS[zone]}</span>;
    }
    if (zone === 'far') {
      return <span class="mg-badge mg-badge--event">{FLOOR_ZONE_LABELS[zone]}</span>;
    }
    return <span class="mg-badge">{FLOOR_ZONE_LABELS[zone]}</span>;
  };

  const hasJumpInput = timeJumpInput.trim() !== '';

  return (
    <div class="mg-page">
      {/* Compact Stats Strip + Filters + Drawer Action Triggers */}
      <div class="mg-compact-header-card">
        <div class="mg-stat-strip" aria-label="楼层分区统计">
          <div class="mg-stat-item">
            <span class="mg-stat-label">总楼层</span>
            <strong class="mg-stat-val mg-mono">{metrics.total}</strong>
          </div>
          <div class="mg-stat-item">
            <span class="mg-stat-label" style={{ color: 'var(--mg-entity)' }}>
              活跃窗
            </span>
            <strong class="mg-stat-val mg-mono" style={{ color: 'var(--mg-entity)' }}>
              {metrics.active}
            </strong>
          </div>
          <div class="mg-stat-item">
            <span class="mg-stat-label" style={{ color: 'var(--mg-loop)' }}>
              连续桥
            </span>
            <strong class="mg-stat-val mg-mono" style={{ color: 'var(--mg-loop)' }}>
              {metrics.bridge}
            </strong>
          </div>
          <div class="mg-stat-item">
            <span class="mg-stat-label" style={{ color: 'var(--mg-event)' }}>
              远期图谱
            </span>
            <strong class="mg-stat-val mg-mono" style={{ color: 'var(--mg-event)' }}>
              {metrics.far}
            </strong>
          </div>
          <div class="mg-stat-item">
            <span class="mg-stat-label" style={{ color: 'var(--mg-success)' }}>
              已入图
            </span>
            <strong class="mg-stat-val mg-mono" style={{ color: 'var(--mg-success)' }}>
              {metrics.extracted}
            </strong>
          </div>
        </div>

        <div class="mg-compact-toolbar-row">
          <div class="mg-toolbar-group">
            {(['all', 'active', 'bridge', 'far', 'hidden'] as const).map((z) => (
              <button
                key={z}
                type="button"
                class={`mg-chip ${zoneFilter === z ? 'mg-chip--active' : ''}`}
                onClick={() => {
                  setZoneFilter(z);
                  setPage(1);
                  setJumpFeedback(null);
                }}
              >
                {z === 'all' ? '全部分区' : FLOOR_ZONE_LABELS[z]}
              </button>
            ))}
            <button
              type="button"
              class={`mg-chip ${onlyNeedsAction ? 'mg-chip--event-active' : ''}`}
              onClick={() => {
                setOnlyNeedsAction((v) => !v);
                setPage(1);
                setJumpFeedback(null);
              }}
            >
              仅看待处理
            </button>
          </div>

          <div class="mg-toolbar-group">
            <button
              type="button"
              class="mg-btn mg-btn--sm mg-btn--accent"
              onClick={() => setActiveDrawer('batch')}
            >
              {batchRunning ? <Loader2 size={13} class="mg-spin" /> : <Play size={13} />}
              区间补抽
              {metrics.pendingNeedsWork > 0 && (
                <span class="mg-mono" style={{ opacity: 0.9 }}>
                  ({metrics.pendingNeedsWork})
                </span>
              )}
            </button>

            {(batchRunning || activeJobs.length > 0) && (
              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--danger"
                onClick={() => controller.cancelActiveJobs()}
              >
                <Square size={12} />
                取消{activeJobs.length > 0 ? ` (${activeJobs.length})` : ''}
              </button>
            )}

            <button
              type="button"
              class="mg-btn mg-btn--sm"
              onClick={() => setActiveDrawer('chapters')}
            >
              {compactingChapter ? <Loader2 size={13} class="mg-spin" /> : <BookOpen size={13} />}
              章节弧汇总
              <span class="mg-badge mg-mono" style={{ padding: '0 6px', fontSize: '10.5px' }}>
                {sortedChapters.length}
              </span>
              {staleChapterCount > 0 && <span class="mg-subtab-dot mg-subtab-dot--warn" />}
            </button>

            <button
              type="button"
              class="mg-btn mg-btn--sm"
              disabled={syncingRegex}
              onClick={handleSyncRegex}
            >
              <Scissors size={13} />
              {syncingRegex ? '同步中…' : '同步正则'}
            </button>
          </div>
        </div>
      </div>

      {/* Chronicle List */}
      {filteredFloors.length === 0 ? (
        <div class="mg-card" style={{ padding: '40px 24px', textAlign: 'center' }}>
          <div class="mg-serif" style={{ fontSize: '16px', fontWeight: 700, marginBottom: '6px' }}>
            {chronicle.length === 0 ? '当前对话暂无楼层记录' : '当前筛选条件下无匹配楼层'}
          </div>
          <div class="mg-hint">
            {chronicle.length === 0
              ? '在 SillyTavern 打开对话后，楼层列表与截断分区会显示在这里。'
              : '可切换上方分区筛选或取消「仅看待处理」。'}
          </div>
        </div>
      ) : (
        <>
          {/* Top Pagination & Floor Jump Bar */}
          <div class="mg-pagination-bar" ref={listTopRef}>
            <div class="mg-pagination-nav">
              <button
                type="button"
                class="mg-btn mg-btn--sm"
                disabled={currentPage <= 1}
                onClick={() => goToPage(currentPage - 1)}
              >
                <ChevronLeft size={14} />
                上一页
              </button>
              <span class="mg-pagination-info mg-mono">
                第 {currentPage} / {totalPages} 页（共 {filteredFloors.length} 楼）
              </span>
              <button
                type="button"
                class="mg-btn mg-btn--sm"
                disabled={currentPage >= totalPages}
                onClick={() => goToPage(currentPage + 1)}
              >
                下一页
                <ChevronRight size={14} />
              </button>
            </div>

            <form class="mg-pagination-jump" onSubmit={handleJumpToFloor}>
              <label class="mg-hint" for="mg-floor-jump-input">
                直达楼层 #
              </label>
              <input
                id="mg-floor-jump-input"
                type="number"
                min={0}
                step={1}
                inputMode="numeric"
                class="mg-input mg-mono mg-pagination-jump-input"
                placeholder="楼层号"
                value={jumpInput}
                onInput={(e) => {
                  setJumpInput((e.target as HTMLInputElement).value);
                  if (jumpFeedback) setJumpFeedback(null);
                }}
              />
              <button type="submit" class="mg-btn mg-btn--sm">
                <CornerDownRight size={13} />
                跳转
              </button>
              {jumpFeedback && (
                <span class="mg-hint" style={{ color: 'var(--mg-warning)' }}>
                  {jumpFeedback}
                </span>
              )}
            </form>
          </div>

          <div class="mg-chronicle-list">
            {paginatedFloors.map((item) => {
              const isBusy = activeJobByFloor.has(item.floorId) || item.status === 'pending';
              const userAutoMerged = isUserAutoMerged(item);
              const floor0Excluded = isFloor0Excluded(item);
              const isHighlighted = highlightedFloorId === item.floorId;
              return (
                <div
                  key={`${item.floorId}-${item.swipeId}`}
                  ref={(el) => {
                    if (el) {
                      floorCardRefs.current.set(item.floorId, el);
                    } else {
                      floorCardRefs.current.delete(item.floorId);
                    }
                  }}
                  class={`mg-floor-card mg-floor-card--${item.zone} ${isHighlighted ? 'mg-floor-card--highlight' : ''}`}
                >
                  <div class="mg-floor-main">
                    <div class="mg-floor-top">
                      <span class="mg-mono" style={{ fontWeight: 700, fontSize: '13px' }}>
                        #{item.floorId}
                      </span>
                      <span class="mg-hint mg-mono">Swipe #{item.swipeId}</span>
                      <strong style={{ fontSize: '13px' }}>{item.speaker}</strong>
                      <span class="mg-badge">
                        {item.role === 'user' ? '用户' : '角色/AI'}
                      </span>
                      {renderZoneBadge(item.zone)}
                      {renderStatusBadge(item)}
                      {renderClockBadge(item)}
                      {item.hasMvuData && (
                        <span class="mg-badge mg-mono" title="该楼层检测到 MVU 变量快照">
                          MVU
                        </span>
                      )}
                      {(item.entityCount > 0 || item.eventCount > 0 || item.edgeCount > 0) && (
                        <span class="mg-hint mg-mono mg-floor-counts">
                          实体 {item.entityCount} · 事件 {item.eventCount} · 边 {item.edgeCount}
                        </span>
                      )}
                    </div>

                    <div class="mg-floor-preview">
                      {item.previewText || '（空白正文或已被完全隐藏）'}
                    </div>

                    {item.errorMessage && (
                      <div class="mg-hint" style={{ color: 'var(--mg-danger)' }}>
                        错误详情：{item.errorMessage}
                      </div>
                    )}
                  </div>

                  <div class="mg-floor-actions">
                    <button
                      type="button"
                      class="mg-btn mg-btn--sm"
                      title="查看完整正文、清洗预览与时间标桩"
                      onClick={() => openFloorDetailDrawer(item)}
                    >
                      <FileText size={13} />
                      详情 / 标桩
                    </button>
                    <button
                      type="button"
                      class={userAutoMerged ? 'mg-btn mg-btn--sm mg-btn--ghost' : 'mg-btn mg-btn--sm'}
                      disabled={isBusy || floor0Excluded}
                      title={
                        floor0Excluded
                          ? '已在设置中关闭第 0 楼入图'
                          : userAutoMerged
                            ? '默认不单抽用户楼层，随下一楼 AI 回复合抽；点击可手动单抽'
                            : item.status === 'ok'
                              ? '重新抽取此楼层'
                              : '抽取此楼层进入记忆图谱'
                      }
                      onClick={() =>
                        item.status === 'ok'
                          ? controller.reextractFloor(item.floorId)
                          : controller.extractFloor(item.floorId)
                      }
                    >
                      <RefreshCw size={13} class={isBusy ? 'mg-spin' : ''} />
                      {item.status === 'ok' ? '重抽' : userAutoMerged ? '手动单抽' : '抽取'}
                    </button>
                    <button
                      type="button"
                      class="mg-icon-btn"
                      title="跳转到 SillyTavern 对应楼层"
                      onClick={() => controller.jumpToFloor(item.floorId)}
                    >
                      <ExternalLink size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {totalPages > 1 && (
            <div class="mg-pagination-bar">
              <div class="mg-pagination-nav">
                <button
                  type="button"
                  class="mg-btn mg-btn--sm"
                  disabled={currentPage <= 1}
                  onClick={() => goToPage(currentPage - 1, true)}
                >
                  <ChevronLeft size={14} />
                  上一页
                </button>
                <span class="mg-pagination-info mg-mono">
                  第 {currentPage} / {totalPages} 页（共 {filteredFloors.length} 楼）
                </span>
                <button
                  type="button"
                  class="mg-btn mg-btn--sm"
                  disabled={currentPage >= totalPages}
                  onClick={() => goToPage(currentPage + 1, true)}
                >
                  下一页
                  <ChevronRight size={14} />
                </button>
              </div>
              <span class="mg-hint mg-mono">每页 {PAGE_SIZE} 楼 · 最新楼层在前</span>
            </div>
          )}
        </>
      )}

      {/* Drawer 1: Batch Range Extraction */}
      <FocusDrawer
        open={activeDrawer === 'batch'}
        title="区间批量补抽"
        subtitle="留空补抽全部未同步楼层；填起止楼层可分批处理并支持断点续抽。"
        headerBadge={
          <span class="mg-badge mg-mono">待补抽 {metrics.pendingNeedsWork} 楼</span>
        }
        width="sm"
        onClose={() => setActiveDrawer(null)}
        footer={
          <div class="mg-row-between" style={{ width: '100%', gap: '8px' }}>
            {batchRunning || activeJobs.length > 0 ? (
              <button
                type="button"
                class="mg-btn mg-btn--danger"
                onClick={() => controller.cancelActiveJobs()}
              >
                <Square size={13} />
                暂停 / 取消{activeJobs.length > 0 ? ` (${activeJobs.length})` : ''}
              </button>
            ) : (
              <button
                type="button"
                class="mg-btn mg-btn--ghost"
                onClick={() => {
                  setBatchFloorStart('');
                  setBatchFloorEnd('');
                  setBatchFeedback(null);
                }}
              >
                清空区间
              </button>
            )}
            <button
              type="button"
              class="mg-btn mg-btn--accent"
              disabled={
                batchRunning ||
                chronicle.length === 0 ||
                (metrics.pendingNeedsWork === 0 && !hasBatchRangeInput)
              }
              onClick={handleBatchExtract}
            >
              {batchRunning ? <Loader2 size={14} class="mg-spin" /> : <Play size={14} />}
              {batchRunning
                ? '补抽运行中…'
                : hasBatchRangeInput
                  ? '按区间补抽'
                  : `批量补抽 (${metrics.pendingNeedsWork})`}
            </button>
          </div>
        }
      >
        <div class="mg-col" style={{ gap: '14px' }}>
          <div class="mg-form-grid">
            <div class="mg-field">
              <label class="mg-label">起始楼层（f）</label>
              <input
                type="number"
                min={0}
                step={1}
                inputMode="numeric"
                placeholder="留空不限"
                aria-label="补抽起始楼层"
                class="mg-input mg-mono"
                value={batchFloorStart}
                disabled={batchRunning}
                onInput={(e) => setBatchFloorStart((e.target as HTMLInputElement).value)}
              />
            </div>

            <div class="mg-field">
              <label class="mg-label">结束楼层（f）</label>
              <input
                type="number"
                min={0}
                step={1}
                inputMode="numeric"
                placeholder="留空到末楼"
                aria-label="补抽结束楼层"
                class="mg-input mg-mono"
                value={batchFloorEnd}
                disabled={batchRunning}
                onInput={(e) => setBatchFloorEnd((e.target as HTMLInputElement).value)}
              />
            </div>
          </div>

          <p class="mg-hint" style={{ margin: 0 }}>
            中止后保持同一区间再次点击，会自动跳过已完成入图的楼层继续断点续抽。
          </p>

          {batchFeedback && (
            <div
              class={`mg-alert ${
                batchFeedback.level === 'error'
                  ? 'mg-alert--danger'
                  : batchFeedback.level === 'warning'
                    ? 'mg-alert--warning'
                    : batchFeedback.level === 'success'
                      ? 'mg-alert--success'
                      : 'mg-alert--info'
              }`}
            >
              <span>{batchFeedback.text}</span>
            </div>
          )}
        </div>
      </FocusDrawer>

      {/* Drawer 2: Chapter Arc Summary Archive */}
      <FocusDrawer
        open={activeDrawer === 'chapters'}
        title="章节弧汇总"
        subtitle="生成远期宏观章节索引参与召回，绝不删除原始楼层或事件。"
        headerBadge={
          <span class="mg-badge mg-mono">{sortedChapters.length} 章</span>
        }
        width="lg"
        onClose={() => setActiveDrawer(null)}
      >
        <div class="mg-col" style={{ gap: '14px' }}>
          <form class="mg-chapter-generator" onSubmit={handleGenerateChapter}>
            <div class="mg-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
              <span class="mg-hint">楼层区间</span>
              <label class="mg-row" style={{ gap: '4px' }}>
                <span class="mg-mono mg-hint">f</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  inputMode="numeric"
                  aria-label="起始楼层"
                  class="mg-input mg-mono mg-chapter-range-input"
                  value={chapterStartInput}
                  disabled={compactingChapter || chronicle.length === 0}
                  onInput={(e) => {
                    setChapterStartInput((e.target as HTMLInputElement).value);
                    setRangeTouched(true);
                  }}
                />
              </label>
              <span class="mg-mono mg-hint">~</span>
              <label class="mg-row" style={{ gap: '4px' }}>
                <span class="mg-mono mg-hint">f</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  inputMode="numeric"
                  aria-label="结束楼层"
                  class="mg-input mg-mono mg-chapter-range-input"
                  value={chapterEndInput}
                  disabled={compactingChapter || chronicle.length === 0}
                  onInput={(e) => {
                    setChapterEndInput((e.target as HTMLInputElement).value);
                    setRangeTouched(true);
                  }}
                />
              </label>
              {chronicle.length > 0 && (
                <span class="mg-hint mg-mono">
                  建议：f{suggestedChapterRange.start} ~ f{suggestedChapterRange.end}
                </span>
              )}
            </div>

            <button
              type="submit"
              class="mg-btn mg-btn--sm mg-btn--accent"
              disabled={compactingChapter || chronicle.length === 0}
            >
              {compactingChapter ? (
                <Loader2 size={13} class="mg-spin" />
              ) : (
                <Sparkles size={13} />
              )}
              {compactingChapter ? '生成中…' : '生成章节弧'}
            </button>
          </form>

          {chapterFeedback && (
            <div
              class={`mg-alert ${
                chapterFeedback.level === 'error'
                  ? 'mg-alert--danger'
                  : chapterFeedback.level === 'success'
                    ? 'mg-alert--success'
                    : 'mg-alert--info'
              }`}
              style={{ padding: '8px 11px', fontSize: '12px' }}
            >
              <span>{chapterFeedback.text}</span>
            </div>
          )}

          {sortedChapters.length === 0 ? (
            <div class="mg-card" style={{ padding: '24px 18px', textAlign: 'center' }}>
              <div class="mg-hint">
                暂未生成章节弧；可在上方指定楼层区间生成，或在「记忆规则 → 压缩与治理」开启自动生成。
              </div>
            </div>
          ) : (
            <div class="mg-chapter-list">
              {sortedChapters.map((ch) => {
                const isDeleting = deletingChapterId === ch.id;
                const isRegenerating = regeneratingChapterId === ch.id;
                return (
                  <div
                    key={ch.id}
                    class={`mg-chapter-card ${
                      ch.status === 'stale' ? 'mg-chapter-card--stale' : ''
                    }`}
                  >
                    <div class="mg-row-between" style={{ flexWrap: 'wrap', gap: '8px' }}>
                      <div class="mg-row" style={{ gap: '8px', flexWrap: 'wrap' }}>
                        <strong class="mg-serif" style={{ fontSize: '14px' }}>
                          {ch.title}
                        </strong>
                        <span class="mg-badge mg-badge--loop mg-mono">
                          f{ch.floorStart} ~ f{ch.floorEnd}
                        </span>
                        {ch.storyTimeSpan && (
                          <span class="mg-badge">
                            <Clock size={11} />
                            {ch.storyTimeSpan}
                          </span>
                        )}
                        {ch.status === 'ok' ? (
                          <span class="mg-badge mg-badge--success">
                            <CheckCircle2 size={11} />
                            已同步
                          </span>
                        ) : (
                          <span class="mg-badge mg-badge--warning">
                            <AlertTriangle size={11} />
                            已过期
                          </span>
                        )}
                      </div>

                      <div class="mg-row" style={{ gap: '6px' }}>
                        <button
                          type="button"
                          class="mg-btn mg-btn--xs"
                          disabled={compactingChapter || isDeleting}
                          onClick={() => handleRegenerateChapter(ch)}
                        >
                          <RefreshCw size={12} class={isRegenerating ? 'mg-spin' : ''} />
                          重生成
                        </button>
                        <button
                          type="button"
                          class="mg-btn mg-btn--xs mg-btn--danger"
                          disabled={compactingChapter || isDeleting}
                          onClick={() => handleDeleteChapter(ch)}
                        >
                          {isDeleting ? (
                            <Loader2 size={12} class="mg-spin" />
                          ) : (
                            <Trash2 size={12} />
                          )}
                          删除
                        </button>
                      </div>
                    </div>

                    <p class="mg-chapter-summary">{ch.summary}</p>

                    {ch.netStateChanges.length > 0 && (
                      <div>
                        <div class="mg-hint" style={{ marginBottom: '4px' }}>
                          净状态变化
                        </div>
                        <ul class="mg-chapter-changes">
                          {ch.netStateChanges.map((change, idx) => (
                            <li key={`${ch.id}-change-${idx}`}>{change}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </FocusDrawer>

      {/* Drawer 3: Single Floor Detail, Clean Preview & Time Mark Editor */}
      <FocusDrawer
        open={activeDrawer === 'floor' && activeDetailItem !== null}
        title={
          activeDetailItem
            ? `#${activeDetailItem.floorId} · ${activeDetailItem.speaker}`
            : '楼层详情'
        }
        subtitle={
          activeDetailItem
            ? `Swipe #${activeDetailItem.swipeId} · ${
                activeDetailItem.role === 'user' ? '用户消息' : '角色/AI 回复'
              }`
            : undefined
        }
        headerBadge={activeDetailItem ? renderStatusBadge(activeDetailItem) : undefined}
        width="md"
        onClose={resetFloorDetailDrawer}
        footer={
          activeDetailItem ? (
            <div class="mg-row-between" style={{ width: '100%', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                class="mg-btn mg-btn--sm"
                onClick={() => controller.jumpToFloor(activeDetailItem.floorId)}
              >
                <ExternalLink size={13} />
                跳转宿主楼层
              </button>
              <button
                type="button"
                class="mg-btn mg-btn--sm mg-btn--accent"
                disabled={
                  activeJobByFloor.has(activeDetailItem.floorId) ||
                  activeDetailItem.status === 'pending' ||
                  isFloor0Excluded(activeDetailItem)
                }
                onClick={() =>
                  activeDetailItem.status === 'ok'
                    ? controller.reextractFloor(activeDetailItem.floorId)
                    : controller.extractFloor(activeDetailItem.floorId)
                }
              >
                <RefreshCw
                  size={13}
                  class={
                    activeJobByFloor.has(activeDetailItem.floorId) ||
                    activeDetailItem.status === 'pending'
                      ? 'mg-spin'
                      : ''
                  }
                />
                {activeDetailItem.status === 'ok' ? '重新抽取此楼' : '立即抽取此楼'}
              </button>
            </div>
          ) : undefined
        }
      >
        {activeDetailItem && (
          <div class="mg-col" style={{ gap: '16px' }}>
            {/* Floor Metadata Badges */}
            <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
              {renderZoneBadge(activeDetailItem.zone)}
              {renderClockBadge(activeDetailItem)}
              {activeDetailItem.hasMvuData && (
                <span class="mg-badge mg-mono">MVU 快照</span>
              )}
              {(activeDetailItem.entityCount > 0 ||
                activeDetailItem.eventCount > 0 ||
                activeDetailItem.edgeCount > 0) && (
                <span class="mg-badge mg-mono">
                  实体 {activeDetailItem.entityCount} · 事件 {activeDetailItem.eventCount} · 边{' '}
                  {activeDetailItem.edgeCount}
                </span>
              )}
            </div>

            {activeDetailItem.errorMessage && (
              <div class="mg-alert mg-alert--danger">
                <AlertCircle size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
                <span>{activeDetailItem.errorMessage}</span>
              </div>
            )}

            {/* Time Mark Section */}
            <div class="mg-col" style={{ gap: '8px' }}>
              <div class="mg-row-between">
                <span class="mg-label">
                  <Clock size={13} />
                  故事时间标桩
                </span>
                {activeDetailItem.storyClock && (
                  <span class="mg-badge mg-mono">{activeDetailItem.storyClock}</span>
                )}
              </div>

              {activeDetailItem.status === 'ok' ? (
                <form
                  class="mg-time-mark-editor"
                  style={{ marginTop: 0 }}
                  onSubmit={(e) => handleSaveTimeMark(activeDetailItem, e)}
                >
                  <div class="mg-time-mark-grid">
                    <label class="mg-time-mark-field">
                      <span class="mg-time-mark-label">跨日（+天）</span>
                      <input
                        type="number"
                        min={1}
                        step={1}
                        inputMode="numeric"
                        class="mg-input mg-mono mg-time-mark-input"
                        placeholder={hasJumpInput ? '已忽略' : '同日留空'}
                        value={timeDaysInput}
                        disabled={timeMarkSaving || hasJumpInput}
                        onInput={(e) => {
                          setTimeDaysInput((e.target as HTMLInputElement).value);
                          if (timeMarkError) setTimeMarkError(null);
                        }}
                      />
                    </label>
                    <label class="mg-time-mark-field">
                      <span class="mg-time-mark-label">时段</span>
                      <select
                        class="mg-select mg-time-mark-input"
                        value={timeSlotInput}
                        disabled={timeMarkSaving}
                        onChange={(e) => {
                          setTimeSlotInput(
                            (e.target as HTMLSelectElement).value as TimeSlot | '',
                          );
                          if (timeMarkError) setTimeMarkError(null);
                        }}
                      >
                        <option value="">未指定</option>
                        {TIME_SLOTS.map((slot) => (
                          <option key={slot} value={slot}>
                            {slot}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label class="mg-time-mark-field mg-time-mark-field--wide">
                      <span class="mg-time-mark-label">大跨度（填此项忽略天数）</span>
                      <input
                        type="text"
                        class="mg-input mg-time-mark-input"
                        placeholder="如：数月后"
                        value={timeJumpInput}
                        disabled={timeMarkSaving}
                        onInput={(e) => {
                          setTimeJumpInput((e.target as HTMLInputElement).value);
                          if (timeMarkError) setTimeMarkError(null);
                        }}
                      />
                    </label>
                    <label class="mg-time-mark-field mg-time-mark-field--wide">
                      <span class="mg-time-mark-label">历法注脚（可选）</span>
                      <input
                        type="text"
                        class="mg-input mg-time-mark-input"
                        placeholder="如：崇祯七年七月初一"
                        value={timeAnchorInput}
                        disabled={timeMarkSaving}
                        onInput={(e) => {
                          setTimeAnchorInput((e.target as HTMLInputElement).value);
                          if (timeMarkError) setTimeMarkError(null);
                        }}
                      />
                    </label>
                  </div>

                  {timeMarkError && <div class="mg-time-mark-error">{timeMarkError}</div>}

                  <div class="mg-time-mark-actions">
                    <button
                      type="submit"
                      class="mg-btn mg-btn--xs mg-btn--primary"
                      disabled={timeMarkSaving}
                    >
                      {timeMarkSaving ? '保存中…' : '保存标桩'}
                    </button>
                    <button
                      type="button"
                      class="mg-btn mg-btn--xs"
                      disabled={timeMarkSaving}
                      onClick={() => handleClearTimeMark(activeDetailItem)}
                    >
                      清空标桩
                    </button>
                    {activeDetailItem.timeMarkOverridden && (
                      <button
                        type="button"
                        class="mg-btn mg-btn--xs"
                        disabled={timeMarkSaving}
                        onClick={() => handleResetTimeMark(activeDetailItem)}
                      >
                        恢复默认
                      </button>
                    )}
                  </div>
                </form>
              ) : (
                <div class="mg-hint">
                  该楼层尚未入图，完成抽取后可在此微调或覆盖故事时间标桩。
                </div>
              )}
            </div>

            <hr class="mg-divider" />

            {/* Full Prose & Cleaning Preview */}
            <div class="mg-col" style={{ gap: '8px' }}>
              <div class="mg-row-between" style={{ flexWrap: 'wrap', gap: '8px' }}>
                <div class="mg-row" role="tablist" aria-label="正文视图切换" style={{ gap: '6px' }}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={detailTextTab === 'cleaned'}
                    class={`mg-chip ${detailTextTab === 'cleaned' ? 'mg-chip--active' : ''}`}
                    onClick={() => setDetailTextTab('cleaned')}
                  >
                    清洗后正文 ({detailCleanPreview?.cleanedProse.length ?? 0}字)
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={detailTextTab === 'raw'}
                    class={`mg-chip ${detailTextTab === 'raw' ? 'mg-chip--active' : ''}`}
                    onClick={() => setDetailTextTab('raw')}
                  >
                    楼层原文 ({activeDetailItem.rawText.length}字)
                  </button>
                </div>
                {detailCleanPreview && detailCleanPreview.removedSegments.length > 0 && (
                  <span class="mg-hint mg-mono">
                    已剥离 {detailCleanPreview.removedSegments.length} 处标签块
                  </span>
                )}
              </div>

              <div class="mg-drawer-prose-box mg-serif">
                {detailTextTab === 'cleaned'
                  ? detailCleanPreview?.cleanedProse || '（清洗后正文为空）'
                  : activeDetailItem.rawText || '（原始文本为空）'}
              </div>
            </div>
          </div>
        )}
      </FocusDrawer>
    </div>
  );
}
