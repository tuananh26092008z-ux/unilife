import {
  state,
  escapeHTML,
  renderRichText,
  formatDuration,
  getSubjectById,
  getQuestionStat,
  getWeakOrStarredQuestions,
  generateId
} from './state.js';
import { saveUserProgress } from './firebase.js';

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

let hooks = {
  onToast: () => {},
  onExit: () => {}
};

let timerInterval = null;
let progressSaveTimer = null;

export function initQuizEngine(callbacks = {}) {
  hooks = { ...hooks, ...callbacks };
  window.addEventListener('keydown', handleQuizKeydown);
}

export function stopQuizTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function scheduleProgressSave() {
  if (!state.user) return;
  if (progressSaveTimer) clearTimeout(progressSaveTimer);
  progressSaveTimer = setTimeout(() => {
    saveUserProgress(state.user.uid, state.progress).catch(err => {
      console.error('Lỗi lưu tiến độ:', err);
    });
  }, 450);
}

async function flushProgressSave() {
  if (!state.user) return;
  if (progressSaveTimer) {
    clearTimeout(progressSaveTimer);
    progressSaveTimer = null;
  }
  try {
    await saveUserProgress(state.user.uid, state.progress);
  } catch (err) {
    console.error('Lỗi lưu tiến độ:', err);
  }
}

function buildQuizItem(question, shuffleOptions) {
  const indexed = question.options.map((text, idx) => ({
    text,
    isCorrect: question.correctIndices.includes(idx)
  }));
  const finalOptions = shuffleOptions ? shuffleArray(indexed) : indexed;
  const correctPositions = [];
  finalOptions.forEach((opt, i) => {
    if (opt.isCorrect) correctPositions.push(i);
  });

  return {
    question,
    options: finalOptions.map(o => o.text),
    correctPositions,
    selected: [],
    checked: false,
    isCorrect: null,
    flagged: false,
    requeuedOnce: false
  };
}

export function startQuiz({
  mode = 'practice',
  subjectId = null,
  chapterIds = [],
  count = 0,
  durationMins = 20,
  shuffleQuestions = true,
  shuffleOptions = true
}) {
  stopQuizTimer();

  let pool = [];
  if (mode === 'mistakes') {
    pool = getWeakOrStarredQuestions(subjectId);
  } else {
    pool = state.questions.filter(q => {
      if (subjectId && q.subjectId !== subjectId) return false;
      if (chapterIds && chapterIds.length > 0 && !chapterIds.includes(q.chapterId)) return false;
      return true;
    });
  }

  if (pool.length === 0) {
    hooks.onToast(
      mode === 'mistakes'
        ? 'Bạn chưa có câu nào làm sai hoặc gắn sao trong phạm vi này!'
        : 'Chưa có câu hỏi nào trong phạm vi đã chọn.',
      'warning'
    );
    return false;
  }

  let ordered = shuffleQuestions ? shuffleArray(pool) : [...pool];
  if (count > 0 && count < ordered.length) {
    ordered = ordered.slice(0, count);
  }

  const items = ordered.map(q => buildQuizItem(q, mode !== 'flashcard' && shuffleOptions));
  const now = Date.now();

  state.activeQuiz = {
    mode,
    subjectId,
    chapterIds,
    shuffleQuestions,
    shuffleOptions,
    items,
    currentIndex: 0,
    startedAt: now,
    durationSec: mode === 'exam' ? Math.max(60, Number(durationMins || 20) * 60) : 0,
    remainingSec: mode === 'exam' ? Math.max(60, Number(durationMins || 20) * 60) : 0,
    submitted: false,
    examResult: null,
    flashFlipped: false,
    flashKnownCount: 0,
    flashRetryCount: 0
  };

  if (mode === 'exam') {
    timerInterval = setInterval(() => {
      const quiz = state.activeQuiz;
      if (!quiz || quiz.mode !== 'exam' || quiz.submitted) {
        stopQuizTimer();
        return;
      }
      quiz.remainingSec = Math.max(0, quiz.remainingSec - 1);
      const timerEl = document.getElementById('quiz-exam-timer');
      if (timerEl) {
        timerEl.textContent = formatDuration(quiz.remainingSec);
        if (quiz.remainingSec <= 60) {
          timerEl.classList.add('text-rose-500', 'animate-pulse');
        }
      }
      if (quiz.remainingSec === 0) {
        stopQuizTimer();
        hooks.onToast('Hết thời gian làm bài! Hệ thống tự động nộp bài.', 'info');
        submitExamQuiz();
      }
    }, 1000);
  }

  renderActiveQuiz();
  return true;
}

function arraysEqual(a, b) {
  if (a.length !== b.length) return false;
  const sa = [...a].sort((x, y) => x - y);
  const sb = [...b].sort((x, y) => x - y);
  return sa.every((v, idx) => v === sb[idx]);
}

