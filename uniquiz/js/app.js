import { THEME_STORAGE, isAdminEmail, isFirebaseConfigured } from './config.js';
import { state, escapeHTML, getSubjectById, getQuestionsBySubject } from './state.js';
import {
  initFirebase,
  signInWithGoogle,
  signInWithEmail,
  registerWithEmail,
  logoutFirebase,
  fetchSubjects,
  fetchQuestions,
  fetchUserProgress,
  createQuestionReport,
  fetchQuestionReports
} from './firebase.js';
import {
  initQuizEngine,
  startQuiz,
  selectQuizOption,
  checkCurrentQuestion,
  goToQuizIndex,
  toggleFlagQuestion,
  toggleStarQuestion,
  submitExamQuiz,
  finishPracticeSession,
  exitQuiz,
  flipFlashcard,
  rateFlashcard,
  retryQuizSameSettings,
  stopQuizTimer
} from './quiz-engine.js';
import { renderDashboard, renderSubjectDetail, renderHistory } from './learner-ui.js';
import {
  initAdminUI,
  renderAdminStudio,
  openAdminSubjectModal,
  saveAdminSubjectForm,
  togglePublishSubject,
  deleteAdminSubject,
  addAdminChapter,
  deleteAdminChapter,
  openAdminMaterialModal,
  saveAdminMaterialForm,
  deleteAdminMaterial,
  openAdminQuestionModal,
  onAdminQuestionTypeChange,
  addAdminOptionRow,
  removeAdminOptionRow,
  updateQuestionLivePreview,
  updateAdminQuestionImagePreview,
  clearAdminQuestionImage,
  handleAdminQuestionImageFile,
  handleAdminModalImagePaste,
  saveAdminQuestionForm,
  deleteAdminQuestion,
  openAdminBulkModal,
  previewAdminBulk,
  saveAdminBulk,
  handleBulkDragOver,
  handleBulkDragLeave,
  handleBulkDrop,
  handleBulkFileChange,
  handleBulkChapterChanged,
  toggleBulkAnswerOption,
  toggleBulkIncludeItem,
  toggleBulkSkipDups,
  toggleBulkMcqOnly,
  applyQuickAnswerKey,
  runBulkPdfGemini,
  runBulkPdfOCR,
  triggerBulkItemImageUpload,
  handleBulkItemImageChange,
  removeBulkItemImage,
  openBulkPdfCropModal,
  changePdfCropPage,
  confirmPdfCropSelection,
  downloadBulkTemplate,
  openAdminAIModal,
  saveAdminGeminiKey,
  runAdminAIGenerate,
  saveAdminAIQuestions,
  exportAdminJSON,
  importAdminJSON,
  renderAdminGuide,
  copyAdminGuideSnippet,
  updateAdminReportsBadge,
  clearSelectedAdminQuestions,
  toggleSelectAdminQuestion,
  toggleSelectAllAdminQuestions,
  bulkMoveSelectedQuestions,
  bulkChangeSelectedDifficulty,
  bulkDeleteSelectedQuestions,
  setAdminTopTab,
  setAdminReportFilter,
  openQuestionFromReport,
  toggleAdminReportStatus,
  deleteAdminReportItem
} from './admin-ui.js';

let authMode = 'login'; // 'login' | 'register'
let confirmCallback = null;
let loadedUid = null;
let deferredInstallPrompt = null;

/* ==================== TOAST & MODALS ==================== */

export function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const palette = {
    success: 'bg-emerald-600 text-white',
    error: 'bg-rose-600 text-white',
    warning: 'bg-amber-500 text-slate-950',
    info: 'bg-indigo-600 text-white'
  };
  const el = document.createElement('div');
  el.className = `pointer-events-auto px-4 py-3 rounded-xl shadow-lg text-xs font-bold flex items-center justify-between gap-3 animate-fade-up ${palette[type] || palette.info}`;
  el.innerHTML = `<span>${escapeHTML(message)}</span>`;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, 3400);
}

export function openModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('hidden');
  el.classList.add('flex');
  if (window.lucide) window.lucide.createIcons();
}

export function closeModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.add('hidden');
  el.classList.remove('flex');
}

export function openConfirmModal(title, message, onConfirm) {
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-message').textContent = message;
  confirmCallback = onConfirm;
  openModal('modal-confirm');
}

