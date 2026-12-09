import { THEME_STORAGE } from './config.js';

export const state = {
  user: null,
  isAdmin: false,
  theme: loadInitialTheme(),
  view: 'dashboard', // 'dashboard' | 'subject' | 'quiz' | 'history' | 'admin' | 'admin-guide'
  subjectSubTab: 'chapters', // 'chapters' | 'materials'
  subjects: [],
  questions: [],
  reports: [],
  progress: {
    questionStats: {},
    examHistory: []
  },
  activeSubjectId: null,
  activeQuiz: null,
  adminTopTab: 'subjects', // 'subjects' | 'reports'
  adminReportFilter: 'open', // 'open' | 'all'
  adminSelectedSubjectId: null,
  adminSubTab: 'questions', // 'questions' | 'chapters' | 'materials'
  adminQuestionFilter: {
    chapterId: 'all',
    search: ''
  },
  historyFilterSubjectId: 'all',
  loading: false
};

function loadInitialTheme() {
  try {
    const saved = localStorage.getItem(THEME_STORAGE);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch (_) {}
  return 'dark';
}

export function generateId(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatDateTimeVN(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function getSubjectById(subjectId) {
  return state.subjects.find(s => s.id === subjectId) || null;
}

export function getQuestionsBySubject(subjectId) {
  return state.questions.filter(q => q.subjectId === subjectId);
}

export function getQuestionStat(questionId) {
  const raw = state.progress?.questionStats?.[questionId];
  return {
    attempts: Number(raw?.attempts) || 0,
    correct: Number(raw?.correct) || 0,
    wrong: Number(raw?.wrong) || 0,
    streak: Number(raw?.streak) || 0,
    starred: Boolean(raw?.starred),
    lastAnsweredAt: Number(raw?.lastAnsweredAt) || 0
  };
}

/**
 * Phân loại mức độ thành thạo của 1 câu hỏi cho người dùng hiện tại:
 * - 'new': chưa làm lần nào
 * - 'weak': đã từng sai hoặc chuỗi đúng < 1 sau khi trả lời sai
 * - 'mastered': đúng liên tiếp >= 2 lần
 * - 'learning': đã làm đúng 1 lần
 */
export function getQuestionMastery(questionId) {
  const stat = getQuestionStat(questionId);
  if (stat.attempts === 0) return 'new';
  if (stat.streak >= 2) return 'mastered';
  if (stat.wrong > 0 && stat.streak < 2) return 'weak';
  return 'learning';
}

export function getSubjectMasteryStats(subjectId, chapterId = null) {
  const qs = state.questions.filter(
    q => q.subjectId === subjectId && (!chapterId || q.chapterId === chapterId)
  );
  const total = qs.length;
  let mastered = 0;
  let learning = 0;
  let weak = 0;
  let starred = 0;
  let untouched = 0;

  for (const q of qs) {
    const stat = getQuestionStat(q.id);
    if (stat.starred) starred++;
    const level = getQuestionMastery(q.id);
    if (level === 'mastered') mastered++;
    else if (level === 'weak') weak++;
    else if (level === 'learning') learning++;
    else untouched++;
  }

  const masteryPct = total > 0 ? Math.round((mastered / total) * 100) : 0;
  const practicedPct = total > 0 ? Math.round(((total - untouched) / total) * 100) : 0;

  return { total, mastered, learning, weak, starred, untouched, masteryPct, practicedPct };
}

export function getWeakOrStarredQuestions(subjectId = null) {
  const publishedIds = new Set(
    state.subjects.filter(s => s.published || state.isAdmin).map(s => s.id)
  );
  return state.questions.filter(q => {
    if (!publishedIds.has(q.subjectId)) return false;
    if (subjectId && q.subjectId !== subjectId) return false;
    const stat = getQuestionStat(q.id);
    const isWeak = stat.wrong > 0 && stat.streak < 2;
    return isWeak || stat.starred;
  });
}

function renderKatexSegment(expr, displayMode) {
  if (typeof window !== 'undefined' && window.katex && typeof window.katex.renderToString === 'function') {
    try {
      return window.katex.renderToString(expr.trim(), {
        displayMode,
        throwOnError: false,
        strict: false
      });
    } catch (_) {}
  }
  return escapeHTML(displayMode ? `$$${expr}$$` : `$${expr}$`);
}

function formatInlineMarkdownAndMath(rawSegment) {
  // 1. Tách công thức toán $$...$$ và $...$ và `inline code` trước khi escape HTML
  const tokens = [];
  const tokenRegex = /(\$\$[\s\S]+?\$\$|`[^`\n]+`|\$(?!\s)([^\$\n]+?)(?<!\s)\$)/g;
  let lastIndex = 0;
  let match;

  while ((match = tokenRegex.exec(rawSegment)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', value: rawSegment.slice(lastIndex, match.index) });
    }
    const token = match[0];
    if (token.startsWith('$$') && token.endsWith('$$')) {
      tokens.push({ type: 'math-block', value: token.slice(2, -2) });
    } else if (token.startsWith('`') && token.endsWith('`')) {
      tokens.push({ type: 'inline-code', value: token.slice(1, -1) });
    } else if (token.startsWith('$') && token.endsWith('$')) {
      tokens.push({ type: 'math-inline', value: token.slice(1, -1) });
    }
    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < rawSegment.length) {
    tokens.push({ type: 'text', value: rawSegment.slice(lastIndex) });
  }

  return tokens
    .map(t => {
      if (t.type === 'math-block') return renderKatexSegment(t.value, true);
      if (t.type === 'math-inline') return renderKatexSegment(t.value, false);
      if (t.type === 'inline-code') return `<code class="inline-code">${escapeHTML(t.value)}</code>`;
      let escaped = escapeHTML(t.value);
      escaped = escaped.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
      escaped = escaped.replace(/\n/g, '<br>');
      return escaped;
    })
    .join('');
}

/**
 * Render nội dung câu hỏi / đáp án / giải thích an toàn (chống XSS),
 * hỗ trợ: khối code ```lang ... ```, inline code `...`, **in đậm**, và Toán KaTeX $...$ / $$...$$.
 */
export function renderRichText(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) return '';

  const parts = [];
  const codeBlockRegex = /```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g;
  let lastIndex = 0;
  let match;

  while ((match = codeBlockRegex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ type: 'normal', value: raw.slice(lastIndex, match.index) });
    }
    parts.push({
      type: 'code-block',
      lang: match[1] || '',
      value: match[2].replace(/\n$/, '')
    });
    lastIndex = codeBlockRegex.lastIndex;
  }

  if (lastIndex < raw.length) {
    parts.push({ type: 'normal', value: raw.slice(lastIndex) });
  }

  const html = parts
    .map(p => {
      if (p.type === 'code-block') {
        const langBadge = p.lang
          ? `<div class="text-[10px] uppercase tracking-wider text-slate-400 mb-1.5 font-semibold">${escapeHTML(p.lang)}</div>`
          : '';
        return `<pre class="code-block">${langBadge}<code>${escapeHTML(p.value)}</code></pre>`;
      }
      return formatInlineMarkdownAndMath(p.value);
    })
    .join('');

  return `<div class="rich-text">${html}</div>`;
}
