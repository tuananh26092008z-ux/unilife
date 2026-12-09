import { getEffectiveFirebaseConfig } from './config.js';
import { generateId } from './state.js';

const FB_CDN = 'https://www.gstatic.com/firebasejs/11.6.1';

let fbModules = null;
let fbApp = null;
let fbAuth = null;
let fbDb = null;
let fbAuthUnsub = null;

async function ensureModules() {
  if (!fbModules) {
    const [appMod, authMod, fsMod] = await Promise.all([
      import(`${FB_CDN}/firebase-app.js`),
      import(`${FB_CDN}/firebase-auth.js`),
      import(`${FB_CDN}/firebase-firestore.js`)
    ]);
    fbModules = { ...appMod, ...authMod, ...fsMod };
  }
  return fbModules;
}

export async function initFirebase(onAuthChange) {
  const cfg = getEffectiveFirebaseConfig();
  if (!cfg) {
    return { configured: false };
  }

  const mods = await ensureModules();
  if (fbAuthUnsub) {
    fbAuthUnsub();
    fbAuthUnsub = null;
  }

  const existing = mods.getApps().find(a => a.name === 'uniquiz-app');
  if (existing) {
    await mods.deleteApp(existing);
  }

  fbApp = mods.initializeApp(cfg, 'uniquiz-app');
  try {
    fbAuth = mods.initializeAuth(fbApp, {
      persistence: [mods.indexedDBLocalPersistence, mods.browserLocalPersistence],
      popupRedirectResolver: mods.browserPopupRedirectResolver
    });
  } catch (_) {
    fbAuth = mods.getAuth(fbApp);
  }
  fbDb = mods.getFirestore(fbApp);

  fbAuthUnsub = mods.onAuthStateChanged(fbAuth, user => {
    if (typeof onAuthChange === 'function') {
      onAuthChange(user || null);
    }
  });

  if (typeof fbAuth.authStateReady === 'function') {
    await fbAuth.authStateReady();
  }

  return { configured: true, user: fbAuth.currentUser || null };
}

export async function signInWithGoogle() {
  if (!fbAuth || !fbModules) throw new Error('Firebase chưa được khởi tạo.');
  if (window.location.protocol === 'file:') {
    throw new Error('Đăng nhập Google chỉ hoạt động trên http/https (GitHub Pages hoặc localhost). Hãy dùng Email/Mật khẩu nếu mở file trực tiếp.');
  }
  const provider = new fbModules.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await fbModules.signInWithPopup(fbAuth, provider);
  return cred.user;
}

export async function signInWithEmail(email, password) {
  if (!fbAuth || !fbModules) throw new Error('Firebase chưa được khởi tạo.');
  const cred = await fbModules.signInWithEmailAndPassword(fbAuth, email, password);
  return cred.user;
}

export async function registerWithEmail(email, password, displayName = '') {
  if (!fbAuth || !fbModules) throw new Error('Firebase chưa được khởi tạo.');
  const cred = await fbModules.createUserWithEmailAndPassword(fbAuth, email, password);
  if (displayName.trim() && cred.user) {
    try {
      await fbModules.updateProfile(cred.user, { displayName: displayName.trim() });
    } catch (_) {}
  }
  return cred.user;
}

export async function logoutFirebase() {
  if (!fbAuth || !fbModules) return;
  await fbModules.signOut(fbAuth);
}

/* ==================== FIRESTORE READS ==================== */

export async function fetchSubjects(isAdmin) {
  if (!fbDb || !fbModules) return [];
  const colRef = fbModules.collection(fbDb, 'uniquiz_subjects');
  const q = isAdmin
    ? colRef
    : fbModules.query(colRef, fbModules.where('published', '==', true));
  const snap = await fbModules.getDocs(q);
  const items = snap.docs.map(d => ({
    id: d.id,
    ...d.data(),
    chapters: Array.isArray(d.data().chapters) ? d.data().chapters : [],
    materials: Array.isArray(d.data().materials) ? d.data().materials : []
  }));
  items.sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || (a.createdAt || 0) - (b.createdAt || 0));
  return items;
}

export async function fetchQuestions(subjectId = null) {
  if (!fbDb || !fbModules) return [];
  const colRef = fbModules.collection(fbDb, 'uniquiz_questions');
  const q = subjectId
    ? fbModules.query(colRef, fbModules.where('subjectId', '==', subjectId))
    : colRef;
  const snap = await fbModules.getDocs(q);
  const items = snap.docs.map(d => ({
    id: d.id,
    ...d.data(),
    options: Array.isArray(d.data().options) ? d.data().options : [],
    correctIndices: Array.isArray(d.data().correctIndices) ? d.data().correctIndices : [0]
  }));
  items.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  return items;
}