function resolveConfirmModal(accepted) {
  closeModal('modal-confirm');
  const cb = confirmCallback;
  confirmCallback = null;
  if (accepted && typeof cb === 'function') {
    cb();
  }
}

/* ==================== THEME ==================== */

function applyTheme() {
  const root = document.documentElement;
  if (state.theme === 'dark') root.classList.add('dark');
  else root.classList.remove('dark');
  try {
    localStorage.setItem(THEME_STORAGE, state.theme);
  } catch (_) {}
}

function toggleTheme() {
  state.theme = state.theme === 'dark' ? 'light' : 'dark';
  applyTheme();
  if (state.view === 'history') renderHistory();
}

/* ==================== VIEW ROUTING ==================== */

function switchView(view) {
  if ((view === 'admin' || view === 'admin-guide') && !state.isAdmin) {
    showToast('Bạn không có quyền truy cập khu vực Admin.', 'error');
    view = 'dashboard';
  }
  if (state.view === 'quiz' && view !== 'quiz') {
    stopQuizTimer();
    state.activeQuiz = null;
  }
  state.view = view;

  const views = ['dashboard', 'subject', 'quiz', 'history', 'admin', 'admin-guide'];
  views.forEach(v => {
    const el = document.getElementById(`view-${v}`);
    if (el) el.classList.toggle('hidden', v !== view);
  });

  document.querySelectorAll('[data-uq-nav]').forEach(btn => {
    const isActive = btn.dataset.uqNav === view;
    btn.classList.toggle('bg-indigo-600', isActive);
    btn.classList.toggle('text-white', isActive);
    btn.classList.toggle('text-slate-600', !isActive);
    btn.classList.toggle('dark:text-slate-300', !isActive);
  });

  renderCurrentView();
}

function renderCurrentView() {
  if (!state.user) return;
  if (state.view === 'dashboard') renderDashboard();
  else if (state.view === 'subject') renderSubjectDetail();
  else if (state.view === 'history') renderHistory();
  else if (state.view === 'admin') renderAdminStudio();
  else if (state.view === 'admin-guide') renderAdminGuide();
}

function updateShellVisibility() {
  const authView = document.getElementById('view-auth');
  const appShell = document.getElementById('app-shell');
  const adminNavBtn = document.getElementById('nav-admin-btn');
  const adminGuideBtn = document.getElementById('nav-admin-guide-btn');

  if (!state.user) {
    authView.classList.remove('hidden');
    appShell.classList.add('hidden');
    return;
  }

  authView.classList.add('hidden');
  appShell.classList.remove('hidden');

  if (adminNavBtn) {
    adminNavBtn.classList.toggle('hidden', !state.isAdmin);
  }
  if (adminGuideBtn) {
    adminGuideBtn.classList.toggle('hidden', !state.isAdmin);
  }

  const nameEl = document.getElementById('user-badge-name');
  const roleEl = document.getElementById('user-badge-role');
  if (nameEl) nameEl.textContent = state.user.displayName || state.user.email || 'Thành viên';
  if (roleEl) {
    roleEl.textContent = state.isAdmin ? 'Admin' : 'Người tham gia';
    roleEl.className = state.isAdmin
      ? 'px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-indigo-500/15 text-indigo-600 dark:text-indigo-400'
      : 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400';
  }
}

/* ==================== DATA SYNC ==================== */

async function loadCloudData(showNotify = false) {
  if (!state.user) return;
  const loader = document.getElementById('global-loading');
  if (loader) loader.classList.remove('hidden');

  try {
    const [subjects, progress] = await Promise.all([
      fetchSubjects(state.isAdmin),
      fetchUserProgress(state.user.uid)
    ]);
    state.subjects = subjects;
    state.progress = progress;

    if (state.isAdmin) {
      const [allQs, reports] = await Promise.all([
        fetchQuestions(null),
        fetchQuestionReports().catch(() => [])
      ]);
      state.questions = allQs;
      state.reports = reports;
    } else {
      // Người tham gia chỉ tải câu hỏi thuộc các môn đã công khai
      const perSubjectLists = await Promise.all(subjects.map(s => fetchQuestions(s.id)));
      state.questions = perSubjectLists.flat();
      state.reports = [];
    }
    updateAdminReportsBadge();

    if (showNotify) showToast('Đã tải dữ liệu mới nhất từ Cloud!');
    renderCurrentView();
  } catch (err) {
    console.error(err);
    showToast('Lỗi tải dữ liệu Firestore: ' + err.message, 'error');
  } finally {
    if (loader) loader.classList.add('hidden');
  }
}

