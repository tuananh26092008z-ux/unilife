/**
 * CẤU HÌNH UNIQUIZ
 * 1. Dán đối tượng firebaseConfig từ Firebase Console -> Project Settings -> Your apps.
 *    (Có thể dùng chung project Firebase với UniLife mà không ảnh hưởng dữ liệu UniLife.)
 * 2. Điền chính xác email Google / Email đăng nhập của bạn vào ADMIN_EMAILS.
 * 3. Đừng quên điền cùng email này vào file firestore.rules rồi Publish trên Firebase Console.
 */
export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyD116yEvU2YHSXa4Bu0uxOg5zGPS61VzN4',
  authDomain: 'unilife-c2dd1.firebaseapp.com',
  projectId: 'unilife-c2dd1',
  storageBucket: 'unilife-c2dd1.firebasestorage.app',
  messagingSenderId: '145721123000',
  appId: '1:145721123000:web:9d1d84e00e75f62890144d'
};

export const ADMIN_EMAILS = [
  'tuananh26092008z@gmail.com'
];

export const GEMINI_KEY_STORAGE = 'uniquiz_admin_gemini_key_v1';
export const THEME_STORAGE = 'uniquiz_theme_v1';
export const UNILIFE_FB_CONFIG_KEY = 'unilife_firebase_config_v1';

export function getEffectiveFirebaseConfig() {
  const hasInlineConfig = Boolean(
    FIREBASE_CONFIG &&
    FIREBASE_CONFIG.apiKey &&
    !String(FIREBASE_CONFIG.apiKey).startsWith('YOUR_') &&
    FIREBASE_CONFIG.projectId &&
    !String(FIREBASE_CONFIG.projectId).startsWith('YOUR_')
  );
  if (hasInlineConfig) {
    return FIREBASE_CONFIG;
  }

  // Fallback: nếu mở trên cùng domain với UniLife và đã lưu config ở localStorage
  try {
    const raw = localStorage.getItem(UNILIFE_FB_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.apiKey && parsed.projectId) {
        return parsed;
      }
    }
  } catch (_) {}

  return null;
}

export function isFirebaseConfigured() {
  return Boolean(getEffectiveFirebaseConfig());
}

export function isAdminEmail(email) {
  if (!email) return false;
  const normalized = String(email).trim().toLowerCase();
  return ADMIN_EMAILS.some(item => String(item).trim().toLowerCase() === normalized);
}