export async function fetchUserProgress(uid) {
  if (!fbDb || !fbModules || !uid) {
    return { questionStats: {}, examHistory: [] };
  }
  const ref = fbModules.doc(fbDb, 'uniquiz_progress', uid);
  const snap = await fbModules.getDoc(ref);
  if (!snap.exists()) {
    return { questionStats: {}, examHistory: [] };
  }
  const data = snap.data();
  return {
    questionStats: data.questionStats && typeof data.questionStats === 'object' ? data.questionStats : {},
    examHistory: Array.isArray(data.examHistory) ? data.examHistory : []
  };
}

/* ==================== FIRESTORE WRITES ==================== */

export async function saveUserProgress(uid, progress) {
  if (!fbDb || !fbModules || !uid) return;
  const ref = fbModules.doc(fbDb, 'uniquiz_progress', uid);
  const trimmedHistory = Array.isArray(progress.examHistory)
    ? progress.examHistory.slice(0, 100)
    : [];
  await fbModules.setDoc(
    ref,
    {
      questionStats: progress.questionStats || {},
      examHistory: trimmedHistory,
      updatedAt: Date.now()
    },
    { merge: true }
  );
}

export async function upsertSubject(subject) {
  if (!fbDb || !fbModules) throw new Error('Firestore chưa sẵn sàng.');
  const id = subject.id || generateId('sub');
  const now = Date.now();
  const payload = {
    code: String(subject.code || '').trim(),
    name: String(subject.name || '').trim(),
    description: String(subject.description || '').trim(),
    color: subject.color || 'indigo',
    published: Boolean(subject.published),
    chapters: Array.isArray(subject.chapters) ? subject.chapters : [],
    materials: Array.isArray(subject.materials) ? subject.materials : [],
    order: Number(subject.order) || 1,
    createdAt: Number(subject.createdAt) || now,
    updatedAt: now
  };
  const ref = fbModules.doc(fbDb, 'uniquiz_subjects', id);
  await fbModules.setDoc(ref, payload, { merge: true });
  return { id, ...payload };
}

export async function deleteSubjectAndQuestions(subjectId) {
  if (!fbDb || !fbModules || !subjectId) return;
  // Xóa câu hỏi thuộc môn trước theo lô 400
  const qs = await fetchQuestions(subjectId);
  for (let i = 0; i < qs.length; i += 400) {
    const batch = fbModules.writeBatch(fbDb);
    const slice = qs.slice(i, i + 400);
    slice.forEach(q => {
      batch.delete(fbModules.doc(fbDb, 'uniquiz_questions', q.id));
    });
    await batch.commit();
  }
  await fbModules.deleteDoc(fbModules.doc(fbDb, 'uniquiz_subjects', subjectId));
}

export async function upsertQuestion(question) {
  if (!fbDb || !fbModules) throw new Error('Firestore chưa sẵn sàng.');
  const id = question.id || generateId('q');
  const now = Date.now();
  const payload = {
    subjectId: String(question.subjectId || ''),
    chapterId: String(question.chapterId || 'general'),
    type: question.type === 'multiple' ? 'multiple' : 'single',
    prompt: String(question.prompt || '').trim(),
    imageUrl: String(question.imageUrl || '').trim(),
    options: Array.isArray(question.options) ? question.options.map(o => String(o).trim()) : [],
    correctIndices: Array.isArray(question.correctIndices)
      ? [...new Set(question.correctIndices.map(Number).filter(n => Number.isInteger(n) && n >= 0))].sort((a, b) => a - b)
      : [0],
    explanation: String(question.explanation || '').trim(),
    difficulty: ['easy', 'medium', 'hard'].includes(question.difficulty) ? question.difficulty : 'medium',
    createdAt: Number(question.createdAt) || now,
    updatedAt: now
  };
  const ref = fbModules.doc(fbDb, 'uniquiz_questions', id);
  await fbModules.setDoc(ref, payload, { merge: true });
  return { id, ...payload };
}