/* ==================== AUTH HANDLERS ==================== */

function setAuthMode(mode) {
  authMode = mode === 'register' ? 'register' : 'login';
  const nameField = document.getElementById('auth-name-wrap');
  const submitBtn = document.getElementById('auth-submit-btn');
  const loginTab = document.getElementById('auth-tab-login');
  const regTab = document.getElementById('auth-tab-register');

  if (nameField) nameField.classList.toggle('hidden', authMode !== 'register');
  if (submitBtn) submitBtn.textContent = authMode === 'register' ? 'Tạo tài khoản & Bắt đầu ôn' : 'Đăng nhập bằng Email';

  if (loginTab && regTab) {
    loginTab.className = `flex-1 py-2 rounded-xl text-xs font-bold transition-colors ${authMode === 'login' ? 'bg-indigo-600 text-white' : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'}`;
    regTab.className = `flex-1 py-2 rounded-xl text-xs font-bold transition-colors ${authMode === 'register' ? 'bg-indigo-600 text-white' : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'}`;
  }
}

async function handleGoogleLogin() {
  try {
    await signInWithGoogle();
  } catch (err) {
    showToast('Lỗi đăng nhập Google: ' + err.message, 'error');
  }
}

async function handleEmailAuthSubmit(e) {
  e.preventDefault();
  const email = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;
  const displayName = document.getElementById('auth-display-name').value.trim();

  if (!email || password.length < 6) {
    showToast('Vui lòng nhập email hợp lệ và mật khẩu từ 6 ký tự trở lên.', 'warning');
    return;
  }

  try {
    if (authMode === 'register') {
      await registerWithEmail(email, password, displayName);
      showToast('Đăng ký thành công!');
    } else {
      await signInWithEmail(email, password);
      showToast('Đăng nhập thành công!');
    }
  } catch (err) {
    showToast('Lỗi xác thực: ' + err.message, 'error');
  }
}

async function handleLogout() {
  stopQuizTimer();
  state.activeQuiz = null;
  loadedUid = null;
  await logoutFirebase();
  showToast('Đã đăng xuất tài khoản.', 'info');
}

/* ==================== QUIZ LAUNCH HELPERS ==================== */

function readShuffleOptions() {
  const sq = document.getElementById('opt-shuffle-questions');
  const so = document.getElementById('opt-shuffle-options');
  return {
    shuffleQuestions: sq ? sq.checked : true,
    shuffleOptions: so ? so.checked : true
  };
}

function launchSubjectQuiz(subjectId, mode) {
  const { shuffleQuestions, shuffleOptions } = readShuffleOptions();
  const ok = startQuiz({
    mode,
    subjectId,
    chapterIds: [],
    count: 0,
    shuffleQuestions,
    shuffleOptions
  });
  if (ok) switchView('quiz');
}

function launchChapterQuiz(subjectId, chapterId, mode) {
  const { shuffleQuestions, shuffleOptions } = readShuffleOptions();
  const ok = startQuiz({
    mode,
    subjectId,
    chapterIds: [chapterId],
    count: 0,
    shuffleQuestions,
    shuffleOptions
  });
  if (ok) switchView('quiz');
}

function startMistakeDrill(subjectId = null) {
  const ok = startQuiz({
    mode: 'mistakes',
    subjectId,
    chapterIds: [],
    count: 0,
    shuffleQuestions: true,
    shuffleOptions: true
  });
  if (ok) switchView('quiz');
}