function recordQuestionAttempt(questionId, isCorrect) {
  if (!state.progress.questionStats) state.progress.questionStats = {};
  const prev = getQuestionStat(questionId);
  state.progress.questionStats[questionId] = {
    attempts: prev.attempts + 1,
    correct: prev.correct + (isCorrect ? 1 : 0),
    wrong: prev.wrong + (isCorrect ? 0 : 1),
    streak: isCorrect ? prev.streak + 1 : 0,
    starred: prev.starred,
    lastAnsweredAt: Date.now()
  };
  scheduleProgressSave();
}

export function toggleStarQuestion(questionId) {
  if (!state.progress.questionStats) state.progress.questionStats = {};
  const prev = getQuestionStat(questionId);
  const nextStar = !prev.starred;
  state.progress.questionStats[questionId] = {
    ...prev,
    starred: nextStar
  };
  scheduleProgressSave();
  renderActiveQuiz();
  hooks.onToast(nextStar ? 'Đã gắn sao câu hỏi để ôn lại' : 'Đã bỏ gắn sao câu hỏi', 'info');
}

export function selectQuizOption(optIndex) {
  const quiz = state.activeQuiz;
  if (!quiz || quiz.submitted) return;
  const item = quiz.items[quiz.currentIndex];
  if (!item || (quiz.mode !== 'exam' && item.checked)) return;

  const isMulti = item.question.type === 'multiple' || item.correctPositions.length > 1;
  if (isMulti) {
    if (item.selected.includes(optIndex)) {
      item.selected = item.selected.filter(i => i !== optIndex);
    } else {
      item.selected = [...item.selected, optIndex].sort((a, b) => a - b);
    }
    renderActiveQuiz();
    return;
  }

  item.selected = [optIndex];
  if (quiz.mode === 'practice' || quiz.mode === 'mistakes') {
    checkCurrentQuestion();
  } else {
    renderActiveQuiz();
  }
}

export function checkCurrentQuestion() {
  const quiz = state.activeQuiz;
  if (!quiz) return;
  const item = quiz.items[quiz.currentIndex];
  if (!item || item.checked) return;

  if (item.selected.length === 0) {
    hooks.onToast('Hãy chọn ít nhất 1 đáp án trước khi kiểm tra.', 'warning');
    return;
  }

  const ok = arraysEqual(item.selected, item.correctPositions);
  item.checked = true;
  item.isCorrect = ok;
  recordQuestionAttempt(item.question.id, ok);

  // Ở chế độ Trị câu hay sai: nếu sai, đưa lại câu này xuống cuối hàng đợi để làm lại
  if (quiz.mode === 'mistakes' && !ok && !item.requeuedOnce) {
    item.requeuedOnce = true;
    quiz.items.push(buildQuizItem(item.question, quiz.shuffleOptions));
  }

  renderActiveQuiz();
}

export function goToQuizIndex(idx) {
  const quiz = state.activeQuiz;
  if (!quiz) return;
  if (idx < 0 || idx >= quiz.items.length) return;
  quiz.currentIndex = idx;
  quiz.flashFlipped = false;
  renderActiveQuiz();
}

export function toggleFlagQuestion() {
  const quiz = state.activeQuiz;
  if (!quiz || quiz.mode !== 'exam' || quiz.submitted) return;
  const item = quiz.items[quiz.currentIndex];
  if (!item) return;
  item.flagged = !item.flagged;
  renderActiveQuiz();
}

export function flipFlashcard() {
  const quiz = state.activeQuiz;
  if (!quiz || quiz.mode !== 'flashcard') return;
  quiz.flashFlipped = !quiz.flashFlipped;
  const card = document.getElementById('flashcard-inner');
  if (card) {
    card.classList.toggle('is-flipped', quiz.flashFlipped);
  } else {
    renderActiveQuiz();
  }
}

export function rateFlashcard(known) {
  const quiz = state.activeQuiz;
  if (!quiz || quiz.mode !== 'flashcard') return;
  const item = quiz.items[quiz.currentIndex];
  if (!item) return;

  recordQuestionAttempt(item.question.id, known);
  if (known) {
    quiz.flashKnownCount++;
  } else {
    quiz.flashRetryCount++;
    if (!item.requeuedOnce) {
      item.requeuedOnce = true;
      quiz.items.push(buildQuizItem(item.question, false));
    }
  }

  if (quiz.currentIndex + 1 < quiz.items.length) {
    quiz.currentIndex++;
    quiz.flashFlipped = false;
    renderActiveQuiz();
  } else {
    quiz.submitted = true;
    flushProgressSave();
    renderActiveQuiz();
  }
}

