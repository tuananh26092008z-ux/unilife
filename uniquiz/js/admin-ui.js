import { GEMINI_KEY_STORAGE } from './config.js';
import {
  state,
  escapeHTML,
  renderRichText,
  formatDateTimeVN,
  generateId,
  getSubjectById,
  getQuestionsBySubject
} from './state.js';
import {
  upsertSubject,
  deleteSubjectAndQuestions,
  upsertQuestion,
  upsertQuestionsBatch,
  deleteQuestionDoc,
  deleteQuestionsBatch,
  updateQuestionsBatch,
  updateQuestionReportStatus,
  deleteQuestionReport
} from './firebase.js';
import {
  parseBulkQuestions,
  importQuestionsFromFile,
  markDuplicateQuestions,
  parseAnswerKeyString,
  extractMcqFromPdfWithGemini,
  compressCanvasToDataUrl,
  compressImageFileToDataUrl,
  generateQuestionsWithGemini
} from './parser.js';
import {
  processPdfWithLocalEngine,
  processImageFileWithLocalEngine
} from './local-ocr-engine.js';

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

let adminHooks = {
  onToast: () => {},
  onConfirm: () => {},
  onOpenModal: () => {},
  onCloseModal: () => {},
  onDataChanged: () => {}
};

let bulkPreviewItems = [];
let aiPreviewItems = [];
const selectedQuestionIds = new Set();

export function initAdminUI(callbacks = {}) {
  adminHooks = { ...adminHooks, ...callbacks };
}