function openExamSetupModal(subjectId) {
  const sub = getSubjectById(subjectId);
  const allQs = getQuestionsBySubject(subjectId);
  if (!sub || allQs.length === 0) {
    showToast('Môn học này chưa có câu hỏi để thi thử.', 'warning');
    return;
  }

  document.getElementById('exam-setup-subject-id').value = subjectId;
  document.getElementById('exam-setup-count').value = Math.min(40, allQs.length);
  document.getElementById('exam-setup-count').max = allQs.length;
  document.getElementById('exam-setup-duration').value = Math.max(10, Math.ceil(allQs.length * 0.8));

  const chBox = document.getElementById('exam-setup-chapters');
  const chapters = sub.chapters || [];
  const hasGeneral = allQs.some(q => !q.chapterId || q.chapterId === 'general');

  const rows = chapters.map(c => {
    const cnt = allQs.filter(q => q.chapterId === c.id).length;
    return `
      <label class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs cursor-pointer">
        <span class="flex items-center gap-2 font-semibold">
          <input type="checkbox" class="exam-ch-pick rounded text-indigo-600" value="${c.id}" checked />
          <span>${escapeHTML(c.name)}</span>
        </span>
        <span class="text-slate-400">${cnt} câu</span>
      </label>
    `;
  });
  if (hasGeneral) {
    const cnt = allQs.filter(q => !q.chapterId || q.chapterId === 'general').length;
    rows.push(`
      <label class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs cursor-pointer">
        <span class="flex items-center gap-2 font-semibold">
          <input type="checkbox" class="exam-ch-pick rounded text-indigo-600" value="general" checked />
          <span>Tổng hợp / Chung</span>
        </span>
        <span class="text-slate-400">${cnt} câu</span>
      </label>
    `);
  }
  chBox.innerHTML = rows.join('');
  openModal('modal-exam-setup');
}

function startExamFromModal(e) {
  e.preventDefault();
  const subjectId = document.getElementById('exam-setup-subject-id').value;
  const count = Number(document.getElementById('exam-setup-count').value) || 20;
  const durationMins = Number(document.getElementById('exam-setup-duration').value) || 20;
  const chapterIds = [...document.querySelectorAll('.exam-ch-pick:checked')].map(el => el.value);

  if (chapterIds.length === 0) {
    showToast('Vui lòng chọn ít nhất 1 chương.', 'warning');
    return;
  }

  closeModal('modal-exam-setup');
  const ok = startQuiz({
    mode: 'exam',
    subjectId,
    chapterIds,
    count,
    durationMins,
    shuffleQuestions: true,
    shuffleOptions: true
  });
  if (ok) switchView('quiz');
}

function openReportModal(questionId) {
  const q = state.questions.find(item => item.id === questionId);
  if (!q) return;
  document.getElementById('report-q-id').value = q.id;
  document.getElementById('report-q-preview').textContent = q.prompt;
  document.getElementById('report-reason').value = 'Sai đáp án đúng';
  document.getElementById('report-detail').value = '';
  openModal('modal-report-question');
}

async function submitQuestionReport(e) {
  e.preventDefault();
  if (!state.user) return;
  const questionId = document.getElementById('report-q-id').value;
  const q = state.questions.find(item => item.id === questionId);
  if (!q) return;
  const sub = getSubjectById(q.subjectId);
  const reason = document.getElementById('report-reason').value;
  const detail = document.getElementById('report-detail').value.trim();

  try {
    const saved = await createQuestionReport({
      questionId: q.id,
      subjectId: q.subjectId,
      subjectName: sub?.name || '',
      questionPrompt: q.prompt,
      reason,
      detail,
      reporterUid: state.user.uid,
      reporterEmail: state.user.email || '',
      reporterName: state.user.displayName || ''
    });
    if (state.isAdmin) {
      state.reports.unshift(saved);
      updateAdminReportsBadge();
    }
    closeModal('modal-report-question');
    showToast('Đã gửi báo lỗi cho Admin! Cảm ơn bạn đã đóng góp.');
  } catch (err) {
    showToast('Không thể gửi báo lỗi: ' + err.message, 'error');
  }
}

async function installPWA() {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  const choice = await deferredInstallPrompt.userChoice.catch(() => null);
  deferredInstallPrompt = null;
  document.getElementById('btn-install-pwa')?.classList.add('hidden');
  if (choice && choice.outcome === 'accepted') {
    showToast('Đã cài đặt UniQuiz lên thiết bị!');
  }
}

/* ==================== GLOBAL BINDINGS ==================== */