export async function upsertQuestionsBatch(questions) {
  if (!fbDb || !fbModules) throw new Error('Firestore chưa sẵn sàng.');
  const saved = [];
  const baseNow = Date.now();
  for (let i = 0; i < questions.length; i += 400) {
    const batch = fbModules.writeBatch(fbDb);
    const slice = questions.slice(i, i + 400);
    slice.forEach((question, offset) => {
      const id = question.id || generateId('q');
      const now = baseNow + i + offset;
      const payload = {
        subjectId: String(question.subjectId || ''),
        chapterId: String(question.chapterId || 'general'),
        type: question.type === 'multiple' ? 'multiple' : 'single',
        prompt: String(question.prompt || '').trim(),
        imageUrl: String(question.imageUrl || '').trim(),
        options: Array.isArray(question.options) ? question.options.map(o => String(o).trim()) : [],
        correctIndices: Array.isArray(question.correctIndices)
          ? [...new Set(question.correctIndices.map(Number).filter(n => Number.isInteger(n) && n >= 0))].sort((a, b) => a - b)
          : [0],
        explanation: String(question.explanation || '').trim(),
        difficulty: ['easy', 'medium', 'hard'].includes(question.difficulty) ? question.difficulty : 'medium',
        createdAt: Number(question.createdAt) || now,
        updatedAt: now
      };
      batch.set(fbModules.doc(fbDb, 'uniquiz_questions', id), payload, { merge: true });
      saved.push({ id, ...payload });
    });
    await batch.commit();
  }
  return saved;
}

export async function deleteQuestionDoc(questionId) {
  if (!fbDb || !fbModules || !questionId) return;
  await fbModules.deleteDoc(fbModules.doc(fbDb, 'uniquiz_questions', questionId));
}

export async function deleteQuestionsBatch(questionIds = []) {
  if (!fbDb || !fbModules || questionIds.length === 0) return;
  for (let i = 0; i < questionIds.length; i += 400) {
    const batch = fbModules.writeBatch(fbDb);
    const slice = questionIds.slice(i, i + 400);
    slice.forEach(id => {
      batch.delete(fbModules.doc(fbDb, 'uniquiz_questions', id));
    });
    await batch.commit();
  }
}

export async function updateQuestionsBatch(questionIds = [], patch = {}) {
  if (!fbDb || !fbModules || questionIds.length === 0) return;
  const now = Date.now();
  const safePatch = { ...patch, updatedAt: now };
  for (let i = 0; i < questionIds.length; i += 400) {
    const batch = fbModules.writeBatch(fbDb);
    const slice = questionIds.slice(i, i + 400);
    slice.forEach(id => {
      batch.set(fbModules.doc(fbDb, 'uniquiz_questions', id), safePatch, { merge: true });
    });
    await batch.commit();
  }
}

/* ==================== QUESTION ERROR REPORTS ==================== */

export async function createQuestionReport(report) {
  if (!fbDb || !fbModules) throw new Error('Firestore chưa sẵn sàng.');
  const id = report.id || generateId('rep');
  const now = Date.now();
  const payload = {
    questionId: String(report.questionId || ''),
    subjectId: String(report.subjectId || ''),
    subjectName: String(report.subjectName || ''),
    questionPrompt: String(report.questionPrompt || '').slice(0, 240),
    reason: String(report.reason || 'Khác'),
    detail: String(report.detail || '').trim(),
    reporterUid: String(report.reporterUid || ''),
    reporterEmail: String(report.reporterEmail || ''),
    reporterName: String(report.reporterName || ''),
    status: 'open',
    createdAt: now,
    resolvedAt: 0
  };
  await fbModules.setDoc(fbModules.doc(fbDb, 'uniquiz_reports', id), payload);
  return { id, ...payload };
}

export async function fetchQuestionReports() {
  if (!fbDb || !fbModules) return [];
  const snap = await fbModules.getDocs(fbModules.collection(fbDb, 'uniquiz_reports'));
  const items = snap.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));
  items.sort((a, b) => {
    const aOpen = a.status !== 'resolved' ? 0 : 1;
    const bOpen = b.status !== 'resolved' ? 0 : 1;
    if (aOpen !== bOpen) return aOpen - bOpen;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
  return items;
}

export async function updateQuestionReportStatus(reportId, status) {
  if (!fbDb || !fbModules || !reportId) return;
  const resolvedAt = status === 'resolved' ? Date.now() : 0;
  await fbModules.setDoc(
    fbModules.doc(fbDb, 'uniquiz_reports', reportId),
    { status, resolvedAt },
    { merge: true }
  );
}

export async function deleteQuestionReport(reportId) {
  if (!fbDb || !fbModules || !reportId) return;
  await fbModules.deleteDoc(fbModules.doc(fbDb, 'uniquiz_reports', reportId));
}
