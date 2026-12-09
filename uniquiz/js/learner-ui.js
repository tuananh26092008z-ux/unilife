import {
  state,
  escapeHTML,
  formatDateTimeVN,
  formatDuration,
  getSubjectById,
  getQuestionsBySubject,
  getSubjectMasteryStats,
  getWeakOrStarredQuestions
} from './state.js';

let historyChartInstance = null;

const COLOR_STYLES = {
  indigo: 'from-indigo-500 to-violet-600',
  emerald: 'from-emerald-500 to-teal-600',
  amber: 'from-amber-500 to-orange-600',
  rose: 'from-rose-500 to-pink-600',
  sky: 'from-sky-500 to-blue-600',
  violet: 'from-violet-500 to-purple-600'
};

export function renderDashboard() {
  const container = document.getElementById('view-dashboard');
  if (!container) return;

  const visibleSubjects = state.subjects.filter(s => s.published || state.isAdmin);
  const visibleSubjectIds = new Set(visibleSubjects.map(s => s.id));
  const visibleQuestions = state.questions.filter(q => visibleSubjectIds.has(q.subjectId));

  let totalMastered = 0;
  visibleSubjects.forEach(sub => {
    totalMastered += getSubjectMasteryStats(sub.id).mastered;
  });

  const examHistory = Array.isArray(state.progress?.examHistory) ? state.progress.examHistory : [];
  const avgScore =
    examHistory.length > 0
      ? (examHistory.reduce((sum, item) => sum + (Number(item.score10) || 0), 0) / examHistory.length).toFixed(1)
      : '—';

  const weakOrStarred = getWeakOrStarredQuestions(null);
  const displayName = state.user?.displayName || state.user?.email || 'Sinh viên Phenikaa';

  container.innerHTML = `
    <div class="space-y-6 animate-fade-up">
      <!-- Greeting Hero -->
      <div class="rounded-2xl bg-gradient-to-br from-indigo-600 via-violet-600 to-purple-700 text-white p-6 sm:p-7 shadow-xl shadow-indigo-500/15 relative overflow-hidden">
        <div class="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div class="space-y-1.5">
            <div class="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-white/15 text-[11px] font-bold tracking-wide">
              <i data-lucide="graduation-cap" class="w-3.5 h-3.5"></i>
              <span>${state.isAdmin ? 'Chế độ Quản trị viên (Admin)' : 'Không gian Luyện tập Phenikaa'}</span>
            </div>
            <h2 class="text-2xl sm:text-3xl font-extrabold tracking-tight">Xin chào, ${escapeHTML(displayName)}!</h2>
            <p class="text-sm text-indigo-100 max-w-2xl">
              Chọn môn học bên dưới để xem tài liệu giáo trình, luyện tập câu hỏi trắc nghiệm nhiều lần hoặc làm đề thi thử tính giờ.
            </p>
          </div>
          ${state.isAdmin ? `
            <button onclick="uqSwitchView('admin')" class="px-4 py-2.5 rounded-xl bg-white text-indigo-700 hover:bg-indigo-50 text-xs font-extrabold flex items-center gap-2 shrink-0 shadow-md">
              <i data-lucide="shield-check" class="w-4 h-4"></i>
              <span>Mở Admin Studio</span>
            </button>
          ` : ''}
        </div>
      </div>

      <!-- KPI Cards -->
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p class="text-xs font-semibold text-slate-500 dark:text-slate-400">Môn học khả dụng</p>
          <p class="text-2xl font-extrabold mt-1">${visibleSubjects.length}</p>
          <p class="text-[11px] text-slate-400 mt-0.5">${visibleQuestions.length} câu hỏi</p>
        </div>

        <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p class="text-xs font-semibold text-slate-500 dark:text-slate-400">Câu đã thành thạo</p>
          <p class="text-2xl font-extrabold text-emerald-500 mt-1">${totalMastered}</p>
          <p class="text-[11px] text-slate-400 mt-0.5">Đúng ≥ 2 lần liên tiếp</p>
        </div>

        <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p class="text-xs font-semibold text-slate-500 dark:text-slate-400">Điểm TB thi thử</p>
          <p class="text-2xl font-extrabold text-indigo-500 mt-1">${avgScore}</p>
          <p class="text-[11px] text-slate-400 mt-0.5">${examHistory.length} lượt thi thử</p>
        </div>

        <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4">
          <p class="text-xs font-semibold text-slate-500 dark:text-slate-400">Câu cần ôn lại</p>
          <p class="text-2xl font-extrabold text-rose-500 mt-1">${weakOrStarred.length}</p>
          <p class="text-[11px] text-slate-400 mt-0.5">Hay sai hoặc gắn sao</p>
        </div>
      </div>

      <!-- Mistake Drill Quick Banner -->
      ${weakOrStarred.length > 0 ? `
        <div class="rounded-2xl bg-rose-500/10 border border-rose-500/25 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="flex items-start gap-3">
            <div class="w-10 h-10 rounded-xl bg-rose-500 text-white flex items-center justify-center shrink-0">
              <i data-lucide="flame" class="w-5 h-5"></i>
            </div>
            <div>
              <h3 class="text-sm font-extrabold text-rose-700 dark:text-rose-300">Bạn đang có ${weakOrStarred.length} câu hay sai / đã gắn sao</h3>
              <p class="text-xs text-slate-600 dark:text-slate-400 mt-0.5">Luyện riêng nhóm câu này để khắc phục lỗ hổng kiến thức trước khi thi.</p>
            </div>
          </div>
          <button onclick="uqStartMistakeDrill(null)" class="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shrink-0">
            Ôn ngay ${weakOrStarred.length} câu →
          </button>
        </div>
      ` : ''}

      <!-- Subject Library -->
      <div class="space-y-3">
        <div class="flex items-center justify-between">
          <h3 class="text-lg font-extrabold tracking-tight">Thư viện Môn học</h3>
          <button onclick="uqRefreshCloudData()" class="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold flex items-center gap-1.5">
            <i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i>
            <span>Tải mới</span>
          </button>
        </div>

        ${visibleSubjects.length === 0 ? `
          <div class="rounded-2xl bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 p-10 text-center space-y-3">
            <div class="w-12 h-12 mx-auto rounded-2xl bg-indigo-500/15 text-indigo-500 flex items-center justify-center">
              <i data-lucide="book-open" class="w-6 h-6"></i>
            </div>
            <h4 class="text-base font-extrabold">Chưa có môn học nào được công khai</h4>
            <p class="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              ${state.isAdmin
                ? 'Hãy vào Admin Studio để tạo môn học, thêm chương/tài liệu giáo trình và nạp câu hỏi trắc nghiệm rồi bật Công khai.'
                : 'Quản trị viên chưa công khai bộ đề nào. Hãy bấm "Tải mới" sau khi Admin cập nhật.'}
            </p>
            ${state.isAdmin ? `
              <button onclick="uqSwitchView('admin')" class="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold">
                Vào Admin Studio tạo môn đầu tiên
              </button>
            ` : ''}
          </div>
        ` : `
          <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            ${visibleSubjects.map(sub => {
              const stats = getSubjectMasteryStats(sub.id);
              const grad = COLOR_STYLES[sub.color] || COLOR_STYLES.indigo;
              const matCount = Array.isArray(sub.materials) ? sub.materials.length : 0;
              const chCount = Array.isArray(sub.chapters) ? sub.chapters.length : 0;
              return `
                <article onclick="uqOpenSubject('${sub.id}')" class="group cursor-pointer rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-indigo-400 dark:hover:border-indigo-500 p-5 space-y-4 transition-all hover:-translate-y-0.5 hover:shadow-lg">
                  <div class="flex items-start justify-between gap-3">
                    <div class="w-11 h-11 rounded-xl bg-gradient-to-br ${grad} text-white flex items-center justify-center font-extrabold text-sm shadow-md shrink-0">
                      ${escapeHTML((sub.code || sub.name || 'MH').slice(0, 3).toUpperCase())}
                    </div>
                    <div class="flex items-center gap-1.5">
                      ${!sub.published ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-600 dark:text-amber-400">Bản nháp</span>` : ''}
                      <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        ${stats.total} câu
                      </span>
                    </div>
                  </div>

                  <div>
                    ${sub.code ? `<p class="text-[11px] font-bold uppercase tracking-wider text-indigo-500">${escapeHTML(sub.code)}</p>` : ''}
                    <h4 class="text-base font-extrabold group-hover:text-indigo-500 transition-colors line-clamp-1">${escapeHTML(sub.name)}</h4>
                    <p class="text-xs text-slate-500 dark:text-slate-400 mt-1 line-clamp-2 min-h-[2rem]">
                      ${escapeHTML(sub.description || 'Bộ câu hỏi trắc nghiệm và tài liệu ôn tập theo giáo trình.')}
                    </p>
                  </div>

                  <div class="space-y-1.5">
                    <div class="flex items-center justify-between text-xs">
                      <span class="text-slate-500 dark:text-slate-400 font-medium">Thành thạo</span>
                      <span class="font-extrabold text-indigo-600 dark:text-indigo-400">${stats.masteryPct}% (${stats.mastered}/${stats.total})</span>
                    </div>
                    <div class="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div class="h-full rounded-full bg-gradient-to-r ${grad} transition-all" style="width:${stats.masteryPct}%"></div>
                    </div>
                  </div>

                  <div class="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                    <span>${chCount} chương · ${matCount} tài liệu</span>
                    <span class="font-bold text-indigo-600 dark:text-indigo-400 group-hover:translate-x-0.5 transition-transform">Vào ôn tập →</span>
                  </div>
                </article>
              `;
            }).join('')}
          </div>
        `}
      </div>
    </div>
  `;

  if (window.lucide) window.lucide.createIcons();
}

export function renderSubjectDetail() {
  const container = document.getElementById('view-subject');
  if (!container) return;

  const subject = getSubjectById(state.activeSubjectId);
  if (!subject) {
    container.innerHTML = '';
    return;
  }

  const allQuestions = getQuestionsBySubject(subject.id);
  const stats = getSubjectMasteryStats(subject.id);
  const weakList = getWeakOrStarredQuestions(subject.id);
  const chapters = Array.isArray(subject.chapters) ? subject.chapters : [];
  const materials = Array.isArray(subject.materials) ? subject.materials : [];
  const hasGeneralQuestions = allQuestions.some(q => !q.chapterId || q.chapterId === 'general');

  container.innerHTML = `
    <div class="space-y-6 animate-fade-up">
      <!-- Top Breadcrumb & Header -->
      <div class="flex flex-wrap items-center justify-between gap-3">
        <button onclick="uqSwitchView('dashboard')" class="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-bold flex items-center gap-2">
          <i data-lucide="arrow-left" class="w-4 h-4"></i>
          <span>Tất cả môn học</span>
        </button>

        ${state.isAdmin ? `
          <button onclick="uqOpenAdminForSubject('${subject.id}')" class="px-3.5 py-2 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-600 dark:text-indigo-400 text-xs font-bold flex items-center gap-2">
            <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
            <span>Quản lý môn này</span>
          </button>
        ` : ''}
      </div>

      <!-- Subject Hero Card -->
      <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-5">
        <div class="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div class="space-y-1">
            <div class="flex items-center gap-2 flex-wrap">
              ${subject.code ? `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">${escapeHTML(subject.code)}</span>` : ''}
              ${!subject.published ? `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-500/15 text-amber-600 dark:text-amber-400">Đang ở chế độ Nháp</span>` : ''}
            </div>
            <h2 class="text-2xl font-extrabold tracking-tight">${escapeHTML(subject.name)}</h2>
            <p class="text-sm text-slate-500 dark:text-slate-400">${escapeHTML(subject.description || 'Ôn tập trắc nghiệm bám sát giáo trình Phenikaa.')}</p>
          </div>

          <div class="grid grid-cols-3 gap-2.5 shrink-0 text-center">
            <div class="px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800">
              <p class="text-[11px] text-slate-400 font-semibold">Tổng câu</p>
              <p class="text-lg font-extrabold">${stats.total}</p>
            </div>
            <div class="px-3.5 py-2.5 rounded-xl bg-emerald-500/10">
              <p class="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold">Thành thạo</p>
              <p class="text-lg font-extrabold text-emerald-500">${stats.masteryPct}%</p>
            </div>
            <div class="px-3.5 py-2.5 rounded-xl bg-rose-500/10">
              <p class="text-[11px] text-rose-500 font-semibold">Hay sai</p>
              <p class="text-lg font-extrabold text-rose-500">${weakList.length}</p>
            </div>
          </div>
        </div>

        <!-- Practice Options & 4 Mode Launch Buttons -->
        <div class="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
          <div class="flex flex-wrap items-center gap-4 text-xs">
            <label class="flex items-center gap-2 cursor-pointer select-none font-medium">
              <input id="opt-shuffle-questions" type="checkbox" checked class="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
              <span>Trộn thứ tự câu hỏi</span>
            </label>
            <label class="flex items-center gap-2 cursor-pointer select-none font-medium">
              <input id="opt-shuffle-options" type="checkbox" checked class="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
              <span>Trộn thứ tự đáp án A/B/C/D</span>
            </label>
          </div>

          <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <button onclick="uqLaunchSubjectQuiz('${subject.id}', 'practice')" class="p-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-left space-y-1 transition-colors">
              <div class="flex items-center justify-between">
                <span class="text-sm font-extrabold">Luyện tập</span>
                <i data-lucide="play-circle" class="w-4 h-4"></i>
              </div>
              <p class="text-[11px] text-indigo-100">Chấm ngay + xem giải thích</p>
            </button>

            <button onclick="uqOpenExamSetupModal('${subject.id}')" class="p-3.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-left space-y-1 transition-colors">
              <div class="flex items-center justify-between">
                <span class="text-sm font-extrabold">Thi thử</span>
                <i data-lucide="timer" class="w-4 h-4"></i>
              </div>
              <p class="text-[11px] text-violet-100">Đếm ngược &amp; chấm điểm 10</p>
            </button>

            <button onclick="uqStartMistakeDrill('${subject.id}')" class="p-3.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-left space-y-1 transition-colors">
              <div class="flex items-center justify-between">
                <span class="text-sm font-extrabold">Trị câu sai (${weakList.length})</span>
                <i data-lucide="flame" class="w-4 h-4"></i>
              </div>
              <p class="text-[11px] text-rose-100">Làm lại câu sai &amp; gắn sao</p>
            </button>

            <button onclick="uqLaunchSubjectQuiz('${subject.id}', 'flashcard')" class="p-3.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-left space-y-1 transition-colors">
              <div class="flex items-center justify-between">
                <span class="text-sm font-extrabold">Flashcard</span>
                <i data-lucide="layers" class="w-4 h-4"></i>
              </div>
              <p class="text-[11px] text-amber-50">Lật thẻ ôn nhanh kiến thức</p>
            </button>
          </div>
        </div>
      </div>

      <!-- Sub-tabs: Chapters vs Materials -->
      <div class="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
        <button onclick="uqSetSubjectSubTab('chapters')" class="px-4 py-2 rounded-xl text-xs font-bold transition-colors ${state.subjectSubTab === 'chapters' ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800'}">
          Chương / Bộ đề (${chapters.length + (hasGeneralQuestions ? 1 : 0)})
        </button>
        <button onclick="uqSetSubjectSubTab('materials')" class="px-4 py-2 rounded-xl text-xs font-bold transition-colors ${state.subjectSubTab === 'materials' ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800'}">
          Tài liệu giáo trình (${materials.length})
        </button>
      </div>

      ${state.subjectSubTab === 'chapters' ? `
        <div class="space-y-3">
          ${chapters.length === 0 && !hasGeneralQuestions ? `
            <div class="rounded-2xl bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-xs text-slate-500">
              Môn học này chưa có câu hỏi nào.
            </div>
          ` : `
            ${chapters.map((ch, idx) => renderChapterRowHTML(subject.id, ch.id, ch.name || `Chương ${idx + 1}`)).join('')}
            ${hasGeneralQuestions ? renderChapterRowHTML(subject.id, 'general', 'Tổng hợp / Chung') : ''}
          `}
        </div>
      ` : `
        <div class="space-y-3">
          ${materials.length === 0 ? `
            <div class="rounded-2xl bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-xs text-slate-500">
              Quản trị viên chưa đăng tài liệu giáo trình nào cho môn này.
            </div>
          ` : `
            <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
              ${materials.map(mat => `
                <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 flex items-start justify-between gap-3">
                  <div class="space-y-1 min-w-0">
                    <span class="inline-block px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
                      ${escapeHTML(mat.category || 'Giáo trình')}
                    </span>
                    <h4 class="text-sm font-extrabold truncate">${escapeHTML(mat.title)}</h4>
                    ${mat.note ? `<p class="text-xs text-slate-500 dark:text-slate-400">${escapeHTML(mat.note)}</p>` : ''}
                  </div>
                  ${mat.url ? `
                    <a href="${escapeHTML(mat.url)}" target="_blank" rel="noopener noreferrer" class="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 shrink-0">
                      <span>Mở tài liệu</span>
                      <i data-lucide="external-link" class="w-3.5 h-3.5"></i>
                    </a>
                  ` : ''}
                </div>
              `).join('')}
            </div>
          `}
        </div>
      `}
    </div>
  `;

  if (window.lucide) window.lucide.createIcons();
}

function renderChapterRowHTML(subjectId, chapterId, chapterName) {
  const cStats = getSubjectMasteryStats(subjectId, chapterId);
  return `
    <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
      <div class="space-y-1.5 flex-1 min-w-0">
        <div class="flex items-center gap-2 flex-wrap">
          <h4 class="text-sm font-extrabold">${escapeHTML(chapterName)}</h4>
          <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-500">${cStats.total} câu</span>
          ${cStats.weak > 0 ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-500/15 text-rose-500">${cStats.weak} hay sai</span>` : ''}
        </div>
        <div class="flex items-center gap-3">
          <div class="flex-1 max-w-xs h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div class="h-full rounded-full bg-emerald-500" style="width:${cStats.masteryPct}%"></div>
          </div>
          <span class="text-xs font-bold text-slate-500">${cStats.masteryPct}% thành thạo</span>
        </div>
      </div>

      <div class="flex items-center gap-2 shrink-0">
        <button onclick="uqLaunchChapterQuiz('${subjectId}', '${chapterId}', 'practice')" ${cStats.total === 0 ? 'disabled' : ''} class="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-bold">
          Luyện tập
        </button>
        <button onclick="uqLaunchChapterQuiz('${subjectId}', '${chapterId}', 'flashcard')" ${cStats.total === 0 ? 'disabled' : ''} class="px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-40 text-xs font-bold">
          Flashcard
        </button>
      </div>
    </div>
  `;
}

export function renderHistory() {
  const container = document.getElementById('view-history');
  if (!container) return;

  const history = Array.isArray(state.progress?.examHistory) ? state.progress.examHistory : [];
  const filterId = state.historyFilterSubjectId || 'all';
  const filtered = filterId === 'all' ? history : history.filter(h => h.subjectId === filterId);
  const subjects = state.subjects.filter(s => s.published || state.isAdmin);

  container.innerHTML = `
    <div class="space-y-6 animate-fade-up">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 class="text-2xl font-extrabold tracking-tight">Lịch sử Thi thử &amp; Tiến bộ</h2>
          <p class="text-xs text-slate-500 dark:text-slate-400">Dữ liệu tiến độ được lưu riêng cho tài khoản của bạn.</p>
        </div>

        <select onchange="uqSetHistoryFilter(this.value)" class="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-semibold">
          <option value="all" ${filterId === 'all' ? 'selected' : ''}>Tất cả môn học</option>
          ${subjects.map(s => `<option value="${s.id}" ${filterId === s.id ? 'selected' : ''}>${escapeHTML(s.name)}</option>`).join('')}
        </select>
      </div>

      ${filtered.length === 0 ? `
        <div class="rounded-2xl bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 p-10 text-center space-y-2">
          <p class="text-sm font-bold">Chưa có lượt thi thử nào</p>
          <p class="text-xs text-slate-500">Vào một môn học và chọn chế độ "Thi thử" để ghi nhận điểm số vào biểu đồ.</p>
        </div>
      ` : `
        <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5">
          <h3 class="text-sm font-extrabold mb-3">Biểu đồ điểm số các lần thi gần đây</h3>
          <div class="h-64">
            <canvas id="history-score-chart"></canvas>
          </div>
        </div>

        <div class="space-y-2.5">
          ${filtered.map(item => `
            <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div class="space-y-1">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="text-sm font-extrabold">${escapeHTML(item.subjectName || 'Môn học')}</span>
                  <span class="px-2 py-0.5 rounded-full text-xs font-extrabold ${item.score10 >= 8 ? 'bg-emerald-500/15 text-emerald-500' : item.score10 >= 5 ? 'bg-indigo-500/15 text-indigo-500' : 'bg-rose-500/15 text-rose-500'}">
                    ${Number(item.score10).toFixed(1)} / 10
                  </span>
                </div>
                <p class="text-xs text-slate-500 dark:text-slate-400">
                  Đúng ${item.correctCount}/${item.totalCount} câu · Thời gian ${formatDuration(item.durationSec)} · ${formatDateTimeVN(item.createdAt)}
                </p>
              </div>
              <div class="flex items-center gap-2">
                ${item.subjectId ? `
                  <button onclick="uqStartMistakeDrill('${item.subjectId}')" class="px-3.5 py-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 text-xs font-bold">
                    Ôn câu hay sai môn này
                  </button>
                ` : ''}
              </div>
            </div>
          `).join('')}
        </div>
      `}
    </div>
  `;

  if (filtered.length > 0 && window.Chart) {
    const canvas = document.getElementById('history-score-chart');
    if (canvas) {
      if (historyChartInstance) {
        historyChartInstance.destroy();
        historyChartInstance = null;
      }
      const chronological = [...filtered].slice(0, 20).reverse();
      const isDark = document.documentElement.classList.contains('dark');
      historyChartInstance = new window.Chart(canvas, {
        type: 'line',
        data: {
          labels: chronological.map((it, idx) => `#${idx + 1} (${formatDateTimeVN(it.createdAt).slice(0, 5)})`),
          datasets: [
            {
              label: 'Điểm (thang 10)',
              data: chronological.map(it => Number(it.score10) || 0),
              borderColor: '#6366f1',
              backgroundColor: 'rgba(99, 102, 241, 0.15)',
              fill: true,
              tension: 0.3,
              pointRadius: 4
            }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          scales: {
            y: {
              min: 0,
              max: 10,
              grid: { color: isDark ? 'rgba(148,163,184,0.1)' : 'rgba(15,23,42,0.06)' },
              ticks: { color: isDark ? '#94a3b8' : '#475569' }
            },
            x: {
              grid: { display: false },
              ticks: { color: isDark ? '#94a3b8' : '#475569' }
            }
          },
          plugins: {
            legend: { display: false }
          }
        }
      });
    }
  }

  if (window.lucide) window.lucide.createIcons();
}