Object.assign(window, {
  uqAuthGoogle: handleGoogleLogin,
  uqSetAuthMode: setAuthMode,
  uqSubmitEmailAuth: handleEmailAuthSubmit,
  uqLogout: handleLogout,
  uqToggleTheme: toggleTheme,
  uqSwitchView: switchView,
  uqRefreshCloudData: () => loadCloudData(true),
  uqCloseModal: closeModal,
  uqConfirmResolve: resolveConfirmModal,

  uqOpenSubject: subjectId => {
    state.activeSubjectId = subjectId;
    state.subjectSubTab = 'chapters';
    switchView('subject');
  },
  uqSetSubjectSubTab: tab => {
    state.subjectSubTab = tab;
    renderSubjectDetail();
  },
  uqSetHistoryFilter: subjectId => {
    state.historyFilterSubjectId = subjectId;
    renderHistory();
  },
  uqLaunchSubjectQuiz: launchSubjectQuiz,
  uqLaunchChapterQuiz: launchChapterQuiz,
  uqOpenExamSetupModal: openExamSetupModal,
  uqStartExamFromModal: startExamFromModal,
  uqStartMistakeDrill: startMistakeDrill,
  uqOpenAdminForSubject: subjectId => {
    state.adminSelectedSubjectId = subjectId;
    switchView('admin');
  },

  uqExitQuiz: () => {
    exitQuiz();
  },
  uqSelectOption: selectQuizOption,
  uqCheckCurrent: checkCurrentQuestion,
  uqGoToIndex: goToQuizIndex,
  uqToggleFlag: toggleFlagQuestion,
  uqToggleStar: toggleStarQuestion,
  uqConfirmSubmitExam: () => {
    openConfirmModal('Nộp bài thi thử?', 'Hệ thống sẽ chấm điểm và lưu kết quả vào lịch sử cá nhân của bạn.', () => {
      submitExamQuiz();
    });
  },
  uqFinishPractice: finishPracticeSession,
  uqFlipFlashcard: flipFlashcard,
  uqRateFlashcard: rateFlashcard,
  uqRetryQuiz: retryQuizSameSettings,
  uqDrillMistakes: subjectId => startMistakeDrill(subjectId),

  uqAdminSelectSubject: subjectId => {
    state.adminSelectedSubjectId = subjectId;
    state.adminQuestionFilter.chapterId = 'all';
    clearSelectedAdminQuestions();
  },
  uqAdminSetSubTab: tab => {
    state.adminSubTab = tab;
    clearSelectedAdminQuestions();
  },
  uqAdminSetQuestionSearch: val => {
    state.adminQuestionFilter.search = val;
    renderAdminStudio();
  },
  uqAdminSetQuestionChapter: val => {
    state.adminQuestionFilter.chapterId = val;
    renderAdminStudio();
  },
  uqAdminOpenSubjectModal: openAdminSubjectModal,
  uqAdminSaveSubject: saveAdminSubjectForm,
  uqAdminTogglePublish: togglePublishSubject,
  uqAdminDeleteSubject: deleteAdminSubject,
  uqAdminAddChapter: addAdminChapter,
  uqAdminDeleteChapter: deleteAdminChapter,
  uqAdminOpenMaterialModal: openAdminMaterialModal,
  uqAdminSaveMaterial: saveAdminMaterialForm,
  uqAdminDeleteMaterial: deleteAdminMaterial,
  uqAdminOpenQuestionModal: openAdminQuestionModal,
  uqAdminOnQuestionTypeChange: onAdminQuestionTypeChange,
  uqAdminAddOptionRow: addAdminOptionRow,
  uqAdminRemoveOptionRow: removeAdminOptionRow,
  uqAdminUpdateQuestionPreview: updateQuestionLivePreview,
  uqAdminUpdateQuestionImagePreview: updateAdminQuestionImagePreview,
  uqAdminClearQuestionImage: clearAdminQuestionImage,
  uqAdminQuestionImageFile: handleAdminQuestionImageFile,
  uqAdminSaveQuestion: saveAdminQuestionForm,
  uqAdminDeleteQuestion: deleteAdminQuestion,
  uqAdminOpenBulkModal: openAdminBulkModal,
  uqAdminPreviewBulk: previewAdminBulk,
  uqAdminSaveBulk: saveAdminBulk,
  uqAdminBulkDragOver: handleBulkDragOver,
  uqAdminBulkDragLeave: handleBulkDragLeave,
  uqAdminBulkDrop: handleBulkDrop,
  uqAdminBulkFileChange: handleBulkFileChange,
  uqAdminBulkChapterChanged: handleBulkChapterChanged,
  uqAdminBulkToggleAnswer: toggleBulkAnswerOption,
  uqAdminBulkToggleInclude: toggleBulkIncludeItem,
  uqAdminBulkToggleSkipDups: toggleBulkSkipDups,
  uqAdminBulkToggleMcqOnly: toggleBulkMcqOnly,
  uqAdminBulkApplyQuickKey: applyQuickAnswerKey,
  uqAdminBulkRunPdfGemini: runBulkPdfGemini,
  uqAdminBulkRunPdfOCR: runBulkPdfOCR,
  uqAdminBulkUploadItemImage: triggerBulkItemImageUpload,
  uqAdminBulkItemImageChange: handleBulkItemImageChange,
  uqAdminBulkRemoveItemImage: removeBulkItemImage,
  uqAdminBulkOpenCropModal: openBulkPdfCropModal,
  uqAdminPdfCropPage: changePdfCropPage,
  uqAdminPdfCropConfirm: confirmPdfCropSelection,
  uqAdminDownloadTemplate: downloadBulkTemplate,
  uqAdminOpenAIModal: openAdminAIModal,
  uqAdminSaveGeminiKey: saveAdminGeminiKey,
  uqAdminRunAI: runAdminAIGenerate,
  uqAdminSaveAI: saveAdminAIQuestions,
  uqAdminExportJSON: exportAdminJSON,
  uqAdminImportJSON: importAdminJSON,
  uqAdminCopyGuideSnippet: copyAdminGuideSnippet,
  uqAdminToggleSelectQuestion: toggleSelectAdminQuestion,
  uqAdminToggleSelectAll: toggleSelectAllAdminQuestions,
  uqAdminClearSelection: clearSelectedAdminQuestions,
  uqAdminBulkMoveChapter: bulkMoveSelectedQuestions,
  uqAdminBulkSetDifficulty: bulkChangeSelectedDifficulty,
  uqAdminBulkDelete: bulkDeleteSelectedQuestions,
  uqAdminSetTopTab: setAdminTopTab,
  uqAdminSetReportFilter: setAdminReportFilter,
  uqAdminOpenQuestionFromReport: openQuestionFromReport,
  uqAdminToggleReportStatus: toggleAdminReportStatus,
  uqAdminDeleteReport: deleteAdminReportItem,
  uqOpenReportModal: openReportModal,
  uqSubmitReport: submitQuestionReport,
  uqInstallPWA: installPWA
});