export async function submitExamQuiz() {
  const quiz = state.activeQuiz;
  if (!quiz || quiz.submitted) return;
  stopQuizTimer();

  let correctCount = 0;
  const wrongIds = [];
  const chapterMap = new Map();
  const subject = getSubjectById(quiz.subjectId);

  quiz.items.forEach(item => {
    const ok = item.selected.length > 0 && arraysEqual(item.selected, item.correctPositions);
    item.checked = true;
    item.isCorrect = ok;
    if (ok) correctCount++;
    else wrongIds.push(item.question.id);

    recordQuestionAttempt(item.question.id, ok);

    const chId = item.question.chapterId || 'general';
    const chName =
      subject?.chapters?.find(c => c.id === chId)?.name ||
      (chId === 'general' ? 'Tổng hợp' : chId);
    if (!chapterMap.has(chId)) {
      chapterMap.set(chId, { name: chName, total: 0, correct: 0 });
    }
    const entry = chapterMap.get(chId);
    entry.total++;
    if (ok) entry.correct++;
  });

  const total = quiz.items.length;
  const score10 = total > 0 ? Math.round((correctCount / total) * 100) / 10 : 0;
  const elapsedSec = Math.max(1, Math.round((Date.now() - quiz.startedAt) / 1000));

  quiz.submitted = true;
  quiz.examResult = {
    score10,
    correctCount,
    total,
    elapsedSec,
    wrongIds,
    chapterBreakdown: [...chapterMap.values()]
  };

  if (quiz.mode === 'exam') {
    if (!Array.isArray(state.progress.examHistory)) state.progress.examHistory = [];
    state.progress.examHistory.unshift({
      id: generateId('att'),
      subjectId: quiz.subjectId,
      subjectName: subject?.name || 'Nhiều môn',
      mode: 'exam',
      score10,
      correctCount,
      totalCount: total,
      durationSec: elapsedSec,
      wrongIds,
      createdAt: Date.now()
    });
  }

  await flushProgressSave();
  renderActiveQuiz();
}

export function finishPracticeSession() {
  const quiz = state.activeQuiz;
  if (!quiz) return;
  quiz.submitted = true;
  flushProgressSave();
  renderActiveQuiz();
}

export function exitQuiz() {
  stopQuizTimer();
  flushProgressSave();
  state.activeQuiz = null;
  hooks.onExit();
}

export function retryQuizSameSettings() {
  const quiz = state.activeQuiz;
  if (!quiz) return;
  startQuiz({
    mode: quiz.mode,
    subjectId: quiz.subjectId,
    chapterIds: quiz.chapterIds,
    count: quiz.items.length,
    durationMins: Math.round(quiz.durationSec / 60) || 20,
    shuffleQuestions: quiz.shuffleQuestions,
    shuffleOptions: quiz.shuffleOptions
  });
}

function handleQuizKeydown(e) {
  if (state.view !== 'quiz' || !state.activeQuiz || state.activeQuiz.submitted) return;
  const tag = e.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  // Không can thiệp khi đang mở modal
  const anyModalOpen = [...document.querySelectorAll('.modal')].some(m => !m.classList.contains('hidden'));
  if (anyModalOpen) return;

  const quiz = state.activeQuiz;
  const item = quiz.items[quiz.currentIndex];
  if (!item) return;

  if (quiz.mode === 'flashcard') {
    if (e.code === 'Space') {
      e.preventDefault();
      flipFlashcard();
    } else if (e.key === '1') {
      rateFlashcard(false);
    } else if (e.key === '2') {
      rateFlashcard(true);
    } else if (e.key.toLowerCase() === 's') {
      toggleStarQuestion(item.question.id);
    }
    return;
  }

  // Chọn đáp án bằng phím 1-6 hoặc A-F
  const keyUpper = e.key.toUpperCase();
  let optIdx = -1;
  if (['1', '2', '3', '4', '5', '6'].includes(e.key)) {
    optIdx = Number(e.key) - 1;
  } else if (LETTERS.includes(keyUpper)) {
    optIdx = LETTERS.indexOf(keyUpper);
  }
  if (optIdx >= 0 && optIdx < item.options.length) {
    e.preventDefault();
    selectQuizOption(optIdx);
    return;
  }

  if (e.key === 'Enter' || e.key === 'ArrowRight') {
    e.preventDefault();
    if (quiz.mode === 'exam') {
      if (quiz.currentIndex + 1 < quiz.items.length) goToQuizIndex(quiz.currentIndex + 1);
    } else {
      if (!item.checked) checkCurrentQuestion();
      else if (quiz.currentIndex + 1 < quiz.items.length) goToQuizIndex(quiz.currentIndex + 1);
      else finishPracticeSession();
    }
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    if (quiz.currentIndex > 0) goToQuizIndex(quiz.currentIndex - 1);
  } else if (e.key.toLowerCase() === 's') {
    e.preventDefault();
    toggleStarQuestion(item.question.id);
  } else if (e.key.toLowerCase() === 'f' && quiz.mode === 'exam') {
    e.preventDefault();
    toggleFlagQuestion();
  }
}

/* ==================== RENDER QUIZ VIEW ==================== */