export function updateAdminReportsBadge() {
  const badge = document.getElementById('admin-reports-badge');
  if (!badge) return;
  const openCount = (state.reports || []).filter(r => r.status !== 'resolved').length;
  if (state.isAdmin && openCount > 0) {
    badge.textContent = String(openCount);
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

export function clearSelectedAdminQuestions() {
  selectedQuestionIds.clear();
  renderAdminStudio();
}

export function toggleSelectAdminQuestion(questionId) {
  if (selectedQuestionIds.has(questionId)) selectedQuestionIds.delete(questionId);
  else selectedQuestionIds.add(questionId);
  renderAdminStudio();
}

function getFilteredSubjectQuestions(sub) {
  const allQs = getQuestionsBySubject(sub.id);
  const chapterFilter = state.adminQuestionFilter.chapterId || 'all';
  const search = (state.adminQuestionFilter.search || '').trim().toLowerCase();
  return allQs.filter(q => {
    if (chapterFilter !== 'all' && q.chapterId !== chapterFilter) return false;
    if (search) {
      const hay = `${q.prompt} ${q.options.join(' ')} ${q.explanation || ''}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });
}

export function toggleSelectAllAdminQuestions(subjectId) {
  const sub = getSubjectById(subjectId);
  if (!sub) return;
  const filtered = getFilteredSubjectQuestions(sub);
  const allSelected = filtered.length > 0 && filtered.every(q => selectedQuestionIds.has(q.id));
  if (allSelected) {
    filtered.forEach(q => selectedQuestionIds.delete(q.id));
  } else {
    filtered.forEach(q => selectedQuestionIds.add(q.id));
  }
  renderAdminStudio();
}

export async function bulkMoveSelectedQuestions() {
  if (!state.isAdmin || selectedQuestionIds.size === 0) return;
  const targetChapter = document.getElementById('admin-bulk-move-chapter')?.value;
  if (!targetChapter) return;
  const ids = [...selectedQuestionIds];
  try {
    await updateQuestionsBatch(ids, { chapterId: targetChapter });
    state.questions = state.questions.map(q =>
      selectedQuestionIds.has(q.id) ? { ...q, chapterId: targetChapter } : q
    );
    selectedQuestionIds.clear();
    adminHooks.onToast(`Đã chuyển ${ids.length} câu sang chương mới!`);
    renderAdminStudio();
  } catch (err) {
    adminHooks.onToast('Lỗi chuyển chương hàng loạt: ' + err.message, 'error');
  }
}

export async function bulkChangeSelectedDifficulty() {
  if (!state.isAdmin || selectedQuestionIds.size === 0) return;
  const targetDiff = document.getElementById('admin-bulk-set-difficulty')?.value;
  if (!targetDiff) return;
  const ids = [...selectedQuestionIds];
  try {
    await updateQuestionsBatch(ids, { difficulty: targetDiff });
    state.questions = state.questions.map(q =>
      selectedQuestionIds.has(q.id) ? { ...q, difficulty: targetDiff } : q
    );
    selectedQuestionIds.clear();
    adminHooks.onToast(`Đã cập nhật độ khó cho ${ids.length} câu!`);
    renderAdminStudio();
  } catch (err) {
    adminHooks.onToast('Lỗi đổi độ khó hàng loạt: ' + err.message, 'error');
  }
}

export function bulkDeleteSelectedQuestions() {
  if (!state.isAdmin || selectedQuestionIds.size === 0) return;
  const ids = [...selectedQuestionIds];
  adminHooks.onConfirm(
    `Xóa ${ids.length} câu hỏi đã chọn?`,
    'Các câu hỏi này sẽ bị xóa vĩnh viễn khỏi ngân hàng đề trên Cloud.',
    async () => {
      try {
        await deleteQuestionsBatch(ids);
        state.questions = state.questions.filter(q => !selectedQuestionIds.has(q.id));
        selectedQuestionIds.clear();
        adminHooks.onToast(`Đã xóa ${ids.length} câu hỏi.`, 'info');
        renderAdminStudio();
      } catch (err) {
        adminHooks.onToast('Lỗi xóa hàng loạt: ' + err.message, 'error');
      }
    }
  );
}

export function setAdminTopTab(tab) {
  state.adminTopTab = tab === 'reports' ? 'reports' : 'subjects';
  renderAdminStudio();
}

export function setAdminReportFilter(filter) {
  state.adminReportFilter = filter === 'all' ? 'all' : 'open';
  renderAdminStudio();
}

export function openQuestionFromReport(subjectId, questionId) {
  if (!state.isAdmin) return;
  const qExists = state.questions.some(q => q.id === questionId);
  if (!qExists) {
    adminHooks.onToast('Câu hỏi này không còn tồn tại trong kho đề.', 'warning');
    return;
  }
  state.adminTopTab = 'subjects';
  state.adminSelectedSubjectId = subjectId;
  state.adminSubTab = 'questions';
  renderAdminStudio();
  openAdminQuestionModal(subjectId, questionId);
}

export async function toggleAdminReportStatus(reportId, nextStatus) {
  if (!state.isAdmin) return;
  try {
    await updateQuestionReportStatus(reportId, nextStatus);
    state.reports = state.reports.map(r =>
      r.id === reportId ? { ...r, status: nextStatus, resolvedAt: nextStatus === 'resolved' ? Date.now() : 0 } : r
    );
    updateAdminReportsBadge();
    adminHooks.onToast(nextStatus === 'resolved' ? 'Đã đánh dấu đã xử lý báo lỗi!' : 'Đã mở lại báo lỗi.', 'info');
    renderAdminStudio();
  } catch (err) {
    adminHooks.onToast('Lỗi cập nhật trạng thái báo lỗi: ' + err.message, 'error');
  }
}

export function deleteAdminReportItem(reportId) {
  if (!state.isAdmin) return;
  adminHooks.onConfirm('Xóa báo lỗi này?', 'Thông báo lỗi sẽ bị xóa khỏi hộp thư Admin.', async () => {
    try {
      await deleteQuestionReport(reportId);
      state.reports = state.reports.filter(r => r.id !== reportId);
      updateAdminReportsBadge();
      adminHooks.onToast('Đã xóa báo lỗi.', 'info');
      renderAdminStudio();
    } catch (err) {
      adminHooks.onToast('Lỗi xóa báo lỗi: ' + err.message, 'error');
    }
  });
}

export function renderAdminStudio() {
  const container = document.getElementById('view-admin');
  if (!container) return;

  if (!state.isAdmin) {
    container.innerHTML = `
      <div class="max-w-lg mx-auto rounded-2xl bg-white dark:bg-slate-900 border border-rose-500/30 p-8 text-center space-y-3">
        <div class="w-12 h-12 mx-auto rounded-2xl bg-rose-500/15 text-rose-500 flex items-center justify-center">
          <i data-lucide="shield-alert" class="w-6 h-6"></i>
        </div>
        <h2 class="text-lg font-extrabold">Không có quyền Admin</h2>
        <p class="text-xs text-slate-500 dark:text-slate-400">Chỉ tài khoản quản trị viên được cấu hình trong hệ thống mới có thể thêm môn học, tài liệu và câu hỏi.</p>
      </div>
    `;
    if (window.lucide) window.lucide.createIcons();
    return;
  }

  if (!state.adminSelectedSubjectId && state.subjects.length > 0) {
    state.adminSelectedSubjectId = state.subjects[0].id;
  }
  const activeSub = getSubjectById(state.adminSelectedSubjectId);
  const openReportsCount = (state.reports || []).filter(r => r.status !== 'resolved').length;
  updateAdminReportsBadge();

  container.innerHTML = `
    <div class="space-y-6 animate-fade-up">
      <!-- Admin Header -->
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 text-[11px] font-bold mb-1">
            <i data-lucide="shield-check" class="w-3.5 h-3.5"></i>
            <span>ADMIN STUDIO</span>
          </div>
          <h2 class="text-2xl font-extrabold tracking-tight">Quản trị Giáo trình &amp; Ngân hàng Đề</h2>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button onclick="uqAdminOpenSubjectModal()" class="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5">
            <i data-lucide="plus" class="w-4 h-4"></i>
            <span>Tạo môn học</span>
          </button>
          <button onclick="uqAdminExportJSON()" class="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-semibold flex items-center gap-1.5">
            <i data-lucide="download" class="w-3.5 h-3.5 text-indigo-500"></i>
            <span>Xuất JSON</span>
          </button>
          <label class="cursor-pointer px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-semibold flex items-center gap-1.5">
            <i data-lucide="upload" class="w-3.5 h-3.5 text-emerald-500"></i>
            <span>Nhập JSON</span>
            <input type="file" accept=".json" onchange="uqAdminImportJSON(event)" class="hidden" />
          </label>
        </div>
      </div>

      <!-- Top Switch: Quản lý Môn & Đề vs Hộp thư Báo lỗi -->
      <div class="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
        <button onclick="uqAdminSetTopTab('subjects')" class="px-4 py-2 rounded-xl text-xs font-bold transition-colors ${state.adminTopTab !== 'reports' ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'}">
          Quản lý Môn &amp; Đề (${state.subjects.length})
        </button>
        <button onclick="uqAdminSetTopTab('reports')" class="px-4 py-2 rounded-xl text-xs font-bold transition-colors flex items-center gap-2 ${state.adminTopTab === 'reports' ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'}">
          <i data-lucide="inbox" class="w-3.5 h-3.5"></i>
          <span>Hộp thư Báo lỗi</span>
          ${openReportsCount > 0 ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-500 text-white">${openReportsCount}</span>` : ''}
        </button>
      </div>

      ${state.adminTopTab === 'reports' ? renderAdminReportsInboxHTML() : state.subjects.length === 0 ? `
        <div class="rounded-2xl bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 p-10 text-center space-y-3">
          <p class="text-sm font-bold">Chưa có môn học nào trong cơ sở dữ liệu</p>
          <p class="text-xs text-slate-500">Bấm "Tạo môn học" để bắt đầu thêm môn của Đại học Phenikaa.</p>
          <button onclick="uqAdminOpenSubjectModal()" class="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold">+ Tạo môn học đầu tiên</button>
        </div>
      ` : `
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <!-- Subject Sidebar List -->
          <aside class="lg:col-span-4 xl:col-span-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3 space-y-1.5">
            <p class="px-2 py-1 text-[11px] font-bold uppercase tracking-wider text-slate-400">Danh sách môn (${state.subjects.length})</p>
            ${state.subjects.map(sub => {
              const isSelected = sub.id === activeSub?.id;
              const qCount = getQuestionsBySubject(sub.id).length;
              return `
                <button onclick="uqAdminSelectSubject('${sub.id}')" class="w-full text-left px-3 py-2.5 rounded-xl transition-colors flex items-center justify-between gap-2 ${isSelected ? 'bg-indigo-600 text-white' : 'hover:bg-slate-100 dark:hover:bg-slate-800'}">
                  <div class="min-w-0">
                    <p class="text-xs font-extrabold truncate">${escapeHTML(sub.name)}</p>
                    <p class="text-[11px] ${isSelected ? 'text-indigo-100' : 'text-slate-400'} truncate">
                      ${sub.code ? escapeHTML(sub.code) + ' · ' : ''}${qCount} câu
                    </p>
                  </div>
                  <span class="px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${sub.published ? (isSelected ? 'bg-white/20 text-white' : 'bg-emerald-500/15 text-emerald-500') : (isSelected ? 'bg-amber-400 text-slate-900' : 'bg-amber-500/15 text-amber-500')}">
                    ${sub.published ? 'Công khai' : 'Nháp'}
                  </span>
                </button>
              `;
            }).join('')}
          </aside>

          <!-- Selected Subject Workspace -->
          <div class="lg:col-span-8 xl:col-span-9 space-y-4">
            ${activeSub ? renderAdminSubjectPanelHTML(activeSub) : ''}
          </div>
        </div>
      `}
    </div>
  `;

  if (window.lucide) window.lucide.createIcons();
}

function renderAdminReportsInboxHTML() {
  const reports = state.reports || [];
  const filter = state.adminReportFilter || 'open';
  const openCount = reports.filter(r => r.status !== 'resolved').length;
  const filtered = filter === 'all' ? reports : reports.filter(r => r.status !== 'resolved');

  return `
    <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 class="text-base font-extrabold">Báo lỗi câu hỏi từ người tham gia</h3>
          <p class="text-xs text-slate-500 dark:text-slate-400">Xem các câu hỏi bị báo sai đáp án hoặc lỗi đề để chỉnh sửa kịp thời.</p>
        </div>
        <div class="flex items-center gap-2">
          <button onclick="uqAdminSetReportFilter('open')" class="px-3 py-1.5 rounded-xl text-xs font-bold ${filter === 'open' ? 'bg-rose-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">
            Chờ xử lý (${openCount})
          </button>
          <button onclick="uqAdminSetReportFilter('all')" class="px-3 py-1.5 rounded-xl text-xs font-bold ${filter === 'all' ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">
            Tất cả (${reports.length})
          </button>
        </div>
      </div>

      ${filtered.length === 0 ? `
        <div class="p-10 text-center text-xs text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
          ${filter === 'open' ? 'Tuyệt vời! Không có báo lỗi nào đang chờ xử lý.' : 'Chưa có báo lỗi nào được gửi.'}
        </div>
      ` : `
        <div class="space-y-3">
          ${filtered.map(rep => {
            const isResolved = rep.status === 'resolved';
            return `
              <div class="p-4 rounded-xl border ${isResolved ? 'border-slate-200 dark:border-slate-800 opacity-75 bg-slate-50/40 dark:bg-slate-950/30' : 'border-rose-500/30 bg-rose-500/5'} space-y-2.5">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold ${isResolved ? 'bg-emerald-500/15 text-emerald-500' : 'bg-rose-500/15 text-rose-500'}">
                      ${isResolved ? 'Đã xử lý' : 'Chờ xử lý'}
                    </span>
                    <span class="px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 text-[11px] font-bold">${escapeHTML(rep.subjectName || 'Môn học')}</span>
                    <span class="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-600 dark:text-amber-400 text-[11px] font-bold">${escapeHTML(rep.reason)}</span>
                  </div>
                  <span class="text-[11px] text-slate-400">${formatDateTimeVN(rep.createdAt)}</span>
                </div>

                <p class="text-xs font-bold text-slate-800 dark:text-slate-200">
                  Câu hỏi: ${escapeHTML(rep.questionPrompt || '(Không có nội dung)')}
                </p>

                ${rep.detail ? `
                  <p class="text-xs text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-2.5">
                    <span class="font-bold">Chi tiết người báo:</span> ${escapeHTML(rep.detail)}
                  </p>
                ` : ''}

                <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span class="text-[11px] text-slate-400">
                    Người gửi: ${escapeHTML(rep.reporterName || rep.reporterEmail || rep.reporterUid)}
                  </span>
                  <div class="flex flex-wrap items-center gap-1.5">
                    <button onclick="uqAdminOpenQuestionFromReport('${rep.subjectId}', '${rep.questionId}')" class="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold">
                      Sửa câu hỏi
                    </button>
                    <button onclick="uqAdminToggleReportStatus('${rep.id}', '${isResolved ? 'open' : 'resolved'}')" class="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-emerald-500/15 text-xs font-bold">
                      ${isResolved ? 'Mở lại' : 'Đánh dấu đã xong'}
                    </button>
                    <button onclick="uqAdminDeleteReport('${rep.id}')" class="px-2.5 py-1.5 rounded-lg bg-rose-500/10 text-rose-500 text-xs font-bold">
                      Xóa
                    </button>
                  </div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;
}

function renderAdminSubjectPanelHTML(sub) {
  const allQs = getQuestionsBySubject(sub.id);
  const chapters = Array.isArray(sub.chapters) ? sub.chapters : [];
  const materials = Array.isArray(sub.materials) ? sub.materials : [];
  const chapterFilter = state.adminQuestionFilter.chapterId || 'all';
  const filteredQs = getFilteredSubjectQuestions(sub);
  const chapterNameMap = new Map(chapters.map(c => [c.id, c.name]));
  const selectedInFiltered = filteredQs.filter(q => selectedQuestionIds.has(q.id)).length;
  const allFilteredSelected = filteredQs.length > 0 && selectedInFiltered === filteredQs.length;

  return `
    <!-- Subject Control Header -->
    <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div class="flex items-center gap-2 flex-wrap">
            ${sub.code ? `<span class="px-2 py-0.5 rounded-md bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 text-xs font-bold">${escapeHTML(sub.code)}</span>` : ''}
            <h3 class="text-lg font-extrabold">${escapeHTML(sub.name)}</h3>
          </div>
          <p class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">${escapeHTML(sub.description || 'Chưa có mô tả')}</p>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button onclick="uqAdminTogglePublish('${sub.id}')" class="px-3 py-2 rounded-xl text-xs font-bold ${sub.published ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'}">
            ${sub.published ? 'Đang Công khai (Bấm để ẩn)' : 'Đang Nháp (Bấm để Công khai)'}
          </button>
          <button onclick="uqAdminOpenSubjectModal('${sub.id}')" class="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold">Sửa môn</button>
          <button onclick="uqAdminDeleteSubject('${sub.id}')" class="px-3 py-2 rounded-xl bg-rose-500/10 text-rose-500 text-xs font-bold">Xóa</button>
        </div>
      </div>

      <!-- Sub-tabs -->
      <div class="flex flex-wrap gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
        <button onclick="uqAdminSetSubTab('questions')" class="px-3.5 py-2 rounded-xl text-xs font-bold ${state.adminSubTab === 'questions' ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">
          Câu hỏi (${allQs.length})
        </button>
        <button onclick="uqAdminSetSubTab('chapters')" class="px-3.5 py-2 rounded-xl text-xs font-bold ${state.adminSubTab === 'chapters' ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">
          Chương / Bộ đề (${chapters.length})
        </button>
        <button onclick="uqAdminSetSubTab('materials')" class="px-3.5 py-2 rounded-xl text-xs font-bold ${state.adminSubTab === 'materials' ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">
          Tài liệu giáo trình (${materials.length})
        </button>
      </div>
    </div>

    ${state.adminSubTab === 'questions' ? `
      <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <!-- Quick Import Actions -->
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <button onclick="uqAdminOpenQuestionModal('${sub.id}')" class="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5">
              <i data-lucide="plus" class="w-4 h-4"></i>
              <span>Thêm 1 câu</span>
            </button>
            <button onclick="uqAdminOpenBulkModal('${sub.id}')" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5">
              <i data-lucide="upload-cloud" class="w-4 h-4"></i>
              <span>Up File / Dán đề</span>
            </button>
            <button onclick="uqAdminOpenAIModal('${sub.id}')" class="px-3.5 py-2 rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 hover:opacity-95 text-white text-xs font-bold flex items-center gap-1.5">
              <i data-lucide="sparkles" class="w-4 h-4"></i>
              <span>AI tạo từ giáo trình</span>
            </button>
          </div>
          <span class="text-xs text-slate-400">Hiển thị ${filteredQs.length}/${allQs.length} câu</span>
        </div>

        <!-- Filters -->
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div class="relative">
            <input
              type="search"
              name="uq-admin-question-search"
              autocomplete="off"
              autocorrect="off"
              autocapitalize="off"
              spellcheck="false"
              data-lpignore="true"
              value="${escapeHTML(state.adminQuestionFilter.search)}"
              oninput="uqAdminSetQuestionSearch(this.value)"
              placeholder="Tìm nội dung câu hỏi hoặc đáp án..."
              class="w-full px-3.5 py-2 pr-8 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            ${state.adminQuestionFilter.search ? `
              <button type="button" onclick="uqAdminSetQuestionSearch('')" title="Xóa từ khóa tìm kiếm" class="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200">
                <i data-lucide="x" class="w-3.5 h-3.5"></i>
              </button>
            ` : ''}
          </div>
          <select onchange="uqAdminSetQuestionChapter(this.value)" class="px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs">
            <option value="all" ${chapterFilter === 'all' ? 'selected' : ''}>Tất cả chương</option>
            ${chapters.map(c => `<option value="${c.id}" ${chapterFilter === c.id ? 'selected' : ''}>${escapeHTML(c.name)}</option>`).join('')}
            <option value="general" ${chapterFilter === 'general' ? 'selected' : ''}>Tổng hợp / Chung</option>
          </select>
        </div>

        <!-- Bulk Selection & Action Toolbar -->
        ${filteredQs.length > 0 ? `
          <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-slate-100/80 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60">
            <label class="flex items-center gap-2 text-xs font-bold cursor-pointer select-none">
              <input type="checkbox" ${allFilteredSelected ? 'checked' : ''} onchange="uqAdminToggleSelectAll('${sub.id}')" class="rounded text-indigo-600" />
              <span>Chọn tất cả (${filteredQs.length})</span>
            </label>

            ${selectedQuestionIds.size > 0 ? `
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="px-2 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-extrabold">Đã chọn ${selectedQuestionIds.size}</span>
                <select id="admin-bulk-move-chapter" class="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold">
                  ${chapters.map(c => `<option value="${c.id}">${escapeHTML(c.name)}</option>`).join('')}
                  <option value="general">Tổng hợp / Chung</option>
                </select>
                <button type="button" onclick="uqAdminBulkMoveChapter()" class="px-2.5 py-1.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-600 dark:text-indigo-400 text-[11px] font-bold">Chuyển chương</button>

                <select id="admin-bulk-set-difficulty" class="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold">
                  <option value="easy">Dễ</option>
                  <option value="medium" selected>Trung bình</option>
                  <option value="hard">Khó</option>
                </select>
                <button type="button" onclick="uqAdminBulkSetDifficulty()" class="px-2.5 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-600 dark:text-amber-400 text-[11px] font-bold">Đổi độ khó</button>

                <button type="button" onclick="uqAdminBulkDelete()" class="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold">Xóa ${selectedQuestionIds.size} câu</button>
                <button type="button" onclick="uqAdminClearSelection()" class="px-2 py-1.5 rounded-lg text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 text-[11px] font-semibold">Bỏ chọn</button>
              </div>
            ` : `<span class="text-[11px] text-slate-400">Tick câu hỏi để chuyển chương, đổi độ khó hoặc xóa hàng loạt</span>`}
          </div>
        ` : ''}

        <!-- Question List -->
        <div class="space-y-3">
          ${filteredQs.length === 0 ? `
            <div class="p-8 text-center text-xs text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
              Chưa có câu hỏi nào khớp bộ lọc.
            </div>
          ` : filteredQs.map((q, idx) => {
            const chName = chapterNameMap.get(q.chapterId) || 'Tổng hợp';
            const isChecked = selectedQuestionIds.has(q.id);
            const diffBadge = q.difficulty === 'easy'
              ? { text: 'Dễ', cls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' }
              : q.difficulty === 'hard'
                ? { text: 'Khó', cls: 'bg-rose-500/10 text-rose-500' }
                : { text: 'Trung bình', cls: 'bg-slate-200/70 dark:bg-slate-800 text-slate-500' };
            return `
              <div class="p-4 rounded-xl bg-slate-50/70 dark:bg-slate-950/50 border ${isChecked ? 'border-indigo-500 ring-1 ring-indigo-500/40' : 'border-slate-200 dark:border-slate-800'} space-y-2.5">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex items-center gap-2 flex-wrap">
                    <input type="checkbox" ${isChecked ? 'checked' : ''} onchange="uqAdminToggleSelectQuestion('${q.id}')" class="rounded text-indigo-600" title="Chọn câu hỏi này" />
                    <span class="text-xs font-extrabold text-indigo-500">#${idx + 1}</span>
                    <span class="px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 text-[11px] font-semibold">${escapeHTML(chName)}</span>
                    <span class="px-2 py-0.5 rounded-md ${diffBadge.cls} text-[11px] font-semibold">${diffBadge.text}</span>
                    <span class="px-2 py-0.5 rounded-md bg-slate-200/70 dark:bg-slate-800 text-[11px] font-semibold">${q.type === 'multiple' ? 'Nhiều đáp án' : '1 đáp án'}</span>
                  </div>
                  <div class="flex items-center gap-1.5">
                    <button onclick="uqAdminOpenQuestionModal('${sub.id}', '${q.id}')" class="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 hover:bg-indigo-500/15 text-xs font-semibold">Sửa</button>
                    <button onclick="uqAdminDeleteQuestion('${q.id}')" class="px-2.5 py-1 rounded-lg bg-rose-500/10 text-rose-500 text-xs font-semibold">Xóa</button>
                  </div>
                </div>
                <div class="text-sm font-semibold">${renderRichText(q.prompt)}</div>
                ${q.imageUrl ? `
                  <div class="rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2 inline-block">
                    <img src="${escapeHTML(q.imageUrl)}" alt="Hình minh họa" class="max-h-40 rounded-lg object-contain" />
                  </div>
                ` : ''}
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs">
                  ${q.options.map((opt, oIdx) => {
                    const isCor = q.correctIndices.includes(oIdx);
                    return `
                      <div class="px-2.5 py-1.5 rounded-lg border ${isCor ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-700 dark:text-emerald-300 font-bold' : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'}">
                        ${LETTERS[oIdx]}. ${escapeHTML(opt)}
                      </div>
                    `;
                  }).join('')}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    ` : state.adminSubTab === 'chapters' ? `
      <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <form onsubmit="uqAdminAddChapter(event, '${sub.id}')" class="flex flex-col sm:flex-row gap-2">
          <input id="admin-new-chapter-name" type="text" required placeholder="Tên chương mới (vd: Chương 1: Tổng quan về mạng máy tính)..." class="flex-1 px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs" />
          <button type="submit" class="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shrink-0">+ Thêm chương</button>
        </form>

        <div class="space-y-2">
          ${chapters.length === 0 ? `
            <p class="text-xs text-slate-400 text-center py-6">Chưa có chương nào. Bạn có thể tạo các chương để sắp xếp câu hỏi khoa học hơn.</p>
          ` : chapters.map((ch, idx) => {
            const count = allQs.filter(q => q.chapterId === ch.id).length;
            return `
              <div class="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 flex items-center justify-between gap-3">
                <div>
                  <p class="text-sm font-bold">${idx + 1}. ${escapeHTML(ch.name)}</p>
                  <p class="text-[11px] text-slate-400">${count} câu hỏi</p>
                </div>
                <button onclick="uqAdminDeleteChapter('${sub.id}', '${ch.id}')" class="px-3 py-1.5 rounded-lg bg-rose-500/10 text-rose-500 text-xs font-bold">Xóa chương</button>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    ` : `
      <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <div class="flex items-center justify-between">
          <p class="text-xs text-slate-500">Đăng link PDF, Google Drive, Slide hoặc Repo GitHub của môn học để bạn bè xem ôn tập.</p>
          <button onclick="uqAdminOpenMaterialModal('${sub.id}')" class="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shrink-0">+ Thêm tài liệu</button>
        </div>

        <div class="space-y-2.5">
          ${materials.length === 0 ? `
            <p class="text-xs text-slate-400 text-center py-6">Chưa có tài liệu nào cho môn này.</p>
          ` : materials.map(mat => `
            <div class="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div class="min-w-0 space-y-0.5">
                <span class="text-[10px] font-bold uppercase text-indigo-500">${escapeHTML(mat.category || 'Giáo trình')}</span>
                <p class="text-sm font-bold truncate">${escapeHTML(mat.title)}</p>
                <p class="text-[11px] text-slate-400 truncate">${escapeHTML(mat.url || '')}</p>
              </div>
              <div class="flex items-center gap-2 shrink-0">
                <button onclick="uqAdminOpenMaterialModal('${sub.id}', '${mat.id}')" class="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-800 text-xs font-semibold">Sửa</button>
                <button onclick="uqAdminDeleteMaterial('${sub.id}', '${mat.id}')" class="px-2.5 py-1.5 rounded-lg bg-rose-500/10 text-rose-500 text-xs font-semibold">Xóa</button>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `}
  `;
}

/* ==================== ADMIN ACTIONS & MODALS ==================== */

export function openAdminSubjectModal(subjectId = null) {
  const sub = subjectId ? getSubjectById(subjectId) : null;
  document.getElementById('admin-sub-id').value = sub?.id || '';
  document.getElementById('admin-sub-code').value = sub?.code || '';
  document.getElementById('admin-sub-name').value = sub?.name || '';
  document.getElementById('admin-sub-desc').value = sub?.description || '';
  document.getElementById('admin-sub-color').value = sub?.color || 'indigo';
  document.getElementById('admin-sub-published').checked = Boolean(sub?.published);
  document.getElementById('modal-admin-subject-title').textContent = sub ? 'Chỉnh sửa môn học' : 'Tạo môn học mới';
  adminHooks.onOpenModal('modal-admin-subject');
}

export async function saveAdminSubjectForm(e) {
  e.preventDefault();
  if (!state.isAdmin) return;

  const id = document.getElementById('admin-sub-id').value.trim();
  const existing = id ? getSubjectById(id) : null;
  const name = document.getElementById('admin-sub-name').value.trim();
  if (!name) return;

  const subjectObj = {
    id: id || generateId('sub'),
    code: document.getElementById('admin-sub-code').value.trim(),
    name,
    description: document.getElementById('admin-sub-desc').value.trim(),
    color: document.getElementById('admin-sub-color').value,
    published: document.getElementById('admin-sub-published').checked,
    chapters: existing?.chapters || [{ id: generateId('ch'), name: 'Chương 1: Tổng quan' }],
    materials: existing?.materials || [],
    order: existing?.order || state.subjects.length + 1,
    createdAt: existing?.createdAt || Date.now()
  };

  try {
    const saved = await upsertSubject(subjectObj);
    const idx = state.subjects.findIndex(s => s.id === saved.id);
    if (idx >= 0) state.subjects[idx] = saved;
    else state.subjects.push(saved);
    state.adminSelectedSubjectId = saved.id;
    adminHooks.onCloseModal('modal-admin-subject');
    adminHooks.onToast(id ? 'Đã cập nhật môn học!' : 'Đã tạo môn học mới!');
    adminHooks.onDataChanged();
  } catch (err) {
    adminHooks.onToast('Lỗi lưu môn học: ' + err.message, 'error');
  }
}

export async function togglePublishSubject(subjectId) {
  if (!state.isAdmin) return;
  const sub = getSubjectById(subjectId);
  if (!sub) return;
  try {
    const updated = await upsertSubject({ ...sub, published: !sub.published });
    const idx = state.subjects.findIndex(s => s.id === updated.id);
    if (idx >= 0) state.subjects[idx] = updated;
    adminHooks.onToast(updated.published ? 'Đã công khai môn học cho mọi người!' : 'Đã chuyển môn học về Nháp.');
    adminHooks.onDataChanged();
  } catch (err) {
    adminHooks.onToast('Lỗi cập nhật: ' + err.message, 'error');
  }
}

export function deleteAdminSubject(subjectId) {
  if (!state.isAdmin) return;
  const sub = getSubjectById(subjectId);
  if (!sub) return;
  adminHooks.onConfirm(
    `Xóa môn "${sub.name}"?`,
    'Toàn bộ chương, tài liệu và câu hỏi thuộc môn này sẽ bị xóa vĩnh viễn.',
    async () => {
      try {
        await deleteSubjectAndQuestions(subjectId);
        state.subjects = state.subjects.filter(s => s.id !== subjectId);
        state.questions = state.questions.filter(q => q.subjectId !== subjectId);
        state.adminSelectedSubjectId = state.subjects[0]?.id || null;
        adminHooks.onToast('Đã xóa môn học và các câu hỏi liên quan.', 'info');
        adminHooks.onDataChanged();
      } catch (err) {
        adminHooks.onToast('Lỗi xóa môn học: ' + err.message, 'error');
      }
    }
  );
}

export async function addAdminChapter(e, subjectId) {
  e.preventDefault();
  if (!state.isAdmin) return;
  const input = document.getElementById('admin-new-chapter-name');
  const name = input?.value.trim();
  const sub = getSubjectById(subjectId);
  if (!name || !sub) return;

  const chapters = [...(sub.chapters || []), { id: generateId('ch'), name }];
  try {
    const saved = await upsertSubject({ ...sub, chapters });
    const idx = state.subjects.findIndex(s => s.id === saved.id);
    if (idx >= 0) state.subjects[idx] = saved;
    input.value = '';
    adminHooks.onToast('Đã thêm chương mới!');
    adminHooks.onDataChanged();
  } catch (err) {
    adminHooks.onToast('Lỗi thêm chương: ' + err.message, 'error');
  }
}

export function deleteAdminChapter(subjectId, chapterId) {
  if (!state.isAdmin) return;
  const sub = getSubjectById(subjectId);
  if (!sub) return;
  adminHooks.onConfirm(
    'Xóa chương này?',
    'Các câu hỏi thuộc chương sẽ giữ lại trong mục Tổng hợp để không bị mất dữ liệu.',
    async () => {
      try {
        const chapters = (sub.chapters || []).filter(c => c.id !== chapterId);
        const saved = await upsertSubject({ ...sub, chapters });
        const idx = state.subjects.findIndex(s => s.id === saved.id);
        if (idx >= 0) state.subjects[idx] = saved;
        adminHooks.onToast('Đã xóa chương.', 'info');
        adminHooks.onDataChanged();
      } catch (err) {
        adminHooks.onToast('Lỗi xóa chương: ' + err.message, 'error');
      }
    }
  );
}

/* ----- Materials ----- */
export function openAdminMaterialModal(subjectId, materialId = null) {
  const sub = getSubjectById(subjectId);
  if (!sub) return;
  const mat = materialId ? (sub.materials || []).find(m => m.id === materialId) : null;
  document.getElementById('admin-mat-subject-id').value = subjectId;
  document.getElementById('admin-mat-id').value = mat?.id || '';
  document.getElementById('admin-mat-title').value = mat?.title || '';
  document.getElementById('admin-mat-category').value = mat?.category || 'Giáo trình / Slide';
  document.getElementById('admin-mat-url').value = mat?.url || '';
  document.getElementById('admin-mat-note').value = mat?.note || '';
  adminHooks.onOpenModal('modal-admin-material');
}

export async function saveAdminMaterialForm(e) {
  e.preventDefault();
  if (!state.isAdmin) return;
  const subjectId = document.getElementById('admin-mat-subject-id').value;
  const matId = document.getElementById('admin-mat-id').value.trim();
  const sub = getSubjectById(subjectId);
  if (!sub) return;

  const entry = {
    id: matId || generateId('mat'),
    title: document.getElementById('admin-mat-title').value.trim(),
    category: document.getElementById('admin-mat-category').value,
    url: document.getElementById('admin-mat-url').value.trim(),
    note: document.getElementById('admin-mat-note').value.trim()
  };

  const materials = [...(sub.materials || [])];
  const idx = materials.findIndex(m => m.id === entry.id);
  if (idx >= 0) materials[idx] = entry;
  else materials.push(entry);

  try {
    const saved = await upsertSubject({ ...sub, materials });
    const sIdx = state.subjects.findIndex(s => s.id === saved.id);
    if (sIdx >= 0) state.subjects[sIdx] = saved;
    adminHooks.onCloseModal('modal-admin-material');
    adminHooks.onToast('Đã lưu tài liệu!');
    adminHooks.onDataChanged();
  } catch (err) {
    adminHooks.onToast('Lỗi lưu tài liệu: ' + err.message, 'error');
  }
}

export function deleteAdminMaterial(subjectId, matId) {
  if (!state.isAdmin) return;
  const sub = getSubjectById(subjectId);
  if (!sub) return;
  adminHooks.onConfirm('Xóa tài liệu này?', 'Tài liệu sẽ bị gỡ khỏi môn học.', async () => {
    try {
      const materials = (sub.materials || []).filter(m => m.id !== matId);
      const saved = await upsertSubject({ ...sub, materials });
      const idx = state.subjects.findIndex(s => s.id === saved.id);
      if (idx >= 0) state.subjects[idx] = saved;
      adminHooks.onToast('Đã xóa tài liệu.', 'info');
      adminHooks.onDataChanged();
    } catch (err) {
      adminHooks.onToast('Lỗi xóa tài liệu: ' + err.message, 'error');
    }
  });
}

/* ----- Single Question Modal ----- */
function populateChapterSelect(selectId, subjectId, selectedChapterId = null) {
  const select = document.getElementById(selectId);
  if (!select) return;
  const sub = getSubjectById(subjectId);
  const chapters = sub?.chapters || [];
  select.innerHTML = [
    ...chapters.map(c => `<option value="${c.id}">${escapeHTML(c.name)}</option>`),
    `<option value="general">Tổng hợp / Chung</option>`
  ].join('');
  if (selectedChapterId) {
    select.value = selectedChapterId;
  }
}

function renderQuestionOptionInputs(options = ['', '', '', ''], correctIndices = [0], isMultiple = false) {
  const box = document.getElementById('admin-q-options-list');
  if (!box) return;
  box.innerHTML = options
    .map((opt, idx) => {
      const checked = correctIndices.includes(idx) ? 'checked' : '';
      return `
        <div class="admin-opt-row flex items-center gap-2">
          <input type="${isMultiple ? 'checkbox' : 'radio'}" name="admin-q-correct" value="${idx}" ${checked} class="w-4 h-4 text-emerald-600 focus:ring-emerald-500 shrink-0" title="Đáp án đúng" />
          <span class="w-6 text-xs font-extrabold text-slate-500 shrink-0">${LETTERS[idx]}.</span>
          <input type="text" value="${escapeHTML(opt)}" placeholder="Nội dung đáp án ${LETTERS[idx]}..." class="admin-opt-input flex-1 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs" />
          ${options.length > 2 ? `
            <button type="button" onclick="uqAdminRemoveOptionRow(${idx})" class="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10" title="Xóa lựa chọn">
              <i data-lucide="x" class="w-3.5 h-3.5"></i>
            </button>
          ` : ''}
        </div>
      `;
    })
    .join('');
  if (window.lucide) window.lucide.createIcons();
}

function collectCurrentOptionInputs() {
  const rows = [...document.querySelectorAll('#admin-q-options-list .admin-opt-row')];
  const options = [];
  const correctIndices = [];
  rows.forEach((row, idx) => {
    const val = row.querySelector('.admin-opt-input')?.value ?? '';
    const checked = row.querySelector('input[name="admin-q-correct"]')?.checked;
    options.push(val);
    if (checked) correctIndices.push(idx);
  });
  return { options, correctIndices };
}

export function openAdminQuestionModal(subjectId, questionId = null) {
  const q = questionId ? state.questions.find(item => item.id === questionId) : null;
  document.getElementById('admin-q-id').value = q?.id || '';
  document.getElementById('admin-q-subject-id').value = subjectId;
  populateChapterSelect('admin-q-chapter-id', subjectId, q?.chapterId || null);

  const isMulti = q?.type === 'multiple';
  document.getElementById('admin-q-type').value = isMulti ? 'multiple' : 'single';
  document.getElementById('admin-q-difficulty').value = q?.difficulty || 'medium';
  document.getElementById('admin-q-prompt').value = q?.prompt || '';
  document.getElementById('admin-q-image').value = q?.imageUrl || '';
  document.getElementById('admin-q-explanation').value = q?.explanation || '';
  document.getElementById('modal-admin-q-title').textContent = q ? 'Chỉnh sửa câu hỏi' : 'Thêm câu hỏi mới';

  renderQuestionOptionInputs(
    q?.options?.length >= 2 ? q.options : ['', '', '', ''],
    q?.correctIndices?.length ? q.correctIndices : [0],
    isMulti
  );
  updateQuestionLivePreview();
  updateAdminQuestionImagePreview();
  adminHooks.onOpenModal('modal-admin-question');
}

export function updateAdminQuestionImagePreview() {
  const input = document.getElementById('admin-q-image');
  const box = document.getElementById('admin-q-image-preview');
  if (!input || !box) return;
  const val = input.value.trim();
  if (!val) {
    box.innerHTML = '';
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = `<img src="${escapeHTML(val)}" alt="Xem trước ảnh câu hỏi" class="max-h-44 mx-auto rounded-lg object-contain" />`;
}

export function clearAdminQuestionImage() {
  const input = document.getElementById('admin-q-image');
  const fileEl = document.getElementById('admin-q-image-file');
  if (input) input.value = '';
  if (fileEl) fileEl.value = '';
  updateAdminQuestionImagePreview();
}

export async function handleAdminQuestionImageFile(e) {
  const file = e.target?.files?.[0];
  if (!file) return;
  try {
    const dataUrl = await compressImageFileToDataUrl(file, 760);
    const input = document.getElementById('admin-q-image');
    if (input) input.value = dataUrl;
    updateAdminQuestionImagePreview();
    adminHooks.onToast('Đã nén & gắn ảnh vào câu hỏi!');
  } catch (err) {
    adminHooks.onToast(err.message, 'error');
  }
  e.target.value = '';
}

export async function handleAdminModalImagePaste(e) {
  const modal = document.getElementById('modal-admin-question');
  if (!modal || modal.classList.contains('hidden')) return;
  const items = [...(e.clipboardData?.items || [])];
  const imgItem = items.find(it => it.type && it.type.startsWith('image/'));
  if (!imgItem) return;
  const file = imgItem.getAsFile();
  if (!file) return;
  e.preventDefault();
  try {
    const dataUrl = await compressImageFileToDataUrl(file, 760);
    const input = document.getElementById('admin-q-image');
    if (input) input.value = dataUrl;
    updateAdminQuestionImagePreview();
    adminHooks.onToast('Đã dán ảnh từ clipboard vào câu hỏi!');
  } catch (err) {
    adminHooks.onToast('Lỗi dán ảnh: ' + err.message, 'error');
  }
}

export function onAdminQuestionTypeChange() {
  const isMulti = document.getElementById('admin-q-type').value === 'multiple';
  const { options, correctIndices } = collectCurrentOptionInputs();
  const normalized = correctIndices.length > 0 ? (isMulti ? correctIndices : [correctIndices[0]]) : [0];
  renderQuestionOptionInputs(options, normalized, isMulti);
}

export function addAdminOptionRow() {
  const isMulti = document.getElementById('admin-q-type').value === 'multiple';
  const { options, correctIndices } = collectCurrentOptionInputs();
  if (options.length >= 6) {
    adminHooks.onToast('Tối đa 6 lựa chọn (A–F).', 'warning');
    return;
  }
  options.push('');
  renderQuestionOptionInputs(options, correctIndices.length ? correctIndices : [0], isMulti);
}

export function removeAdminOptionRow(removeIdx) {
  const isMulti = document.getElementById('admin-q-type').value === 'multiple';
  const { options, correctIndices } = collectCurrentOptionInputs();
  if (options.length <= 2) return;
  const nextOpts = options.filter((_, idx) => idx !== removeIdx);
  const nextCor = correctIndices
    .filter(i => i !== removeIdx)
    .map(i => (i > removeIdx ? i - 1 : i));
  renderQuestionOptionInputs(nextOpts, nextCor.length ? nextCor : [0], isMulti);
}

export function updateQuestionLivePreview() {
  const preview = document.getElementById('admin-q-preview');
  const prompt = document.getElementById('admin-q-prompt')?.value || '';
  if (!preview) return;
  preview.innerHTML = prompt.trim()
    ? renderRichText(prompt)
    : '<span class="text-slate-400 italic">Xem trước nội dung câu hỏi (hỗ trợ ```code``` và Toán $x^2$)...</span>';
}

export async function saveAdminQuestionForm(e) {
  e.preventDefault();
  if (!state.isAdmin) return;

  const id = document.getElementById('admin-q-id').value.trim();
  const existing = id ? state.questions.find(item => item.id === id) : null;
  const subjectId = document.getElementById('admin-q-subject-id').value;
  const chapterId = document.getElementById('admin-q-chapter-id').value;
  const type = document.getElementById('admin-q-type').value;
  const difficulty = document.getElementById('admin-q-difficulty').value;
  const prompt = document.getElementById('admin-q-prompt').value.trim();
  const imageUrl = document.getElementById('admin-q-image').value.trim();
  const explanation = document.getElementById('admin-q-explanation').value.trim();

  const { options, correctIndices } = collectCurrentOptionInputs();
  const cleanOptions = options.map(o => o.trim());
  if (!prompt || cleanOptions.some(o => !o)) {
    adminHooks.onToast('Vui lòng nhập đầy đủ nội dung câu hỏi và các đáp án.', 'warning');
    return;
  }
  if (correctIndices.length === 0) {
    adminHooks.onToast('Hãy tick chọn ít nhất 1 đáp án đúng.', 'warning');
    return;
  }

  try {
    const saved = await upsertQuestion({
      id: id || generateId('q'),
      subjectId,
      chapterId,
      type: correctIndices.length > 1 || type === 'multiple' ? 'multiple' : 'single',
      prompt,
      imageUrl,
      options: cleanOptions,
      correctIndices,
      explanation,
      difficulty,
      createdAt: existing?.createdAt || Date.now()
    });
    const idx = state.questions.findIndex(item => item.id === saved.id);
    if (idx >= 0) state.questions[idx] = saved;
    else state.questions.push(saved);

    adminHooks.onCloseModal('modal-admin-question');
    adminHooks.onToast(id ? 'Đã cập nhật câu hỏi!' : 'Đã thêm câu hỏi mới!');
    adminHooks.onDataChanged();
  } catch (err) {
    adminHooks.onToast('Lỗi lưu câu hỏi: ' + err.message, 'error');
  }
}

export function deleteAdminQuestion(questionId) {
  if (!state.isAdmin) return;
  adminHooks.onConfirm('Xóa câu hỏi này?', 'Câu hỏi sẽ bị xóa khỏi ngân hàng đề trên Cloud.', async () => {
    try {
      await deleteQuestionDoc(questionId);
      state.questions = state.questions.filter(q => q.id !== questionId);
      adminHooks.onToast('Đã xóa câu hỏi.', 'info');
      adminHooks.onDataChanged();
    } catch (err) {
      adminHooks.onToast('Lỗi xóa câu hỏi: ' + err.message, 'error');
    }
  });
}

/* ----- File Upload & Bulk Paste ----- */
let bulkWarnings = [];
let bulkSkippedEssayCount = 0;
let lastUploadedPdfFile = null;
let lastUploadedVisualFile = null;

function applyBulkParsedResult(questions, warnings, subjectId, skippedEssayCount = 0) {
  const existingQs = getQuestionsBySubject(subjectId);
  const skipDups = document.getElementById('admin-bulk-skip-dups')?.checked ?? true;
  const marked = markDuplicateQuestions(questions, existingQs);

  bulkPreviewItems = marked.map(q => ({
    ...q,
    includeInSave: !(skipDups && q.isDuplicate)
  }));
  bulkWarnings = warnings || [];
  bulkSkippedEssayCount = Number(skippedEssayCount) || 0;
  renderBulkPreviewUI();
}

function renderBulkPreviewUI() {
  const box = document.getElementById('admin-bulk-preview');
  const saveBtn = document.getElementById('admin-bulk-save-btn');
  if (!box || !saveBtn) return;

  const selectedCount = bulkPreviewItems.filter(q => q.includeInSave).length;
  const missingCount = bulkPreviewItems.filter(q => q.needsAnswer).length;
  const dupCount = bulkPreviewItems.filter(q => q.isDuplicate).length;
  const imageCount = bulkPreviewItems.filter(q => Boolean(q.imageUrl)).length;

  saveBtn.disabled = selectedCount === 0;
  saveBtn.textContent = `Lưu ${selectedCount} câu lên Cloud`;

  if (bulkPreviewItems.length === 0 && bulkWarnings.length === 0 && bulkSkippedEssayCount === 0) {
    box.innerHTML = '';
    return;
  }

  box.innerHTML = `
    ${bulkWarnings.length > 0 ? `
      <div class="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-700 dark:text-amber-300 space-y-1 max-h-28 overflow-y-auto">
        <p class="font-bold">Lưu ý khi tách đề (${bulkWarnings.length}):</p>
        ${bulkWarnings.slice(0, 8).map(w => `<p>• ${escapeHTML(w)}</p>`).join('')}
        ${bulkWarnings.length > 8 ? `<p class="italic">...và ${bulkWarnings.length - 8} lưu ý khác.</p>` : ''}
      </div>
    ` : ''}

    ${bulkPreviewItems.length === 0 ? `
      <p class="text-xs text-rose-500 font-semibold">Không tách được câu trắc nghiệm nào${bulkSkippedEssayCount > 0 ? ` (đã bỏ qua ${bulkSkippedEssayCount} câu tự luận)` : ''}. Hãy thử tải file mẫu để xem định dạng chuẩn.</p>
    ` : `
      <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800/80 text-xs">
        <div class="flex flex-wrap items-center gap-3 font-bold">
          <span class="text-emerald-600 dark:text-emerald-400">Trắc nghiệm: ${bulkPreviewItems.length} câu</span>
          ${imageCount > 0 ? `<span class="text-sky-600 dark:text-sky-400">Đã cắt ảnh: ${imageCount}</span>` : ''}
          ${bulkSkippedEssayCount > 0 ? `<span class="text-indigo-500">Đã bỏ Tự luận: ${bulkSkippedEssayCount}</span>` : ''}
          ${missingCount > 0 ? `<span class="text-amber-600 dark:text-amber-400">Cần chọn đáp án: ${missingCount}</span>` : ''}
          ${dupCount > 0 ? `<span class="text-slate-500">Trùng lặp: ${dupCount}</span>` : ''}
        </div>
        <span class="text-[11px] text-slate-400">Bấm vào chữ A/B/C/D để sửa nhanh đáp án</span>
      </div>

      <!-- Áp dụng nhanh bảng đáp án nếu file đề PDF/Word chưa đánh dấu đáp án -->
      <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 p-2.5 rounded-xl bg-indigo-500/5 border border-indigo-500/20">
        <input id="admin-bulk-quick-key" type="text" placeholder="Áp dụng nhanh bảng đáp án (vd: 1C 2A 3B... hoặc C A B D)" class="flex-1 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono" />
        <button type="button" onclick="uqAdminBulkApplyQuickKey()" class="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shrink-0">
          Áp dụng đáp án
        </button>
      </div>

      <div class="space-y-2 max-h-64 overflow-y-auto pr-1">
        ${bulkPreviewItems.map((q, qIdx) => `
          <div class="p-3 rounded-xl border ${q.needsAnswer ? 'border-amber-500/50 bg-amber-500/5' : q.isDuplicate ? 'border-slate-200 dark:border-slate-800 opacity-75 bg-slate-50 dark:bg-slate-900' : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60'} text-xs space-y-2">
            <div class="flex items-start gap-2.5">
              <input type="checkbox" ${q.includeInSave ? 'checked' : ''} onchange="uqAdminBulkToggleInclude(${qIdx})" class="mt-0.5 rounded text-indigo-600 shrink-0" title="Chọn lưu câu này" />
              <div class="flex-1 min-w-0 space-y-1.5">
                <div class="flex items-center justify-between gap-2 flex-wrap">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="font-extrabold text-indigo-500">${q.sourceNumber ? `Câu ${q.sourceNumber}` : `#${qIdx + 1}`}</span>
                    ${q.needsAnswer ? `<span class="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-600 dark:text-amber-400 text-[10px] font-bold">Chưa rõ đáp án — bấm chọn bên dưới</span>` : ''}
                    ${q.imageUrl ? `<span class="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[10px] font-bold">Đã gắn hình ảnh</span>` : q.hasFigureRef ? `<span class="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-600 dark:text-sky-400 text-[10px] font-bold">Có nhắc tới Hình ảnh</span>` : ''}
                    ${q.isDuplicate ? `<span class="px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 text-[10px] font-bold">Trùng lặp</span>` : ''}
                  </div>
                  <div class="flex items-center gap-1">
                    ${lastUploadedPdfFile ? `
                      <button type="button" onclick="uqAdminBulkOpenCropModal(${qIdx})" class="px-2 py-0.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 text-sky-600 dark:text-sky-400 text-[10px] font-bold">
                        ${q.imageUrl ? 'Cắt lại từ PDF' : '+ Cắt hình từ PDF'}
                      </button>
                    ` : ''}
                    <button type="button" onclick="uqAdminBulkUploadItemImage(${qIdx})" class="px-2 py-0.5 rounded-lg bg-slate-200/80 dark:bg-slate-700 hover:bg-indigo-500/20 text-[10px] font-bold">
                      ${q.imageUrl ? 'Đổi ảnh' : '+ Tải ảnh'}
                    </button>
                    ${q.imageUrl ? `
                      <button type="button" onclick="uqAdminBulkRemoveItemImage(${qIdx})" class="px-2 py-0.5 rounded-lg bg-rose-500/10 text-rose-500 text-[10px] font-bold">
                        Xóa ảnh
                      </button>
                    ` : ''}
                  </div>
                </div>
                <p class="font-bold leading-snug">${escapeHTML(q.prompt.slice(0, 180))}${q.prompt.length > 180 ? '...' : ''}</p>
                ${q.imageUrl ? `
                  <div class="rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1.5 inline-block">
                    <img src="${escapeHTML(q.imageUrl)}" alt="Hình cắt từ PDF" class="max-h-36 rounded object-contain" />
                  </div>
                ` : ''}
                <div class="flex flex-wrap gap-1.5 pt-1">
                  ${q.options.map((opt, oIdx) => {
                    const isCor = q.correctIndices.includes(oIdx);
                    return `
                      <button type="button" onclick="uqAdminBulkToggleAnswer(${qIdx}, ${oIdx})" title="${escapeHTML(opt)}" class="px-2 py-1 rounded-lg border text-[11px] font-bold transition-colors ${isCor ? 'bg-emerald-600 border-emerald-600 text-white' : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-indigo-400'}">
                        ${LETTERS[oIdx]}. ${escapeHTML(opt.slice(0, 28))}${opt.length > 28 ? '…' : ''}
                      </button>
                    `;
                  }).join('')}
                </div>
              </div>
            </div>
          </div>
        `).join('')}
      </div>
    `}
  `;
}

function setScannedBoxHighlight(highlighted, customTitle = null) {
  const box = document.getElementById('admin-bulk-scanned-box');
  const titleEl = document.getElementById('admin-bulk-scanned-title');
  if (!box) return;
  if (highlighted) {
    box.className = 'rounded-2xl bg-amber-500/10 border border-amber-500/40 ring-2 ring-amber-500/30 p-4 space-y-3 transition-all';
    if (titleEl) {
      titleEl.className = 'text-xs font-extrabold text-amber-700 dark:text-amber-300';
      titleEl.textContent = customTitle || 'Phát hiện file PDF dạng ảnh / scan (không có lớp chữ gốc)';
    }
  } else {
    box.className = 'rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 p-4 space-y-3 transition-all';
    if (titleEl) {
      titleEl.className = 'text-xs font-extrabold text-slate-800 dark:text-slate-100';
      titleEl.textContent = customTitle || 'Đọc PDF ảnh / Ảnh chụp miễn phí (Không cần API Key · Không giới hạn)';
    }
  }
}

export function openAdminBulkModal(subjectId) {
  bulkPreviewItems = [];
  bulkWarnings = [];
  bulkSkippedEssayCount = 0;
  lastUploadedPdfFile = null;
  lastUploadedVisualFile = null;
  document.getElementById('admin-bulk-subject-id').value = subjectId;
  populateChapterSelect('admin-bulk-chapter-id', subjectId);
  document.getElementById('admin-bulk-text').value = '';
  const fileInput = document.getElementById('admin-bulk-file-input');
  if (fileInput) fileInput.value = '';
  const statusEl = document.getElementById('admin-bulk-file-status');
  if (statusEl) {
    statusEl.textContent = '';
    statusEl.classList.add('hidden');
  }
  setScannedBoxHighlight(false);
  try {
    const keyInput = document.getElementById('admin-bulk-gemini-key');
    if (keyInput) keyInput.value = localStorage.getItem(GEMINI_KEY_STORAGE) || '';
  } catch (_) {}
  document.getElementById('admin-bulk-preview').innerHTML = '';
  document.getElementById('admin-bulk-save-btn').disabled = true;
  document.getElementById('admin-bulk-save-btn').textContent = 'Lưu lên Cloud';
  adminHooks.onOpenModal('modal-admin-bulk');
}

export function previewAdminBulk() {
  const subjectId = document.getElementById('admin-bulk-subject-id').value;
  const chapterId = document.getElementById('admin-bulk-chapter-id').value;
  const raw = document.getElementById('admin-bulk-text').value;
  const mcqOnly = document.getElementById('admin-bulk-mcq-only')?.checked ?? true;
  const { questions, warnings, skippedEssayCount } = parseBulkQuestions(raw, subjectId, chapterId, { mcqOnly });
  applyBulkParsedResult(questions, warnings, subjectId, skippedEssayCount);
}

async function processUploadedQuizFile(file) {
  if (!file) return;
  const subjectId = document.getElementById('admin-bulk-subject-id').value;
  const chapterId = document.getElementById('admin-bulk-chapter-id').value;
  const mcqOnly = document.getElementById('admin-bulk-mcq-only')?.checked ?? true;
  const statusEl = document.getElementById('admin-bulk-file-status');
  const scannedBox = document.getElementById('admin-bulk-scanned-box');

  if (statusEl) {
    statusEl.textContent = `Đang đọc file "${file.name}"...`;
    statusEl.classList.remove('hidden');
  }

  try {
    const result = await importQuestionsFromFile(file, subjectId, chapterId, { mcqOnly });
    lastUploadedPdfFile = result.sourceType === 'pdf' ? file : null;
    lastUploadedVisualFile = result.sourceType === 'pdf' || result.isImageFile ? file : null;

    if (result.isImageFile) {
      setScannedBoxHighlight(true, `Đang quét ảnh "${file.name}" trực tiếp trên trình duyệt...`);
      await runBulkPdfOCR();
      return;
    }

    if (result.extractedText) {
      document.getElementById('admin-bulk-text').value = result.extractedText;
    }

    const skipped = Number(result.skippedEssayCount) || 0;
    if (result.isScannedPdf) {
      setScannedBoxHighlight(true, `File "${file.name}" là PDF ảnh/scan (${result.pageCount || '?'} trang)`);
      scannedBox?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      try {
        const keyInput = document.getElementById('admin-bulk-gemini-key');
        if (keyInput && !keyInput.value) {
          keyInput.value = localStorage.getItem(GEMINI_KEY_STORAGE) || '';
        }
      } catch (_) {}
      if (statusEl) {
        statusEl.textContent = `"${file.name}" là PDF ảnh/scan (${result.pageCount || '?'} trang) — hãy bấm "Quét đề & Tự cắt hình" bên dưới`;
      }
      applyBulkParsedResult([], [], subjectId, 0);
      adminHooks.onToast('PDF dạng ảnh/scan: hãy bấm "Quét đề & Tự cắt hình (Miễn phí · Không giới hạn)" bên dưới!', 'info');
      return;
    }

    if (result.sourceType === 'pdf' && result.questions.length === 0) {
      setScannedBoxHighlight(true, `Chưa tách được câu từ "${file.name}" — hãy thử Gemini AI hoặc OCR`);
      scannedBox?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else {
      setScannedBoxHighlight(false);
    }

    if (statusEl) {
      statusEl.textContent = `Đã đọc "${file.name}" (${result.questions.length} câu trắc nghiệm${skipped > 0 ? `, bỏ ${skipped} câu tự luận` : ''})`;
    }
    applyBulkParsedResult(result.questions, result.warnings, subjectId, skipped);
    if (result.questions.length > 0) {
      adminHooks.onToast(
        `Đã lọc ${result.questions.length} câu trắc nghiệm từ "${file.name}"${skipped > 0 ? ` (bỏ qua ${skipped} câu tự luận)` : ''}!`
      );
    } else {
      adminHooks.onToast('Đã đọc file nhưng chưa nhận diện được câu trắc nghiệm nào.', 'warning');
    }
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = `Lỗi đọc "${file.name}"`;
    }
    adminHooks.onToast(err.message, 'error');
  }
}

export async function runBulkPdfGemini() {
  if (!lastUploadedPdfFile) {
    adminHooks.onToast('Hãy tải lên file PDF trước.', 'warning');
    return;
  }
  const subjectId = document.getElementById('admin-bulk-subject-id').value;
  const chapterId = document.getElementById('admin-bulk-chapter-id').value;
  const mcqOnly = document.getElementById('admin-bulk-mcq-only')?.checked ?? true;
  const autoSolve = document.getElementById('admin-bulk-ai-solve')?.checked ?? true;
  const apiKey = document.getElementById('admin-bulk-gemini-key')?.value?.trim() || '';

  if (!apiKey) {
    adminHooks.onToast('Hãy dán Gemini API Key (hoặc dùng nút Quét chữ OCR miễn phí bên cạnh).', 'warning');
    return;
  }

  const btn = document.getElementById('btn-bulk-pdf-gemini');
  const prevHtml = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = 'Gemini AI đang đọc & lọc trắc nghiệm...';

  try {
    try { localStorage.setItem(GEMINI_KEY_STORAGE, apiKey); } catch (_) {}
    const res = await extractMcqFromPdfWithGemini({
      file: lastUploadedPdfFile,
      subjectId,
      chapterId,
      mcqOnly,
      autoSolve,
      apiKey,
      onStatus: msg => {
        btn.textContent = msg;
      }
    });
    const skipped = Number(res.skippedEssayCount) || 0;
    const cropped = Number(res.croppedCount) || 0;
    const statusEl = document.getElementById('admin-bulk-file-status');
    if (statusEl) {
      statusEl.textContent = `Gemini AI đã đọc "${lastUploadedPdfFile.name}" (${res.questions.length} câu trắc nghiệm${cropped > 0 ? `, tự cắt ${cropped} hình` : ''}${skipped > 0 ? `, bỏ ${skipped} tự luận` : ''})`;
    }
    applyBulkParsedResult(res.questions, res.warnings, subjectId, skipped);
    adminHooks.onToast(
      `Gemini AI đã tách xong ${res.questions.length} câu trắc nghiệm${cropped > 0 ? ` và tự cắt ${cropped} hình ảnh` : ''}!`
    );
  } catch (err) {
    adminHooks.onToast('Lỗi Gemini đọc PDF: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = prevHtml;
    if (window.lucide) window.lucide.createIcons();
  }
}

/* ----- Interactive PDF Figure Cropper & Per-Item Image Helpers ----- */
let bulkItemImageTargetIdx = -1;
const pdfCropState = {
  targetQIdx: -1,
  pdfDoc: null,
  pageNum: 1,
  numPages: 1,
  baseCanvas: null,
  dragging: false,
  startX: 0,
  startY: 0,
  rect: null,
  eventsBound: false
};

export function triggerBulkItemImageUpload(qIdx) {
  bulkItemImageTargetIdx = qIdx;
  document.getElementById('admin-bulk-item-image-input')?.click();
}

export async function handleBulkItemImageChange(e) {
  const file = e.target?.files?.[0];
  if (!file || bulkItemImageTargetIdx < 0) return;
  const q = bulkPreviewItems[bulkItemImageTargetIdx];
  if (!q) return;
  try {
    q.imageUrl = await compressImageFileToDataUrl(file, 760);
    renderBulkPreviewUI();
    adminHooks.onToast('Đã gắn ảnh vào câu hỏi!');
  } catch (err) {
    adminHooks.onToast(err.message, 'error');
  }
  e.target.value = '';
}

export function removeBulkItemImage(qIdx) {
  const q = bulkPreviewItems[qIdx];
  if (!q) return;
  q.imageUrl = '';
  renderBulkPreviewUI();
}

function redrawPdfCropCanvas() {
  const canvas = document.getElementById('pdf-crop-canvas');
  if (!canvas || !pdfCropState.baseCanvas) return;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(pdfCropState.baseCanvas, 0, 0);

  const r = pdfCropState.rect;
  const confirmBtn = document.getElementById('pdf-crop-confirm-btn');
  if (r && r.w >= 12 && r.h >= 12) {
    ctx.fillStyle = 'rgba(2, 6, 23, 0.45)';
    ctx.fillRect(0, 0, canvas.width, r.y);
    ctx.fillRect(0, r.y + r.h, canvas.width, canvas.height - (r.y + r.h));
    ctx.fillRect(0, r.y, r.x, r.h);
    ctx.fillRect(r.x + r.w, r.y, canvas.width - (r.x + r.w), r.h);
    ctx.strokeStyle = '#6366f1';
    ctx.lineWidth = 3;
    ctx.strokeRect(r.x, r.y, r.w, r.h);
    if (confirmBtn) confirmBtn.disabled = false;
  } else {
    if (confirmBtn) confirmBtn.disabled = true;
  }
}

async function renderPdfCropPage(pageNum) {
  if (!pdfCropState.pdfDoc) return;
  pdfCropState.pageNum = Math.min(pdfCropState.numPages, Math.max(1, pageNum));
  const label = document.getElementById('pdf-crop-page-label');
  if (label) label.textContent = `Trang ${pdfCropState.pageNum}/${pdfCropState.numPages}`;

  const page = await pdfCropState.pdfDoc.getPage(pdfCropState.pageNum);
  const viewport = page.getViewport({ scale: 1.8 });
  const base = document.createElement('canvas');
  base.width = Math.ceil(viewport.width);
  base.height = Math.ceil(viewport.height);
  const bCtx = base.getContext('2d');
  bCtx.fillStyle = '#ffffff';
  bCtx.fillRect(0, 0, base.width, base.height);
  await page.render({ canvasContext: bCtx, viewport }).promise;

  pdfCropState.baseCanvas = base;
  pdfCropState.rect = null;

  const canvas = document.getElementById('pdf-crop-canvas');
  if (canvas) {
    canvas.width = base.width;
    canvas.height = base.height;
  }
  redrawPdfCropCanvas();
}

function getCanvasPointerCoords(canvas, clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / Math.max(1, rect.width);
  const scaleY = canvas.height / Math.max(1, rect.height);
  return {
    x: Math.min(canvas.width, Math.max(0, (clientX - rect.left) * scaleX)),
    y: Math.min(canvas.height, Math.max(0, (clientY - rect.top) * scaleY))
  };
}

function ensurePdfCropCanvasEvents() {
  if (pdfCropState.eventsBound) return;
  const canvas = document.getElementById('pdf-crop-canvas');
  if (!canvas) return;
  pdfCropState.eventsBound = true;

  const startDrag = (clientX, clientY) => {
    const pt = getCanvasPointerCoords(canvas, clientX, clientY);
    pdfCropState.dragging = true;
    pdfCropState.startX = pt.x;
    pdfCropState.startY = pt.y;
    pdfCropState.rect = { x: pt.x, y: pt.y, w: 0, h: 0 };
    redrawPdfCropCanvas();
  };

  const moveDrag = (clientX, clientY) => {
    if (!pdfCropState.dragging) return;
    const pt = getCanvasPointerCoords(canvas, clientX, clientY);
    const x = Math.min(pdfCropState.startX, pt.x);
    const y = Math.min(pdfCropState.startY, pt.y);
    const w = Math.abs(pt.x - pdfCropState.startX);
    const h = Math.abs(pt.y - pdfCropState.startY);
    pdfCropState.rect = { x, y, w, h };
    redrawPdfCropCanvas();
  };

  const endDrag = () => {
    if (!pdfCropState.dragging) return;
    pdfCropState.dragging = false;
    redrawPdfCropCanvas();
  };

  canvas.addEventListener('mousedown', e => startDrag(e.clientX, e.clientY));
  window.addEventListener('mousemove', e => moveDrag(e.clientX, e.clientY));
  window.addEventListener('mouseup', endDrag);

  canvas.addEventListener('touchstart', e => {
    const t = e.touches[0];
    if (t) {
      e.preventDefault();
      startDrag(t.clientX, t.clientY);
    }
  }, { passive: false });
  canvas.addEventListener('touchmove', e => {
    const t = e.touches[0];
    if (t && pdfCropState.dragging) {
      e.preventDefault();
      moveDrag(t.clientX, t.clientY);
    }
  }, { passive: false });
  window.addEventListener('touchend', endDrag);
}

export async function openBulkPdfCropModal(qIdx) {
  const q = bulkPreviewItems[qIdx];
  if (!q || !lastUploadedPdfFile || !window.pdfjsLib) {
    adminHooks.onToast('Chưa có file PDF để cắt hình.', 'warning');
    return;
  }

  ensurePdfCropCanvasEvents();
  pdfCropState.targetQIdx = qIdx;
  const label = document.getElementById('pdf-crop-question-label');
  if (label) {
    label.textContent = `${q.sourceNumber ? `Câu ${q.sourceNumber}` : `#${qIdx + 1}`}: ${q.prompt.slice(0, 90)}...`;
  }

  window.pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
  const buf = await lastUploadedPdfFile.arrayBuffer();
  pdfCropState.pdfDoc = await window.pdfjsLib.getDocument({ data: buf }).promise;
  pdfCropState.numPages = pdfCropState.pdfDoc.numPages;

  const initialPage = Number(q.figureBox?.page) || 1;
  adminHooks.onOpenModal('modal-admin-pdf-crop');
  await renderPdfCropPage(initialPage);
}

export async function changePdfCropPage(delta) {
  if (!pdfCropState.pdfDoc) return;
  await renderPdfCropPage(pdfCropState.pageNum + delta);
}

export function confirmPdfCropSelection() {
  const q = bulkPreviewItems[pdfCropState.targetQIdx];
  const r = pdfCropState.rect;
  const base = pdfCropState.baseCanvas;
  if (!q || !r || !base || r.w < 12 || r.h < 12) return;

  const cropCanvas = document.createElement('canvas');
  cropCanvas.width = Math.round(r.w);
  cropCanvas.height = Math.round(r.h);
  const ctx = cropCanvas.getContext('2d');
  ctx.drawImage(base, Math.round(r.x), Math.round(r.y), Math.round(r.w), Math.round(r.h), 0, 0, cropCanvas.width, cropCanvas.height);
  q.imageUrl = compressCanvasToDataUrl(cropCanvas, 760);

  adminHooks.onCloseModal('modal-admin-pdf-crop');
  renderBulkPreviewUI();
  adminHooks.onToast('Đã cắt và gắn hình ảnh vào câu hỏi!');
}

export async function runBulkPdfOCR() {
  const targetFile = lastUploadedVisualFile || lastUploadedPdfFile;
  if (!targetFile) {
    adminHooks.onToast('Hãy kéo thả file PDF hoặc ảnh chụp đề thi vào ô phía trên trước.', 'warning');
    return;
  }
  const subjectId = document.getElementById('admin-bulk-subject-id').value;
  const chapterId = document.getElementById('admin-bulk-chapter-id').value;
  const mcqOnly = document.getElementById('admin-bulk-mcq-only')?.checked ?? true;

  const btn = document.getElementById('btn-bulk-pdf-ocr');
  const prevHtml = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = 'Đang khởi động bộ đọc cục bộ...';

  try {
    const isPdf = targetFile.name.toLowerCase().endsWith('.pdf');
    const res = isPdf
      ? await processPdfWithLocalEngine(targetFile, {
          subjectId,
          chapterId,
          mcqOnly,
          onProgress: msg => { btn.textContent = msg; }
        })
      : await processImageFileWithLocalEngine(targetFile, {
          subjectId,
          chapterId,
          mcqOnly,
          onProgress: msg => { btn.textContent = msg; }
        });

    if (res.extractedText) {
      document.getElementById('admin-bulk-text').value = res.extractedText;
    }
    const skipped = Number(res.skippedEssayCount) || 0;
    const cropped = Number(res.croppedCount) || 0;
    const statusEl = document.getElementById('admin-bulk-file-status');
    if (statusEl) {
      statusEl.textContent = `Đã quét "${targetFile.name}" (${res.questions.length} câu trắc nghiệm${cropped > 0 ? `, tự cắt ${cropped} hình` : ''}${skipped > 0 ? `, bỏ ${skipped} tự luận` : ''})`;
    }
    setScannedBoxHighlight(false);
    applyBulkParsedResult(res.questions, res.warnings, subjectId, skipped);
    if (res.questions.length > 0) {
      adminHooks.onToast(
        `Đã tách ${res.questions.length} câu trắc nghiệm${cropped > 0 ? ` và tự cắt ${cropped} hình ảnh` : ''} (miễn phí, không giới hạn)!`
      );
    } else {
      adminHooks.onToast('Đã quét xong chữ (xem ô văn bản bên dưới), hãy kiểm tra lại định dạng câu hỏi.', 'warning');
    }
  } catch (err) {
    adminHooks.onToast('Lỗi đọc file cục bộ: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = prevHtml;
    if (window.lucide) window.lucide.createIcons();
  }
}

export function toggleBulkMcqOnly() {
  const raw = document.getElementById('admin-bulk-text')?.value || '';
  if (raw.trim()) {
    previewAdminBulk();
  }
}

export function applyQuickAnswerKey() {
  const input = document.getElementById('admin-bulk-quick-key');
  const rawKey = input?.value?.trim() || '';
  if (!rawKey) {
    adminHooks.onToast('Hãy nhập hoặc dán dãy đáp án (vd: 1C 2A 3B... hoặc C A B D).', 'warning');
    return;
  }
  const { map, isSequential, sequentialList } = parseAnswerKeyString(rawKey);
  if (map.size === 0 && !isSequential) {
    adminHooks.onToast('Chưa hiểu định dạng đáp án. Hãy thử dạng "1C 2A 3B" hoặc "C A B D".', 'warning');
    return;
  }

  let updated = 0;
  bulkPreviewItems.forEach((q, idx) => {
    let hit = null;
    if (map.size > 0) {
      hit = (q.sourceNumber && map.get(q.sourceNumber)) || map.get(idx + 1) || null;
    } else if (isSequential && idx < sequentialList.length) {
      hit = sequentialList[idx];
    }
    if (hit) {
      const valid = hit.filter(i => i >= 0 && i < q.options.length);
      if (valid.length > 0) {
        q.correctIndices = valid;
        q.type = valid.length > 1 ? 'multiple' : 'single';
        q.needsAnswer = false;
        updated++;
      }
    }
  });

  if (updated === 0) {
    adminHooks.onToast('Không khớp được câu nào với bảng đáp án vừa nhập.', 'warning');
    return;
  }
  renderBulkPreviewUI();
  adminHooks.onToast(`Đã cập nhật đáp án cho ${updated}/${bulkPreviewItems.length} câu!`);
}

export function handleBulkDragOver(e) {
  e.preventDefault();
  document.getElementById('admin-bulk-dropzone')?.classList.add('border-indigo-500', 'bg-indigo-500/5');
}

export function handleBulkDragLeave(e) {
  e.preventDefault();
  document.getElementById('admin-bulk-dropzone')?.classList.remove('border-indigo-500', 'bg-indigo-500/5');
}

export function handleBulkDrop(e) {
  e.preventDefault();
  document.getElementById('admin-bulk-dropzone')?.classList.remove('border-indigo-500', 'bg-indigo-500/5');
  const file = e.dataTransfer?.files?.[0];
  if (file) processUploadedQuizFile(file);
}

export function handleBulkFileChange(e) {
  const file = e.target?.files?.[0];
  if (file) processUploadedQuizFile(file);
  e.target.value = '';
}

export function handleBulkChapterChanged() {
  const chapterId = document.getElementById('admin-bulk-chapter-id').value;
  if (bulkPreviewItems.length > 0) {
    bulkPreviewItems = bulkPreviewItems.map(q => ({ ...q, chapterId }));
  }
}

export function toggleBulkAnswerOption(qIdx, optIdx) {
  const q = bulkPreviewItems[qIdx];
  if (!q) return;
  let next = [...q.correctIndices];
  if (next.includes(optIdx) && next.length > 1) {
    next = next.filter(i => i !== optIdx);
  } else if (!next.includes(optIdx)) {
    next = q.needsAnswer ? [optIdx] : [...next, optIdx].sort((a, b) => a - b);
    // Mặc định khi click nhanh vào 1 đáp án ở chế độ 1 đáp án: chuyển sang chọn duy nhất đáp án vừa bấm (giữ Shift để chọn nhiều)
    if (!window.event?.shiftKey) {
      next = [optIdx];
    }
  }
  q.correctIndices = next;
  q.type = next.length > 1 ? 'multiple' : 'single';
  q.needsAnswer = false;
  renderBulkPreviewUI();
}

export function toggleBulkIncludeItem(qIdx) {
  const q = bulkPreviewItems[qIdx];
  if (!q) return;
  q.includeInSave = !q.includeInSave;
  renderBulkPreviewUI();
}

export function toggleBulkSkipDups() {
  const skipDups = document.getElementById('admin-bulk-skip-dups')?.checked ?? true;
  bulkPreviewItems.forEach(q => {
    if (q.isDuplicate) {
      q.includeInSave = !skipDups;
    }
  });
  renderBulkPreviewUI();
}

export function downloadBulkTemplate(format) {
  if (format === 'csv') {
    const csvRows = [
      ['Câu hỏi', 'A', 'B', 'C', 'D', 'Đáp án', 'Giải thích', 'Độ khó'],
      ['Trong ngôn ngữ C, hàm nào dùng để in dữ liệu ra màn hình?', 'scanf()', 'printf()', 'gets()', 'strlen()', 'B', 'printf() thuộc thư viện stdio.h', 'Dễ'],
      ['Độ phức tạp trung bình của thuật toán QuickSort là gì?', 'O(n)', 'O(n log n)', 'O(n^2)', 'O(log n)', 'B', 'Phân hoạch trung bình mất O(n log n)', 'Trung bình']
    ];
    const csvText = '\uFEFF' + csvRows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mau-cau-hoi-uniquiz.csv';
    a.click();
    URL.revokeObjectURL(url);
    return;
  }

  const txtSample = [
    'Câu 1: Trong ngôn ngữ C, kiểu dữ liệu nào dùng để lưu số nguyên?',
    'A. float',
    '*B. int',
    'C. char*',
    'D. double',
    'Giải thích: int là kiểu số nguyên tiêu chuẩn trong C.',
    '',
    'Câu 2: Giao thức nào hoạt động ở tầng Vận chuyển (Transport Layer)?',
    'A. HTTP   B. IP   C. TCP   D. ARP',
    'Đáp án: C'
  ].join('\r\n');
  const blob = new Blob([txtSample], { type: 'text/plain;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'mau-cau-hoi-uniquiz.txt';
  a.click();
  URL.revokeObjectURL(url);
}

export async function saveAdminBulk() {
  if (!state.isAdmin) return;
  const toSave = bulkPreviewItems.filter(q => q.includeInSave);
  if (toSave.length === 0) {
    adminHooks.onToast('Chưa có câu hỏi nào được chọn để lưu.', 'warning');
    return;
  }
  try {
    const saved = await upsertQuestionsBatch(toSave);
    state.questions.push(...saved);
    adminHooks.onCloseModal('modal-admin-bulk');
    adminHooks.onToast(`Đã thêm ${saved.length} câu hỏi lên Cloud!`);
    adminHooks.onDataChanged();
  } catch (err) {
    adminHooks.onToast('Lỗi lưu hàng loạt: ' + err.message, 'error');
  }
}

/* ----- Gemini AI Curriculum Question Generator ----- */
export function openAdminAIModal(subjectId) {
  aiPreviewItems = [];
  document.getElementById('admin-ai-subject-id').value = subjectId;
  populateChapterSelect('admin-ai-chapter-id', subjectId);
  try {
    document.getElementById('admin-ai-key').value = localStorage.getItem(GEMINI_KEY_STORAGE) || '';
  } catch (_) {}
  document.getElementById('admin-ai-text').value = '';
  document.getElementById('admin-ai-preview').innerHTML = '';
  document.getElementById('admin-ai-save-btn').disabled = true;
  adminHooks.onOpenModal('modal-admin-ai');
}

export function saveAdminGeminiKey() {
  const val = document.getElementById('admin-ai-key').value.trim();
  try {
    if (val) localStorage.setItem(GEMINI_KEY_STORAGE, val);
    else localStorage.removeItem(GEMINI_KEY_STORAGE);
    adminHooks.onToast(val ? 'Đã lưu Gemini API Key trên trình duyệt Admin!' : 'Đã xóa Gemini API Key', 'info');
  } catch (_) {}
}

export async function runAdminAIGenerate() {
  if (!state.isAdmin) return;
  const subjectId = document.getElementById('admin-ai-subject-id').value;
  const chapterId = document.getElementById('admin-ai-chapter-id').value;
  const sub = getSubjectById(subjectId);
  const chapterName = sub?.chapters?.find(c => c.id === chapterId)?.name || 'Tổng hợp';
  const apiKey = document.getElementById('admin-ai-key').value.trim();
  const curriculumText = document.getElementById('admin-ai-text').value;
  const count = Number(document.getElementById('admin-ai-count').value) || 5;
  const difficulty = document.getElementById('admin-ai-difficulty').value;

  const btn = document.getElementById('admin-ai-gen-btn');
  const prevLabel = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'AI đang đọc giáo trình...';

  try {
    if (apiKey) {
      try { localStorage.setItem(GEMINI_KEY_STORAGE, apiKey); } catch (_) {}
    }
    const generated = await generateQuestionsWithGemini({
      curriculumText,
      subjectName: sub?.name || '',
      chapterName,
      subjectId,
      chapterId,
      count,
      difficulty,
      apiKey
    });
    aiPreviewItems = generated;
    const box = document.getElementById('admin-ai-preview');
    const saveBtn = document.getElementById('admin-ai-save-btn');
    saveBtn.disabled = generated.length === 0;
    saveBtn.textContent = `Lưu ${generated.length} câu đã chọn`;

    box.innerHTML = `
      <p class="text-xs font-bold text-emerald-500">Gemini đã sinh ${generated.length} câu hỏi bám sát giáo trình (bỏ tick nếu muốn loại bớt):</p>
      <div class="space-y-2 max-h-60 overflow-y-auto pr-1">
        ${generated.map((q, i) => `
          <label class="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 text-xs cursor-pointer">
            <input type="checkbox" class="admin-ai-pick mt-0.5 rounded text-indigo-600" data-index="${i}" checked />
            <div class="space-y-1 flex-1">
              <p class="font-bold">${i + 1}. ${escapeHTML(q.prompt)}</p>
              <p class="text-slate-500">Đúng: <strong class="text-emerald-500">${q.correctIndices.map(c => LETTERS[c]).join(', ')}</strong> · ${escapeHTML(q.explanation || '')}</p>
            </div>
          </label>
        `).join('')}
      </div>
    `;
  } catch (err) {
    adminHooks.onToast('Lỗi Gemini AI: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = prevLabel;
  }
}

export async function saveAdminAIQuestions() {
  if (!state.isAdmin || aiPreviewItems.length === 0) return;
  const picks = [...document.querySelectorAll('.admin-ai-pick:checked')].map(el => Number(el.dataset.index));
  const selected = picks.map(i => aiPreviewItems[i]).filter(Boolean);
  if (selected.length === 0) {
    adminHooks.onToast('Hãy chọn ít nhất 1 câu hỏi để lưu.', 'warning');
    return;
  }
  try {
    const saved = await upsertQuestionsBatch(selected);
    state.questions.push(...saved);
    adminHooks.onCloseModal('modal-admin-ai');
    adminHooks.onToast(`Đã lưu ${saved.length} câu hỏi từ AI lên Cloud!`);
    adminHooks.onDataChanged();
  } catch (err) {
    adminHooks.onToast('Lỗi lưu câu hỏi AI: ' + err.message, 'error');
  }
}

/* ----- JSON Export / Import ----- */
export function exportAdminJSON() {
  if (!state.isAdmin) return;
  const payload = {
    app: 'UniQuiz',
    exportedAt: new Date().toISOString(),
    subjects: state.subjects,
    questions: state.questions
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `uniquiz-bank-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  adminHooks.onToast('Đã xuất toàn bộ ngân hàng đề ra file JSON!');
}

export function importAdminJSON(e) {
  if (!state.isAdmin) return;
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async ev => {
    try {
      const parsed = JSON.parse(String(ev.target.result || ''));
      const subjects = Array.isArray(parsed.subjects) ? parsed.subjects : [];
      const questions = Array.isArray(parsed.questions) ? parsed.questions : [];
      if (subjects.length === 0 && questions.length === 0) {
        adminHooks.onToast('File JSON không chứa dữ liệu UniQuiz hợp lệ.', 'error');
        return;
      }
      for (const s of subjects) {
        await upsertSubject(s);
      }
      if (questions.length > 0) {
        await upsertQuestionsBatch(questions);
      }
      adminHooks.onToast(`Đã nhập ${subjects.length} môn và ${questions.length} câu hỏi lên Cloud!`);
      adminHooks.onDataChanged(true);
    } catch (err) {
      adminHooks.onToast('Lỗi đọc file JSON: ' + err.message, 'error');
    }
  };
  reader.readAsText(file);
  e.target.value = '';
}

/* ==================== ADMIN GUIDE TAB (ONLY ADMIN) ==================== */

const GUIDE_SNIPPETS = {
  inline_answer: [
    'Câu 1: Cơ quan quyền lực nhà nước cao nhất của nước CHXHCN Việt Nam là?',
    'A. Chính phủ',
    'B. Quốc hội',
    'C. Tòa án nhân dân tối cao',
    'D. Chủ tịch nước',
    'Đáp án: B',
    'Giải thích: Theo Hiến pháp 2013, Quốc hội là cơ quan quyền lực nhà nước cao nhất.'
  ].join('\n'),

  star_answer: [
    'Câu 1: Giao thức nào hoạt động ở tầng Vận chuyển?',
    'A. HTTP   *B. TCP   C. IP   D. ARP',
    '',
    'Câu 2: Chọn các kiểu số nguyên trong ngôn ngữ C (nhiều đáp án):',
    '*A. int',
    'B. float',
    '*C. long',
    'D. double'
  ].join('\n'),

  trailing_key: [
    'Câu 1: Độ phức tạp tìm kiếm nhị phân trên mảng đã sắp xếp là?',
    'A. O(n)',
    'B. O(log n)',
    'C. O(n^2)',
    'D. O(1)',
    '',
    'Câu 2: Ngôn ngữ nào dùng để tạo kiểu dáng cho trang web?',
    'A. HTML',
    'B. SQL',
    'C. Python',
    'D. CSS',
    '',
    'ĐÁP ÁN:',
    '1B 2D'
  ].join('\n'),

  code_math: [
    'Câu 1: Kết quả của đoạn code C sau là gì?',
    '```c',
    'int a = 5, b = 2;',
    'printf("%d", a / b);',
    '```',
    'A. 2.5',
    '*B. 2',
    'C. 3',
    'D. Lỗi biên dịch',
    '',
    'Câu 2: Đạo hàm của hàm số $f(x) = x^3 + 2x$ là:',
    '*A. $3x^2 + 2$',
    'B. $3x^2$',
    'C. $x^2 + 2$',
    'D. $3x + 2$'
  ].join('\n')
};

export async function copyAdminGuideSnippet(key) {
  const text = GUIDE_SNIPPETS[key];
  if (!text) return;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    adminHooks.onToast('Đã copy mẫu cấu trúc vào clipboard!');
  } catch (err) {
    adminHooks.onToast('Không thể tự động copy: ' + err.message, 'warning');
  }
}

export function renderAdminGuide() {
  const container = document.getElementById('view-admin-guide');
  if (!container) return;

  if (!state.isAdmin) {
    container.innerHTML = `
      <div class="max-w-lg mx-auto rounded-2xl bg-white dark:bg-slate-900 border border-rose-500/30 p-8 text-center space-y-3">
        <div class="w-12 h-12 mx-auto rounded-2xl bg-rose-500/15 text-rose-500 flex items-center justify-center">
          <i data-lucide="shield-alert" class="w-6 h-6"></i>
        </div>
        <h2 class="text-lg font-extrabold">Chỉ dành cho Admin</h2>
        <p class="text-xs text-slate-500 dark:text-slate-400">Tab hướng dẫn vận hành và cấu trúc file chỉ hiển thị với tài khoản quản trị viên.</p>
      </div>
    `;
    if (window.lucide) window.lucide.createIcons();
    return;
  }

  container.innerHTML = `
    <div class="space-y-6 animate-fade-up max-w-5xl mx-auto">
      <!-- Header -->
      <div class="rounded-2xl bg-gradient-to-br from-indigo-600 via-violet-600 to-purple-700 text-white p-6 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-lg">
        <div class="space-y-1">
          <div class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/15 text-[11px] font-bold">
            <i data-lucide="book-marked" class="w-3.5 h-3.5"></i>
            <span>SỔ TAY ADMIN (CHỈ MÌNH BẠN THẤY)</span>
          </div>
          <h2 class="text-2xl font-extrabold tracking-tight">Hướng dẫn Vận hành &amp; Cấu trúc File Đề</h2>
          <p class="text-xs sm:text-sm text-indigo-100">Tra cứu nhanh quy chuẩn Word, TXT, PDF, Excel khi đi sưu tầm đề thi để up lên web ăn ngay 100%.</p>
        </div>
        <div class="flex flex-wrap gap-2 shrink-0">
          <button onclick="uqAdminDownloadTemplate('csv')" class="px-3.5 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold flex items-center gap-1.5">
            <i data-lucide="file-spreadsheet" class="w-4 h-4"></i>
            <span>Tải mẫu Excel/CSV</span>
          </button>
          <button onclick="uqAdminDownloadTemplate('txt')" class="px-3.5 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold flex items-center gap-1.5">
            <i data-lucide="file-text" class="w-4 h-4"></i>
            <span>Tải mẫu TXT</span>
          </button>
          <button onclick="uqSwitchView('admin')" class="px-3.5 py-2 rounded-xl bg-white text-indigo-700 hover:bg-indigo-50 text-xs font-extrabold flex items-center gap-1.5">
            <i data-lucide="shield-check" class="w-4 h-4"></i>
            <span>Mở Admin Studio</span>
          </button>
        </div>
      </div>

      <!-- Quy trình vận hành 3 bước -->
      <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <h3 class="text-base font-extrabold flex items-center gap-2">
          <i data-lucide="workflow" class="w-4 h-4 text-indigo-500"></i>
          <span>1. Quy trình vận hành chuẩn cho mỗi môn học</span>
        </h3>
        <div class="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div class="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/70 space-y-1.5">
            <span class="inline-block px-2 py-0.5 rounded-md bg-indigo-500/15 text-indigo-500 font-extrabold">Bước 1 · Tạo môn (Nháp)</span>
            <p class="font-bold text-sm">Tạo môn học &amp; chia Chương</p>
            <p class="text-slate-500 dark:text-slate-400">Vào <strong>Admin Studio → Tạo môn học</strong>. Khi đang soạn chưa xong, giữ trạng thái <strong>Nháp</strong> để bạn bè chưa thấy.</p>
          </div>
          <div class="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/70 space-y-1.5">
            <span class="inline-block px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-500 font-extrabold">Bước 2 · Nạp câu hỏi &amp; Tài liệu</span>
            <p class="font-bold text-sm">Up File / Dán đề / Gemini AI</p>
            <p class="text-slate-500 dark:text-slate-400">Kéo thả file <code>.docx / .pdf / .xlsx / .txt</code> vào mục <strong>Up File / Dán đề</strong>, kiểm tra khung xem trước rồi bấm Lưu lên Cloud.</p>
          </div>
          <div class="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/70 space-y-1.5">
            <span class="inline-block px-2 py-0.5 rounded-md bg-violet-500/15 text-violet-500 font-extrabold">Bước 3 · Bật Công khai</span>
            <p class="font-bold text-sm">Cho người tham gia luyện tập</p>
            <p class="text-slate-500 dark:text-slate-400">Bấm nút <strong>Đang Nháp (Bấm để Công khai)</strong>. Bạn bè đăng nhập vào sẽ chỉ được xem &amp; làm bài, không thể sửa/xóa.</p>
          </div>
        </div>
      </div>

      <!-- Cấu trúc file Word / Text / PDF -->
      <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <div class="space-y-1">
          <h3 class="text-base font-extrabold flex items-center gap-2">
            <i data-lucide="file-text" class="w-4 h-4 text-emerald-500"></i>
            <span>2. Cấu trúc chuẩn trong file Word (.docx), Text (.txt) hoặc PDF</span>
          </h3>
          <p class="text-xs text-slate-500 dark:text-slate-400">
            Mỗi câu bắt đầu bằng <code>Câu 1:</code> (hoặc <code>Câu 1.</code>, <code>1.</code>, <code>1)</code>). Các lựa chọn bắt đầu bằng <code>A. </code>, <code>B. </code>, <code>C. </code>, <code>D. </code> (nhớ có <strong>1 dấu cách</strong> sau dấu chấm/ngoặc). Chọn 1 trong 4 cách đánh dấu đáp án dưới đây:
          </p>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <!-- Cách 1 -->
          <div class="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5 bg-slate-50/60 dark:bg-slate-950/40">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-extrabold text-indigo-500">Cách 1 · Ghi dòng "Đáp án:" dưới mỗi câu</span>
              <button onclick="uqAdminCopyGuideSnippet('inline_answer')" class="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-bold hover:border-indigo-500">Copy mẫu</button>
            </div>
            <pre class="p-3 rounded-lg bg-slate-900 text-slate-100 text-[11px] leading-relaxed overflow-x-auto font-mono">${escapeHTML(GUIDE_SNIPPETS.inline_answer)}</pre>
            <p class="text-[11px] text-slate-500">Nhiều đáp án đúng thì ghi <code>Đáp án: A, C</code>. Dòng <code>Giải thích:</code> có hoặc không đều được.</p>
          </div>

          <!-- Cách 2 -->
          <div class="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5 bg-slate-50/60 dark:bg-slate-950/40">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-extrabold text-emerald-500">Cách 2 · Gắn dấu sao * &amp; Đáp án chung 1 dòng</span>
              <button onclick="uqAdminCopyGuideSnippet('star_answer')" class="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-bold hover:border-indigo-500">Copy mẫu</button>
            </div>
            <pre class="p-3 rounded-lg bg-slate-900 text-slate-100 text-[11px] leading-relaxed overflow-x-auto font-mono">${escapeHTML(GUIDE_SNIPPETS.star_answer)}</pre>
            <p class="text-[11px] text-slate-500">Gõ nhanh khi soạn tay: chỉ cần đặt dấu <code>*</code> ngay trước chữ cái đúng (<code>*B.</code> hoặc <code>*A.</code>, <code>*C.</code>).</p>
          </div>

          <!-- Cách 3 -->
          <div class="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5 bg-slate-50/60 dark:bg-slate-950/40">
            <span class="block text-xs font-extrabold text-sky-500">Cách 3 · File Word (.docx) bôi đậm hoặc gạch chân sẵn</span>
            <div class="p-3 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs space-y-1">
              <p class="font-semibold">Câu 1: Thủ đô của Việt Nam là?</p>
              <p>A. Đà Nẵng</p>
              <p class="font-extrabold underline text-emerald-600 dark:text-emerald-400">B. Hà Nội  ← (bôi đậm / gạch chân trong Word)</p>
              <p>C. Hải Phòng</p>
              <p>D. Cần Thơ</p>
            </div>
            <p class="text-[11px] text-slate-500">Khi kéo thả file <code>.docx</code>, hệ thống tự nhận các dòng bôi đậm/gạch chân làm đáp án đúng. <em>Lưu ý: không bôi đậm cả 4 đáp án cùng lúc.</em></p>
          </div>

          <!-- Cách 4 -->
          <div class="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5 bg-slate-50/60 dark:bg-slate-950/40">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-extrabold text-violet-500">Cách 4 · Bảng "ĐÁP ÁN:" ở cuối file</span>
              <button onclick="uqAdminCopyGuideSnippet('trailing_key')" class="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-bold hover:border-indigo-500">Copy mẫu</button>
            </div>
            <pre class="p-3 rounded-lg bg-slate-900 text-slate-100 text-[11px] leading-relaxed overflow-x-auto font-mono">${escapeHTML(GUIDE_SNIPPETS.trailing_key)}</pre>
            <p class="text-[11px] text-slate-500">Hỗ trợ cả kiểu <code>1B 2D</code>, <code>1. B  2. D</code> hoặc <code>Câu 1: B, Câu 2: D</code>.</p>
          </div>
        </div>
      </div>

      <!-- Cấu trúc Excel / CSV & Code / Toán -->
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <h3 class="text-base font-extrabold flex items-center gap-2">
            <i data-lucide="table" class="w-4 h-4 text-emerald-500"></i>
            <span>3. Cấu trúc bảng Excel (.xlsx / .csv)</span>
          </h3>
          <p class="text-xs text-slate-500 dark:text-slate-400">Dòng 1 là tên cột (không phân biệt hoa/thường), các dòng dưới là từng câu hỏi:</p>
          <div class="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table class="w-full text-[11px] text-left">
              <thead class="bg-slate-100 dark:bg-slate-800 font-extrabold">
                <tr>
                  <th class="p-2">Câu hỏi</th>
                  <th class="p-2">A</th>
                  <th class="p-2">B</th>
                  <th class="p-2">C</th>
                  <th class="p-2">D</th>
                  <th class="p-2">Đáp án</th>
                  <th class="p-2">Giải thích</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-200 dark:divide-slate-800">
                <tr>
                  <td class="p-2">Hàm in trong C?</td>
                  <td class="p-2">scanf</td>
                  <td class="p-2">printf</td>
                  <td class="p-2">gets</td>
                  <td class="p-2">strlen</td>
                  <td class="p-2 font-bold text-emerald-500">B</td>
                  <td class="p-2">Thư viện stdio.h</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="text-[11px] text-slate-500">Cột <code>Đáp án</code> có thể ghi chữ cái (<code>B</code>, <code>A, C</code>) hoặc ghi nguyên nội dung khớp với cột đáp án đúng. Có thể thêm cột <code>E</code>, <code>F</code> và <code>Độ khó</code> (Dễ/Trung bình/Khó).</p>
        </div>

        <div class="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-base font-extrabold flex items-center gap-2">
              <i data-lucide="code-2" class="w-4 h-4 text-amber-500"></i>
              <span>4. Chèn Code &amp; Công thức Toán (CNTT)</span>
            </h3>
            <button onclick="uqAdminCopyGuideSnippet('code_math')" class="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-bold hover:text-indigo-500">Copy mẫu</button>
          </div>
          <pre class="p-3 rounded-lg bg-slate-900 text-slate-100 text-[11px] leading-relaxed overflow-x-auto font-mono">${escapeHTML(GUIDE_SNIPPETS.code_math)}</pre>
          <p class="text-[11px] text-slate-500">Bọc code trong <code>\`\`\`c ... \`\`\`</code> (hoặc python, java, sql) và bọc công thức Toán trong <code>$...$</code> hoặc <code>$$...$$</code>.</p>
        </div>
      </div>

      <!-- Checklist lưu ý khi đi sưu tầm đề -->
      <div class="rounded-2xl bg-amber-500/10 border border-amber-500/30 p-5 space-y-2.5">
        <h3 class="text-sm font-extrabold text-amber-700 dark:text-amber-300 flex items-center gap-2">
          <i data-lucide="lightbulb" class="w-4 h-4"></i>
          <span>5. Mẹo xử lý nhanh khi copy đề từ trên mạng</span>
        </h3>
        <ul class="text-xs text-slate-700 dark:text-slate-300 space-y-1.5 list-disc pl-5">
          <li><strong>File Word cũ đuôi <code>.doc</code>:</strong> Mở bằng Word rồi bấm <em>Save As → <code>.docx</code></em> trước khi kéo thả vào web.</li>
          <li><strong>Luôn có dấu cách sau chữ cái đáp án:</strong> Viết <code>A. Nội dung</code> hoặc <code>A) Nội dung</code> (nếu bị dính chữ kiểu <code>A.Nội dung</code> thì sửa thêm 1 dấu cách).</li>
          <li><strong>Không lo thiếu đáp án:</strong> Câu nào file gốc chưa đánh dấu đáp án sẽ tự hiện <strong>viền vàng</strong> ở khung xem trước — bạn chỉ cần bấm thẳng vào nút <code>A / B / C / D</code> để chọn lại trong 1 giây (giữ <code>Shift</code> để chọn nhiều đáp án).</li>
          <li><strong>Chống trùng câu hỏi:</strong> Hệ thống tự đánh dấu các câu đã có trong môn học và mặc định bỏ chọn để không bị lặp câu.</li>
          <li><strong>File giáo trình dài chưa có câu hỏi trắc nghiệm:</strong> Dùng nút <strong>AI tạo từ giáo trình</strong> trong Admin Studio, dán 1 đoạn bài giảng vào để Gemini AI tự tạo bộ câu hỏi kèm giải thích.</li>
        </ul>
      </div>
    </div>
  `;

  if (window.lucide) window.lucide.createIcons();
}