/* ==================== BOOTSTRAP ==================== */

window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  deferredInstallPrompt = e;
  document.getElementById('btn-install-pwa')?.classList.remove('hidden');
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  document.getElementById('btn-install-pwa')?.classList.add('hidden');
});

window.addEventListener('DOMContentLoaded', async () => {
  if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.protocol === 'http:')) {
    navigator.serviceWorker.register('./sw.js').catch(err => {
      console.warn('SW registration skipped:', err);
    });
  }
  applyTheme();
  setAuthMode('login');

  initQuizEngine({
    onToast: showToast,
    onExit: () => switchView(state.activeSubjectId ? 'subject' : 'dashboard')
  });

  initAdminUI({
    onToast: showToast,
    onConfirm: openConfirmModal,
    onOpenModal: openModal,
    onCloseModal: closeModal,
    onDataChanged: (reloadFromCloud = false) => {
      if (reloadFromCloud) loadCloudData(false);
      else renderAdminStudio();
    }
  });

  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      document.querySelectorAll('.modal:not(.hidden)').forEach(m => closeModal(m.id));
    }
  });

  window.addEventListener('paste', handleAdminModalImagePaste);

  if (!isFirebaseConfigured()) {
    const warn = document.getElementById('auth-config-warning');
    if (warn) warn.classList.remove('hidden');
    if (window.lucide) window.lucide.createIcons();
    return;
  }

  try {
    await initFirebase(async user => {
      state.user = user;
      state.isAdmin = Boolean(user && isAdminEmail(user.email));
      updateShellVisibility();

      if (user) {
        if (loadedUid !== user.uid) {
          loadedUid = user.uid;
          switchView('dashboard');
          await loadCloudData(false);
        }
      } else {
        loadedUid = null;
        state.subjects = [];
        state.questions = [];
        state.reports = [];
        state.progress = { questionStats: {}, examHistory: [] };
        updateAdminReportsBadge();
      }
      if (window.lucide) window.lucide.createIcons();
    });
  } catch (err) {
    console.error(err);
    showToast('Không thể kết nối Firebase: ' + err.message, 'error');
  }

  if (window.lucide) window.lucide.createIcons();
});