export function renderActiveQuiz() {
  const container = document.getElementById('view-quiz');
  const quiz = state.activeQuiz;
  if (!container || !quiz) return;

  const subject = getSubjectById(quiz.subjectId);
  const modeMeta = {
    practice: { label: 'Luyện tập', badge: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400' },
    exam: { label: 'Thi thử tính giờ', badge: 'bg-violet-500/15 text-violet-600 dark:text-violet-400' },
    mistakes: { label: 'Trị câu hay sai', badge: 'bg-rose-500/15 text-rose-600 dark:text-rose-400' },
    flashcard: { label: 'Flashcard nhanh', badge: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' }
  }[quiz.mode] || { label: 'Luyện tập', badge: 'bg-indigo-500/15 text-indigo-500' };

  if (quiz.submitted) {
    container.innerHTML = renderQuizSummaryHTML(quiz, subject, modeMeta);
    if (window.lucide) window.lucide.createIcons();
    return;
  }

  if (quiz.mode === 'flashcard') {
    container.innerHTML = renderFlashcardHTML(quiz, subject, modeMeta);
    if (window.lucide) window.lucide.createIcons();
    return;
  }

  const item = quiz.items[quiz.currentIndex];
  const q = item.question;
  const stat = getQuestionStat(q.id);
  const isMulti = q.type === 'multiple' || item.correctPositions.length > 1;
  const chapterName =
    subject?.chapters?.find(c => c.id === q.chapterId)?.name ||
    getSubjectById(q.subjectId)?.chapters?.find(c => c.id === q.chapterId)?.name ||
    'Tổng hợp';

  const answeredCount = quiz.items.filter(it => (quiz.mode === 'exam' ? it.selected.length > 0 : it.checked)).length;
  const pct = Math.round(((quiz.currentIndex + 1) / quiz.items.length) * 100);

  container.innerHTML = `
    <div class="space-y-5 animate-fade-up">
      <!-- Top Quiz Bar -->
      <div class="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl px-4 py-3">
        <div class="flex items-center gap-3 min-w-0">
          <button onclick="uqExitQuiz()" class="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold flex items-center gap-1.5 shrink-0">
            <i data-lucide="arrow-left" class="w-4 h-4"></i>
            <span>Thoát</span>
          </button>
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${modeMeta.badge}">${modeMeta.label}</span>
              <span class="text-sm font-bold truncate">${escapeHTML(subject?.name || 'Ôn tập tổng hợp')}</span>
            </div>
            <p class="text-xs text-slate-500 dark:text-slate-400">Câu ${quiz.currentIndex + 1}/${quiz.items.length} · Đã trả lời ${answeredCount}/${quiz.items.length}</p>
          </div>
        </div>

        <div class="flex items-center gap-2">
          ${quiz.mode === 'exam' ? `
            <div class="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center gap-1.5 text-sm font-extrabold font-mono">
              <i data-lucide="clock" class="w-4 h-4 text-violet-500"></i>
              <span id="quiz-exam-timer">${formatDuration(quiz.remainingSec)}</span>
            </div>
            <button onclick="uqConfirmSubmitExam()" class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm">
              Nộp bài
            </button>
          ` : `
            <button onclick="uqFinishPractice()" class="px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-bold">
              Kết thúc phiên
            </button>
          `}
        </div>
      </div>

      <!-- Progress Bar -->
      <div class="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
        <div class="h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-500 transition-all duration-300" style="width:${pct}%"></div>
      </div>

      <div class="grid grid-cols-1 ${quiz.mode === 'exam' ? 'lg:grid-cols-12' : ''} gap-5 items-start">
        <!-- Main Question Card -->
        <div class="${quiz.mode === 'exam' ? 'lg:col-span-8 xl:col-span-9' : 'max-w-3xl mx-auto w-full'} bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5 shadow-sm">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300">
                ${escapeHTML(chapterName)}
              </span>
              <span class="px-2.5 py-1 rounded-lg ${isMulti ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400' : 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400'} text-xs font-semibold">
                ${isMulti ? 'Chọn nhiều đáp án' : 'Chọn 1 đáp án'}
              </span>
              ${stat.wrong > 0 ? `<span class="text-[11px] text-rose-500 font-semibold">Đã từng sai ${stat.wrong} lần</span>` : ''}
            </div>

            <div class="flex items-center gap-1.5">
              ${quiz.mode === 'exam' ? `
                <button onclick="uqToggleFlag()" title="Đánh dấu xem lại (Phím F)" class="px-2.5 py-1.5 rounded-xl border ${item.flagged ? 'border-amber-500 bg-amber-500/15 text-amber-600 dark:text-amber-400' : 'border-slate-200 dark:border-slate-700 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'} text-xs font-semibold flex items-center gap-1">
                  <i data-lucide="flag" class="w-3.5 h-3.5"></i>
                  <span>${item.flagged ? 'Đã gắn cờ' : 'Xem lại'}</span>
                </button>
              ` : ''}
              <button onclick="uqToggleStar('${q.id}')" title="Gắn sao câu quan trọng (Phím S)" class="p-2 rounded-xl border ${stat.starred ? 'border-amber-400 bg-amber-400/15 text-amber-500' : 'border-slate-200 dark:border-slate-700 text-slate-400 hover:text-amber-500'} transition-colors">
                <i data-lucide="star" class="w-4 h-4 ${stat.starred ? 'fill-current' : ''}"></i>
              </button>
              <button onclick="uqOpenReportModal('${q.id}')" title="Báo lỗi câu hỏi hoặc đáp án" class="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-rose-500 hover:border-rose-400/50 text-xs font-semibold flex items-center gap-1 transition-colors">
                <i data-lucide="flag-triangle-right" class="w-3.5 h-3.5"></i>
                <span class="hidden sm:inline">Báo lỗi</span>
              </button>
            </div>
          </div>

          <!-- Question Prompt -->
          <div class="text-base sm:text-[17px] font-semibold leading-relaxed text-slate-900 dark:text-slate-100">
            ${renderRichText(q.prompt)}
          </div>

          ${q.imageUrl ? `
            <div class="rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-2">
              <img src="${escapeHTML(q.imageUrl)}" alt="Hình minh họa câu hỏi" class="max-h-72 mx-auto rounded-lg object-contain" />
            </div>
          ` : ''}

          <!-- Options -->
          <div class="space-y-2.5">
            ${item.options.map((optText, idx) => {
              const isSelected = item.selected.includes(idx);
              const isCorrectPos = item.correctPositions.includes(idx);
              let cls = 'border-slate-200 dark:border-slate-800 hover:border-indigo-400 dark:hover:border-indigo-500 bg-slate-50/50 dark:bg-slate-950/40';
              let badgeCls = 'bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300';

              if (item.checked && quiz.mode !== 'exam') {
                if (isCorrectPos) {
                  cls = 'is-correct';
                  badgeCls = 'bg-emerald-500 border-emerald-500 text-white';
                } else if (isSelected) {
                  cls = 'is-wrong';
                  badgeCls = 'bg-rose-500 border-rose-500 text-white';
                }
              } else if (isSelected) {
                cls = 'is-selected';
                badgeCls = 'bg-indigo-600 border-indigo-600 text-white';
              }

              return `
                <button onclick="uqSelectOption(${idx})" class="quiz-option w-full text-left p-3.5 sm:p-4 rounded-xl border ${cls} flex items-start gap-3">
                  <span class="w-7 h-7 rounded-lg border ${badgeCls} flex items-center justify-center text-xs font-extrabold shrink-0 mt-0.5">
                    ${LETTERS[idx] || idx + 1}
                  </span>
                  <div class="flex-1 text-sm sm:text-[15px] leading-relaxed">${renderRichText(optText)}</div>
                </button>
              `;
            }).join('')}
          </div>

          <!-- Instant Feedback & Explanation (Practice / Mistakes) -->
          ${item.checked && quiz.mode !== 'exam' ? `
            <div class="p-4 rounded-xl border ${item.isCorrect ? 'bg-emerald-500/10 border-emerald-500/30' : 'bg-rose-500/10 border-rose-500/30'} space-y-2">
              <div class="flex items-center gap-2 font-bold text-sm ${item.isCorrect ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}">
                <i data-lucide="${item.isCorrect ? 'check-circle-2' : 'x-circle'}" class="w-4 h-4"></i>
                <span>${item.isCorrect ? 'Chính xác!' : `Chưa đúng — Đáp án đúng là ${item.correctPositions.map(i => LETTERS[i]).join(', ')}`}</span>
              </div>
              ${q.explanation ? `
                <div class="text-xs sm:text-sm text-slate-700 dark:text-slate-300 pt-1 border-t border-slate-200/60 dark:border-slate-700/60">
                  <span class="font-bold">Giải thích:</span>
                  ${renderRichText(q.explanation)}
                </div>
              ` : ''}
            </div>
          ` : ''}

          <!-- Bottom Actions -->
          <div class="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <button onclick="uqGoToIndex(${quiz.currentIndex - 1})" ${quiz.currentIndex === 0 ? 'disabled' : ''} class="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-40 text-xs font-bold flex items-center gap-1.5">
              <i data-lucide="chevron-left" class="w-4 h-4"></i>
              <span>Câu trước</span>
            </button>

            <span class="hidden sm:inline text-[11px] text-slate-400">
              Phím tắt: <kbd class="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">1-4</kbd> chọn · <kbd class="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">Enter</kbd> tiếp · <kbd class="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">S</kbd> gắn sao
            </span>

            ${quiz.mode === 'exam' ? `
              ${quiz.currentIndex + 1 < quiz.items.length ? `
                <button onclick="uqGoToIndex(${quiz.currentIndex + 1})" class="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5">
                  <span>Câu tiếp</span>
                  <i data-lucide="chevron-right" class="w-4 h-4"></i>
                </button>
              ` : `
                <button onclick="uqConfirmSubmitExam()" class="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold">
                  Hoàn thành &amp; Nộp bài
                </button>
              `}
            ` : `
              ${!item.checked ? `
                <button onclick="uqCheckCurrent()" class="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold">
                  Kiểm tra đáp án
                </button>
              ` : quiz.currentIndex + 1 < quiz.items.length ? `
                <button onclick="uqGoToIndex(${quiz.currentIndex + 1})" class="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5">
                  <span>Câu tiếp theo</span>
                  <i data-lucide="chevron-right" class="w-4 h-4"></i>
                </button>
              ` : `
                <button onclick="uqFinishPractice()" class="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold">
                  Xem kết quả phiên
                </button>
              `}
            `}
          </div>
        </div>

        <!-- Exam Question Navigator Grid -->
        ${quiz.mode === 'exam' ? `
          <aside class="lg:col-span-4 xl:col-span-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 sticky top-20">
            <div class="flex items-center justify-between">
              <h4 class="text-xs font-extrabold uppercase tracking-wider text-slate-500">Bảng câu hỏi</h4>
              <span class="text-xs font-semibold text-slate-400">${answeredCount}/${quiz.items.length}</span>
            </div>
            <div class="grid grid-cols-5 sm:grid-cols-8 lg:grid-cols-5 gap-1.5 max-h-72 overflow-y-auto pr-1">
              ${quiz.items.map((it, idx) => {
                const active = idx === quiz.currentIndex;
                const answered = it.selected.length > 0;
                let cls = 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300';
                if (answered) cls = 'bg-indigo-600 text-white';
                if (it.flagged) cls = 'bg-amber-500 text-white';
                if (active) cls += ' ring-2 ring-offset-2 ring-indigo-500 dark:ring-offset-slate-900';
                return `
                  <button onclick="uqGoToIndex(${idx})" class="h-9 rounded-lg text-xs font-bold ${cls} transition-transform active:scale-95">
                    ${idx + 1}
                  </button>
                `;
              }).join('')}
            </div>
            <div class="flex flex-wrap gap-3 text-[11px] text-slate-500 pt-2 border-t border-slate-200 dark:border-slate-800">
              <span class="flex items-center gap-1"><span class="w-2.5 h-2.5 rounded bg-indigo-600"></span>Đã chọn</span>
              <span class="flex items-center gap-1"><span class="w-2.5 h-2.5 rounded bg-amber-500"></span>Gắn cờ</span>
              <span class="flex items-center gap-1"><span class="w-2.5 h-2.5 rounded bg-slate-300 dark:bg-slate-700"></span>Chưa làm</span>
            </div>
          </aside>
        ` : ''}
      </div>
    </div>
  `;

  if (window.lucide) window.lucide.createIcons();
}

function renderFlashcardHTML(quiz, subject, modeMeta) {
  const item = quiz.items[quiz.currentIndex];
  const q = item.question;
  const stat = getQuestionStat(q.id);
  const correctTexts = item.correctPositions.map(i => `${LETTERS[i]}. ${item.options[i]}`);
  const pct = Math.round(((quiz.currentIndex + 1) / quiz.items.length) * 100);

  return `
    <div class="max-w-2xl mx-auto space-y-5 animate-fade-up">
      <div class="flex items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl px-4 py-3">
        <button onclick="uqExitQuiz()" class="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-semibold flex items-center gap-1.5">
          <i data-lucide="arrow-left" class="w-4 h-4"></i>
          <span>Thoát</span>
        </button>
        <div class="text-center">
          <span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${modeMeta.badge}">${modeMeta.label}</span>
          <p class="text-xs font-semibold text-slate-500 mt-0.5">${escapeHTML(subject?.name || '')} · Thẻ ${quiz.currentIndex + 1}/${quiz.items.length}</p>
        </div>
        <button onclick="uqToggleStar('${q.id}')" class="p-2 rounded-xl border ${stat.starred ? 'border-amber-400 bg-amber-400/15 text-amber-500' : 'border-slate-200 dark:border-slate-700 text-slate-400'}">
          <i data-lucide="star" class="w-4 h-4 ${stat.starred ? 'fill-current' : ''}"></i>
        </button>
      </div>

      <div class="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
        <div class="h-full rounded-full bg-amber-500 transition-all duration-300" style="width:${pct}%"></div>
      </div>

      <div class="flashcard-scene">
        <div id="flashcard-inner" onclick="uqFlipFlashcard()" class="flashcard-card ${quiz.flashFlipped ? 'is-flipped' : ''}">
          <!-- Front -->
          <div class="flashcard-face bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 sm:p-8 flex flex-col justify-between shadow-lg">
            <div class="flex items-center justify-between text-xs text-slate-400 font-semibold">
              <span>CÂU HỎI</span>
              <span>Bấm vào thẻ hoặc Space để lật</span>
            </div>
            <div class="my-auto py-4 text-base sm:text-lg font-semibold leading-relaxed space-y-3">
              ${renderRichText(q.prompt)}
              ${q.imageUrl ? `
                <div class="rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-2">
                  <img src="${escapeHTML(q.imageUrl)}" alt="Hình minh họa câu hỏi" class="max-h-48 mx-auto rounded-lg object-contain" />
                </div>
              ` : ''}
            </div>
            <div class="text-xs text-slate-400 flex flex-wrap gap-2">
              ${item.options.map((o, idx) => `<span class="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800">${LETTERS[idx]}. ${escapeHTML(o.slice(0, 60))}${o.length > 60 ? '...' : ''}</span>`).join('')}
            </div>
          </div>

          <!-- Back -->
          <div class="flashcard-face flashcard-face-back bg-gradient-to-br from-indigo-950/95 to-slate-900 text-white border border-indigo-500/40 rounded-2xl p-6 sm:p-8 flex flex-col justify-between shadow-lg">
            <div class="flex items-center justify-between text-xs text-indigo-300 font-semibold">
              <span>ĐÁP ÁN ĐÚNG</span>
              <span>Bấm để lật lại</span>
            </div>
            <div class="my-auto py-4 space-y-4">
              <div class="space-y-2">
                ${correctTexts.map(txt => `
                  <div class="p-3 rounded-xl bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 font-bold text-sm sm:text-base">
                    ${renderRichText(txt)}
                  </div>
                `).join('')}
              </div>
              ${q.explanation ? `
                <div class="p-3 rounded-xl bg-white/10 text-xs sm:text-sm text-slate-200">
                  <span class="font-bold text-indigo-300">Giải thích: </span>
                  ${renderRichText(q.explanation)}
                </div>
              ` : ''}
            </div>
            <div class="text-[11px] text-indigo-200/75 text-center">Đánh giá mức nhớ của bạn bên dưới</div>
          </div>
        </div>
      </div>

      <div class="grid grid-cols-2 gap-3">
        <button onclick="uqRateFlashcard(false)" class="py-3 px-4 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-400 font-bold text-sm flex items-center justify-center gap-2">
          <i data-lucide="rotate-ccw" class="w-4 h-4"></i>
          <span>Chưa thuộc (1)</span>
        </button>
        <button onclick="uqRateFlashcard(true)" class="py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm flex items-center justify-center gap-2">
          <i data-lucide="check" class="w-4 h-4"></i>
          <span>Đã thuộc (2)</span>
        </button>
      </div>
    </div>
  `;
}

function renderQuizSummaryHTML(quiz, subject, modeMeta) {
  if (quiz.mode === 'flashcard') {
    return `
      <div class="max-w-xl mx-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 sm:p-8 text-center space-y-5 animate-fade-up">
        <div class="w-16 h-16 mx-auto rounded-2xl bg-amber-500/15 text-amber-500 flex items-center justify-center">
          <i data-lucide="sparkles" class="w-8 h-8"></i>
        </div>
        <div>
          <h2 class="text-2xl font-extrabold">Hoàn thành ôn Flashcard!</h2>
          <p class="text-sm text-slate-500 dark:text-slate-400 mt-1">${escapeHTML(subject?.name || '')}</p>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div class="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
            <p class="text-xs text-slate-500">Đã thuộc</p>
            <p class="text-2xl font-extrabold text-emerald-500">${quiz.flashKnownCount}</p>
          </div>
          <div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/20">
            <p class="text-xs text-slate-500">Cần xem lại</p>
            <p class="text-2xl font-extrabold text-rose-500">${quiz.flashRetryCount}</p>
          </div>
        </div>
        <div class="flex flex-wrap justify-center gap-3 pt-2">
          <button onclick="uqRetryQuiz()" class="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold">Ôn lại lượt mới</button>
          <button onclick="uqExitQuiz()" class="px-5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-sm font-bold">Quay về môn học</button>
        </div>
      </div>
    `;
  }

  const checkedItems = quiz.items.filter(it => it.checked);
  const correctCount = checkedItems.filter(it => it.isCorrect).length;
  const total = quiz.mode === 'exam' ? quiz.items.length : Math.max(1, checkedItems.length);
  const score10 = quiz.examResult
    ? quiz.examResult.score10
    : Math.round((correctCount / total) * 100) / 10;
  const elapsedSec = quiz.examResult
    ? quiz.examResult.elapsedSec
    : Math.max(1, Math.round((Date.now() - quiz.startedAt) / 1000));

  const wrongItems = checkedItems.filter(it => !it.isCorrect);

  return `
    <div class="max-w-4xl mx-auto space-y-6 animate-fade-up">
      <div class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 sm:p-8 text-center space-y-5">
        <span class="inline-flex px-3 py-1 rounded-full text-xs font-bold ${modeMeta.badge}">${modeMeta.label}</span>
        <div>
          <h2 class="text-3xl sm:text-4xl font-extrabold ${score10 >= 8 ? 'text-emerald-500' : score10 >= 5 ? 'text-indigo-500' : 'text-rose-500'}">
            ${score10.toFixed(1)} / 10
          </h2>
          <p class="text-sm text-slate-500 dark:text-slate-400 mt-1">
            ${escapeHTML(subject?.name || 'Ôn tập')} · Đúng ${correctCount}/${total} câu · Thời gian ${formatDuration(elapsedSec)}
          </p>
        </div>

        ${quiz.examResult?.chapterBreakdown?.length ? `
          <div class="text-left space-y-2 pt-3 border-t border-slate-200 dark:border-slate-800">
            <h4 class="text-xs font-bold uppercase tracking-wider text-slate-400">Tỷ lệ đúng theo chương</h4>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              ${quiz.examResult.chapterBreakdown.map(ch => {
                const pct = ch.total > 0 ? Math.round((ch.correct / ch.total) * 100) : 0;
                return `
                  <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 space-y-1.5">
                    <div class="flex items-center justify-between text-xs font-semibold">
                      <span class="truncate pr-2">${escapeHTML(ch.name)}</span>
                      <span>${ch.correct}/${ch.total} (${pct}%)</span>
                    </div>
                    <div class="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                      <div class="h-full rounded-full ${pct >= 70 ? 'bg-emerald-500' : pct >= 50 ? 'bg-amber-500' : 'bg-rose-500'}" style="width:${pct}%"></div>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        ` : ''}

        <div class="flex flex-wrap justify-center gap-3 pt-2">
          ${wrongItems.length > 0 && quiz.subjectId ? `
            <button onclick="uqDrillMistakes('${quiz.subjectId}')" class="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-sm font-bold flex items-center gap-2">
              <i data-lucide="flame" class="w-4 h-4"></i>
              <span>Làm lại ${wrongItems.length} câu sai ngay</span>
            </button>
          ` : ''}
          <button onclick="uqRetryQuiz()" class="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold">Làm đề mới</button>
          <button onclick="uqExitQuiz()" class="px-5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-sm font-bold">Quay lại</button>
        </div>
      </div>

      <!-- Review Questions -->
      <div class="space-y-3">
        <h3 class="text-sm font-extrabold uppercase tracking-wider text-slate-500">Chi tiết bài làm</h3>
        ${checkedItems.map((item, idx) => {
          const q = item.question;
          return `
            <div class="bg-white dark:bg-slate-900 border ${item.isCorrect ? 'border-emerald-500/30' : 'border-rose-500/40'} rounded-2xl p-4 sm:p-5 space-y-3">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="text-xs font-extrabold ${item.isCorrect ? 'text-emerald-500' : 'text-rose-500'}">
                  Câu ${idx + 1}: ${item.isCorrect ? 'Đúng' : 'Sai'}
                </span>
                <div class="flex items-center gap-2">
                  <span class="text-xs text-slate-400">
                    Bạn chọn: ${item.selected.length ? item.selected.map(i => LETTERS[i]).join(', ') : 'Chưa chọn'} · Đáp án: ${item.correctPositions.map(i => LETTERS[i]).join(', ')}
                  </span>
                  <button onclick="uqOpenReportModal('${q.id}')" class="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:text-rose-500 text-[11px] font-semibold flex items-center gap-1">
                    <i data-lucide="flag-triangle-right" class="w-3 h-3"></i>
                    <span>Báo lỗi</span>
                  </button>
                </div>
              </div>
              <div class="text-sm font-semibold">${renderRichText(q.prompt)}</div>
              ${q.imageUrl ? `
                <div class="rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-2">
                  <img src="${escapeHTML(q.imageUrl)}" alt="Hình minh họa" class="max-h-56 mx-auto rounded-lg object-contain" />
                </div>
              ` : ''}
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                ${item.options.map((opt, oIdx) => {
                  const isCor = item.correctPositions.includes(oIdx);
                  const isSel = item.selected.includes(oIdx);
                  let cls = 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-800';
                  if (isCor) cls = 'bg-emerald-500/10 border-emerald-500/40 text-emerald-700 dark:text-emerald-300 font-semibold';
                  else if (isSel) cls = 'bg-rose-500/10 border-rose-500/40 text-rose-700 dark:text-rose-300';
                  return `<div class="p-2.5 rounded-xl border ${cls}">${LETTERS[oIdx]}. ${renderRichText(opt)}</div>`;
                }).join('')}
              </div>
              ${q.explanation ? `
                <div class="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/50 p-3 rounded-xl">
                  <span class="font-bold">Giải thích:</span> ${renderRichText(q.explanation)}
                </div>
              ` : ''}
            </div>
          `;
        }).join('')}
      </div>
    </div>
  `;
}
