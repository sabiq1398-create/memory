import { onAuthStateChanged, signInWithPopup, signOut, type User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  doc,
  getCountFromServer,
  getDoc,
  getDocFromCache,
  getDocs,
  getDocsFromCache,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import * as XLSX from 'xlsx';
import { registerSW } from 'virtual:pwa-register';
import {
  applyAuthPersistence,
  auth,
  commitWithOfflineSupport,
  db,
  googleProvider,
  handleFirestoreError,
  isOfflineFirestoreError,
  OperationType,
  syncPendingWrites,
} from './firebase';
import {
  clearSessionSnapshot,
  compressImageFile,
  deleteLocalPhotos,
  loadLocalAppData,
  loadLocalPhotos,
  loadLocalProfile,
  loadSessionSnapshot,
  removeImageBackground,
  saveLocalAppData,
  saveLocalPhotos,
  saveLocalProfile,
  saveSessionSnapshot,
} from './offlineCache';

interface AppUser {
  id: string;
  uid: string;
  email: string;
  full_name: string | null;
  avatar_url: string | null;
  role: 'admin' | 'user';
  active_device_id: string | null;
  active_device_info: string | null;
  last_active_at: string;
  created_at: string;
  address: string | null;
  instagram: string | null;
  whatsapp: string | null;
  bio: string | null;
}

interface GalleryItem {
  id: string;
  name: string;
  slug: string | null;
  sort_order: number;
  visibility?: string;
  created_by?: string;
  created_at?: string;
}

interface MemoryItem {
  id: string;
  user_id: string;
  image_url: string;
  caption: string | null;
  name: string | null;
  birth_info: string | null;
  full_address: string | null;
  message: string | null;
  address: string | null;
  instagram: string | null;
  whatsapp: string | null;
  bio: string | null;
  memory_type: 'individu' | 'bersama';
  gallery_id: string;
  photo_count: number;
  photos?: string[];
  created_at: string;
  updated_at?: string;
  hasPendingWrites?: boolean;
}

interface ActivityLogItem {
  id: string;
  user_id: string;
  user_email: string | null;
  user_name: string | null;
  action: string;
  metadata: Record<string, unknown>;
  device_info: string | null;
  created_at: string;
}

interface ImportRow {
  name: string;
  birth_info: string | null;
  full_address: string | null;
  message: string | null;
  instagram: string | null;
  whatsapp: string | null;
}

const BOOTSTRAP_ADMIN_EMAIL = 'sabiq1398@gmail.com';

const TRANSPARENT_PLACEHOLDER_SVG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160" fill="none">' +
      '<circle cx="80" cy="80" r="56" fill="rgba(128,164,148,0.14)" stroke="rgba(128,164,148,0.28)" stroke-width="2"/>' +
      '<circle cx="80" cy="64" r="18" stroke="rgba(110,148,132,0.7)" stroke-width="4"/>' +
      '<path d="M48 112c6-16 18-24 32-24s26 8 32 24" stroke="rgba(110,148,132,0.7)" stroke-width="4" stroke-linecap="round"/>' +
    '</svg>'
  );

const PLACEHOLDER = {
  image: TRANSPARENT_PLACEHOLDER_SVG,
  avatar: (name = 'U') =>
    `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=356d56&color=fff&size=128`,
  logEmpty: 'Tidak ada log',
  galleryEmpty: 'Belum ada memori. Yuk tambahkan!',
};

const DEFAULT_GALLERIES: GalleryItem[] = [
  { id: 'individu', name: 'Galeri Individu', slug: 'individu', sort_order: 0 },
  { id: 'bersama', name: 'Galeri Kenangan', slug: 'bersama', sort_order: 1 },
];

const state: {
  user: AppUser | null;
  memories: MemoryItem[];
  galleries: GalleryItem[];
  activeGalleryId: string | null;
  heartbeat: number | null;
  galleryQuery: string;
  galleryRegion: string;
  unsubGalleries: Unsubscribe | null;
  unsubMemories: Unsubscribe | null;
  isOffline: boolean;
} = {
  user: null,
  memories: [],
  galleries: [],
  activeGalleryId: null,
  heartbeat: null,
  galleryQuery: '',
  galleryRegion: '',
  unsubGalleries: null,
  unsubMemories: null,
  isOffline: !navigator.onLine,
};

const LS = {
  device: 'memori_device_id',
  rememberSession: 'nahla_remember_session',
  activeSession: 'nahla_active_session',
};

const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;
const $$ = <T extends Element = Element>(sel: string, root: Document | Element = document): T[] =>
  [...root.querySelectorAll<T>(sel)];

const toIsoString = (val: unknown): string => {
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (val && typeof (val as { toDate?: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string' && val) return val;
  return new Date().toISOString();
};

const generateDocId = (): string => crypto.randomUUID().replace(/-/g, '');

// =========================================
// SERVICE WORKER, PWA INSTALL & APP UPDATES
// =========================================
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

let updateServiceWorker: ((reloadPage?: boolean) => Promise<void>) | null = null;
let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;

const showAppUpdate = () => $('app-update-banner')?.classList.remove('hidden');

const syncOfflineIndicator = () => {
  const indicator = document.getElementById('offline-indicator');
  if (!indicator) return;
  indicator.classList.toggle('hidden', navigator.onLine);
};

const cleanupLegacyServiceWorker = async () => {
  if (!('serviceWorker' in navigator)) return;
  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(
      registrations
        .filter((reg) => {
          const url = reg.active?.scriptURL || reg.waiting?.scriptURL || reg.installing?.scriptURL || '';
          return url.endsWith('/service-worker.js');
        })
        .map((reg) => reg.unregister())
    );
  } catch (error) {
    console.warn('Legacy service worker cleanup warning:', error);
  }
};

const setupAppUpdates = async () => {
  $('update-app-btn')?.addEventListener('click', async () => {
    const button = $<HTMLButtonElement>('update-app-btn');
    if (button) {
      button.disabled = true;
      button.textContent = 'Memuat versi baru...';
    }
    if (updateServiceWorker) {
      try {
        await updateServiceWorker(true);
        return;
      } catch (error) {
        console.warn('Service worker update failed:', error);
      }
    }
    window.location.reload();
  });

  await cleanupLegacyServiceWorker();

  updateServiceWorker = registerSW({
    immediate: true,
    onNeedRefresh() {
      showAppUpdate();
    },
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      const checkUpdate = () => {
        if (navigator.onLine) {
          registration.update().catch((err) => console.warn('SW update check warning:', err));
        }
      };
      window.addEventListener('focus', checkUpdate);
      window.addEventListener('online', checkUpdate);
      window.setInterval(checkUpdate, 5 * 60 * 1000);
    },
    onRegisterError(error) {
      console.warn('Service worker registration failed:', error);
    },
  });
};

const isStandaloneMode = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (window.navigator as Navigator & { standalone?: boolean }).standalone === true ||
  document.referrer.includes('android-app://');

const renderInstallGuideSteps = () => {
  const stepsEl = document.getElementById('pwa-install-steps');
  if (!stepsEl) return;

  const ua = navigator.userAgent || '';
  const isIos = /iphone|ipad|ipod/i.test(ua);
  const isInApp = /wv|fban|fbav|instagram|line|whatsapp|micromessenger/i.test(ua);
  const isEmbedded = window.self !== window.top;

  if (isInApp) {
    stepsEl.innerHTML =
      '<p>Link sedang dibuka di browser bawaan aplikasi (WhatsApp/Instagram), sehingga pemasangan aplikasi dibatasi.</p>' +
      '<ol>' +
      '<li>Ketuk ikon menu <strong>⋮</strong> atau <strong>Bagikan</strong> di pojok browser.</li>' +
      '<li>Pilih <strong>Buka di Chrome</strong> (Android) atau <strong>Buka di Safari</strong> (iPhone/iPad).</li>' +
      '<li>Setelah terbuka di Chrome/Safari, tekan tombol <strong>Pasang App</strong> lagi.</li>' +
      '</ol>';
    return;
  }

  if (isEmbedded) {
    stepsEl.innerHTML =
      '<p>Halaman ini sedang tampil di dalam bingkai pratinjau. Browser HP/Desktop hanya mengizinkan instalasi langsung dari tab utama.</p>' +
      '<ol>' +
      '<li>Buka tautan aplikasi ini langsung di tab baru <strong>Google Chrome</strong> (Android/Desktop) atau <strong>Safari</strong> (iPhone/iPad).</li>' +
      '<li>Lalu ketuk tombol <strong>Pasang App</strong> di kanan atas atau menu browser <strong>Tambahkan ke Layar Utama</strong>.</li>' +
      '</ol>';
    return;
  }

  if (isIos) {
    stepsEl.innerHTML =
      '<p>Ikuti langkah berikut di <strong>Safari</strong> untuk memasang NAHLA ke layar utama iPhone/iPad:</p>' +
      '<ol>' +
      '<li>Ketuk ikon <strong>Bagikan (Share)</strong> di bagian bawah/atas layar Safari.</li>' +
      '<li>Gulir ke bawah lalu pilih <strong>Tambahkan ke Layar Utama (Add to Home Screen)</strong>.</li>' +
      '<li>Ketuk <strong>Tambah (Add)</strong> di pojok kanan atas.</li>' +
      '</ol>';
    return;
  }

  stepsEl.innerHTML =
    '<p>Jika dialog instalasi otomatis belum muncul di Chrome/Edge, pasang secara manual dalam 3 langkah:</p>' +
    '<ol>' +
    '<li>Ketuk ikon menu <strong>⋮</strong> di pojok kanan atas browser.</li>' +
    '<li>Pilih <strong>Instal aplikasi</strong> atau <strong>Tambahkan ke layar utama</strong>.</li>' +
    '<li>Konfirmasi dengan menekan <strong>Instal / Tambahkan</strong>.</li>' +
    '</ol>';
};

const initPWAInstall = () => {
  const buttons = [
    document.getElementById('pwa-install-btn-auth'),
    document.getElementById('pwa-install-btn-nav'),
  ].filter((btn): btn is HTMLButtonElement => Boolean(btn));

  const installModal = document.getElementById('pwa-install-modal');
  const closeModal = () => installModal?.classList.add('hidden');

  const setInstallButtonsVisible = (visible: boolean) => {
    buttons.forEach((btn) => btn.classList.toggle('hidden', !visible));
  };

  if (isStandaloneMode()) {
    setInstallButtonsVisible(false);
    return;
  }

  setInstallButtonsVisible(true);

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event as BeforeInstallPromptEvent;
    if (!isStandaloneMode()) {
      setInstallButtonsVisible(true);
    }
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    setInstallButtonsVisible(false);
    closeModal();
    toast('NAHLA berhasil dipasang ke perangkatmu!', 'success', 4000);
  });

  window.matchMedia?.('(display-mode: standalone)')?.addEventListener?.('change', (e) => {
    if (e.matches) {
      setInstallButtonsVisible(false);
      closeModal();
    }
  });

  const handleInstallClick = async () => {
    if (deferredInstallPrompt) {
      try {
        await deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        deferredInstallPrompt = null;
        if (choice.outcome === 'accepted') {
          setInstallButtonsVisible(false);
        }
        return;
      } catch (err) {
        console.warn('Native PWA prompt error:', err);
      }
    }
    renderInstallGuideSteps();
    installModal?.classList.remove('hidden');
  };

  buttons.forEach((btn) => btn.addEventListener('click', handleInstallClick));
  document.getElementById('pwa-install-close')?.addEventListener('click', closeModal);
  document.getElementById('pwa-install-dismiss')?.addEventListener('click', closeModal);
  installModal?.addEventListener('click', (event) => {
    if (event.target === installModal) closeModal();
  });
};

// =========================================
// HELPERS & FORMATTING
// =========================================
const escapeHtml = (str: unknown) =>
  String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');

const MEMORY_ROW_ICONS = {
  title:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12V4.5A1.5 1.5 0 0 1 4.5 3H12l9 9-9 9-9-9Z"/><circle cx="7.6" cy="7.6" r="1.4"/></svg>',
  name: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  date: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="16" rx="3"/><path d="M8 3v4M16 3v4M3.5 10h17"/></svg>',
  address:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M19 10.5c0 5.2-7 11-7 11s-7-5.8-7-11a7 7 0 0 1 14 0Z"/><circle cx="12" cy="10.5" r="2.6"/></svg>',
  instagram:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="17" height="17" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.2" cy="6.8" r="1.1" fill="currentColor" stroke="none"/></svg>',
  whatsapp:
    '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"/></svg>',
  caption:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-8 8H7l-4 3V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8Z"/><path d="M8.5 10h7M8.5 14h4.5"/></svg>',
  photos:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="9" r="1.6"/><path d="m21 15.5-3.6-3.6a2 2 0 0 0-2.8 0L6 21"/></svg>',
};

const memoryRowIcon = (icon: keyof typeof MEMORY_ROW_ICONS, extraClass = '') =>
  `<span class="memory-card-row-icon${extraClass ? ` ${extraClass}` : ''}" aria-hidden="true">${MEMORY_ROW_ICONS[icon]}</span>`;

const getDeviceId = () => {
  let id = localStorage.getItem(LS.device);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(LS.device, id);
  }
  return id;
};

const getDeviceInfo = () => {
  const ua = navigator.userAgent;
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /Mac/.test(ua)
      ? 'macOS'
      : /Android/.test(ua)
        ? 'Android'
        : /iPhone|iPad/.test(ua)
          ? 'iOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : 'Unknown';
  const br = /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua)
      ? 'Chrome'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Unknown';
  return `${os} • ${br}`;
};

let toastTimer: number | undefined;
const toast = (msg: string, type: 'info' | 'success' | 'error' = 'info', ms = 3000) => {
  const el = $('toast');
  el.textContent = msg;
  el.className = `toast ${type}`;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.add('hidden'), ms);
};

const showLoading = () => $('loading').classList.remove('hidden');
const hideLoading = () => $('loading').classList.add('hidden');

const fmtDate = (d: string) =>
  new Date(d).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
const fmtDateTime = (d: string) => new Date(d).toLocaleString('id-ID');

const getInstagramUrl = (value: unknown): string | null => {
  const input = String(value || '').trim();
  if (!input) return null;
  let handle = input.replace(/^@/, '');
  if (/^(https?:\/\/)?(www\.)?instagram\.com\//i.test(input)) {
    try {
      const url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
      if (!['instagram.com', 'www.instagram.com'].includes(url.hostname.toLowerCase())) return null;
      handle = url.pathname.split('/').filter(Boolean)[0] || '';
    } catch {
      return null;
    }
  }
  return /^[a-zA-Z0-9._]{1,30}$/.test(handle) ? `https://www.instagram.com/${handle}/` : null;
};

const getWhatsAppUrl = (value: unknown): string | null => {
  const input = String(value || '').trim();
  if (!input) return null;
  let phone = input;
  if (/^(https?:\/\/)?(www\.)?wa\.me\//i.test(input)) {
    try {
      const url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
      if (!['wa.me', 'www.wa.me'].includes(url.hostname.toLowerCase())) return null;
      phone = url.pathname.split('/').filter(Boolean)[0] || '';
    } catch {
      return null;
    }
  }
  if (!/^[+\d\s().-]+$/.test(phone)) return null;
  let digits = phone.replace(/\D/g, '');
  if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
  return /^[1-9]\d{7,14}$/.test(digits) ? `https://wa.me/${digits}` : null;
};

const getMemoryRegion = (memory: MemoryItem): string => {
  const address = String(memory.full_address || memory.address || '').trim();
  const parts = address
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) return '';
  const lastPart = parts[parts.length - 1].replace(/[.]+$/, '').trim();
  if (/^indonesia$/i.test(lastPart) && parts.length > 1) {
    return parts[parts.length - 2].replace(/[.]+$/, '').trim();
  }
  return lastPart;
};

const getMemorySortTitle = (memory: MemoryItem) =>
  String(memory.name || memory.message || memory.caption || 'Album').trim();

const isPlaceholderImage = (src: string | null | undefined) =>
  !src || src.startsWith('data:image/svg+xml') || src.includes('placehold.co');

const isTransparentCutout = (src: string | null | undefined) =>
  Boolean(src && (src.startsWith('data:image/webp') || src.startsWith('data:image/png')));

const getCardImageClass = (src: string | null | undefined) => {
  if (isPlaceholderImage(src)) return 'is-placeholder';
  if (isTransparentCutout(src)) return 'is-cutout';
  return '';
};

const imgWithFallback = (src: string | null | undefined, alt = '') => {
  const resolvedSrc = !src || src.includes('placehold.co') ? PLACEHOLDER.image : src;
  const imgClass = getCardImageClass(resolvedSrc);
  return `<img class="${imgClass}" src="${escapeHtml(resolvedSrc)}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async"
    onerror="this.onerror=null;this.className='is-placeholder';this.src='${PLACEHOLDER.image}'" />`;
};

// =========================================
// ONLINE / OFFLINE SYNC LISTENERS
// =========================================
window.addEventListener('offline', () => {
  state.isOffline = true;
  syncOfflineIndicator();
  if (state.user) {
    toast('Offline: data tetap tersedia secara lokal dan perubahan akan sinkron saat online.', 'info', 4500);
  }
});

window.addEventListener('online', async () => {
  state.isOffline = false;
  syncOfflineIndicator();
  if (!state.user || !auth.currentUser) return;
  try {
    await syncPendingWrites();
    toast('Koneksi kembali — data lokal tersinkron ke Firebase.', 'success', 3500);
  } catch (err) {
    console.warn('Sync on reconnect warning:', err);
  }
});

// =========================================
// LOG ACTIVITY
// =========================================
const logActivity = async (action: string, metadata: Record<string, unknown> = {}) => {
  if (!state.user?.id || !auth.currentUser) return;
  const safeMeta: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(JSON.stringify(metadata));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      Object.entries(parsed)
        .slice(0, 20)
        .forEach(([k, v]) => {
          safeMeta[k] = v;
        });
    }
  } catch {
    // ignore
  }

  const logId = generateDocId();
  const path = `activity_logs/${logId}`;
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'activity_logs', logId), {
      user_id: state.user.id,
      user_email: (state.user.email || '').slice(0, 320),
      user_name: (state.user.full_name || '').slice(0, 120) || null,
      action: String(action).slice(0, 80),
      metadata: safeMeta,
      device_info: getDeviceInfo().slice(0, 200),
      created_at: serverTimestamp(),
    });
    await commitWithOfflineSupport(batch.commit(), OperationType.CREATE, path);
  } catch (e) {
    console.warn('logActivity:', e);
  }
};

// =========================================
// LAMP GATE
// =========================================
const LAMP_STORAGE_KEY = 'memori_lamp_lit';
const lampSection = $('auth-section');
const lampStage = $('lamp-stage');
const lampToggle = $<HTMLButtonElement>('lamp-toggle');
const lampContent = $('auth-content');

const hasLampMemory = () => {
  try {
    return sessionStorage.getItem(LAMP_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
};

const rememberLamp = () => {
  try {
    sessionStorage.setItem(LAMP_STORAGE_KEY, '1');
  } catch {
    // ignore
  }
};

const forgetLamp = () => {
  try {
    sessionStorage.removeItem(LAMP_STORAGE_KEY);
  } catch {
    // ignore
  }
};

const lampGateReady = Boolean(lampStage && lampToggle && lampContent);
const lampActionText = $('lamp-action-text');

const setLampAccessibility = (lit: boolean) => {
  if (!lampGateReady) return;
  lampContent.toggleAttribute('inert', !lit);
  lampContent.setAttribute('aria-hidden', String(!lit));
  lampToggle.setAttribute('aria-expanded', String(lit));
  lampToggle.setAttribute(
    'aria-label',
    lit ? 'Matikan lampu untuk menutup formulir masuk' : 'Tarik tali lampu untuk membuka formulir masuk'
  );
  if (lampActionText) lampActionText.textContent = lit ? 'Matikan lampu' : 'Tarik tali lampu';
};

const prepareLampGate = () => {
  if (!lampGateReady) return;
  const lit = hasLampMemory();
  lampSection.classList.add('lamp-gate');
  lampSection.classList.toggle('is-lit', lit);
  setLampAccessibility(lit);
};

const setLampLit = (lit: boolean) => {
  if (!lampGateReady || !lampSection.classList.contains('lamp-gate')) return;
  if (lampSection.classList.contains('is-lit') === lit) return;
  lampSection.classList.toggle('is-lit', lit);
  setLampAccessibility(lit);

  if (lit) {
    rememberLamp();
    const delay = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 30 : 950;
    window.setTimeout(() => {
      if (!lampSection.classList.contains('hidden')) {
        $('auth-submit').focus({ preventScroll: true });
      }
    }, delay);
    return;
  }

  forgetLamp();
  window.scrollTo(0, 0);
  lampToggle.focus({ preventScroll: true });
};

const toggleLamp = () => setLampLit(!lampSection.classList.contains('is-lit'));

const lampCord = lampStage?.querySelector('.lamp-cord');
const lampKnob = lampStage?.querySelector('.lamp-knob');
const LAMP_CORD_X = 148;
const LAMP_CORD_TOP = 150;
const LAMP_CORD_LENGTH = 56;
const LAMP_KNOB_Y = 212;
const LAMP_PULL_THRESHOLD = 26;
const LAMP_PULL_MAX = 58;
let lampPullStartY: number | null = null;
let lampPullDistance = 0;
let lampPullMoved = false;

const setLampPull = (distance: number) => {
  if (!lampToggle) return;
  const pull = Math.max(0, Math.min(LAMP_PULL_MAX, distance));
  lampPullDistance = pull;
  lampCord?.setAttribute('d', `M${LAMP_CORD_X} ${LAMP_CORD_TOP}v${LAMP_CORD_LENGTH + pull}`);
  lampKnob?.setAttribute('cy', String(LAMP_KNOB_Y + pull));
  lampToggle.classList.toggle('is-ready', pull >= LAMP_PULL_THRESHOLD);
};

const endLampPull = (event: PointerEvent | null, cancelled = false) => {
  if (lampPullStartY === null) return;
  lampPullStartY = null;
  lampToggle.classList.remove('is-pulling', 'is-ready');
  if (event && lampToggle.hasPointerCapture?.(event.pointerId)) {
    lampToggle.releasePointerCapture(event.pointerId);
  }
  const distance = lampPullDistance;
  setLampPull(0);
  if (!cancelled && distance >= LAMP_PULL_THRESHOLD) toggleLamp();
};

if (lampToggle) {
  lampToggle.addEventListener('click', (event) => {
    if (lampPullMoved) {
      lampPullMoved = false;
      event.preventDefault();
      return;
    }
    toggleLamp();
  });

  lampToggle.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (!lampSection.classList.contains('lamp-gate')) return;
    lampPullStartY = event.clientY;
    lampPullMoved = false;
    lampToggle.classList.add('is-pulling');
    setLampPull(0);
    try {
      lampToggle.setPointerCapture(event.pointerId);
    } catch {
      // ignore
    }
  });

  lampToggle.addEventListener('pointermove', (event) => {
    if (lampPullStartY === null) return;
    const distance = event.clientY - lampPullStartY;
    if (Math.abs(distance) > 6) lampPullMoved = true;
    setLampPull(distance);
    if (distance > 0) event.preventDefault();
  });

  lampToggle.addEventListener('pointerup', (event) => endLampPull(event));
  lampToggle.addEventListener('pointercancel', (event) => endLampPull(event, true));
}

// =========================================
// BACK NAVIGATION
// =========================================
const APP_HISTORY_KEY = 'memoriView';
const isAppVisible = () => !$('app-section').classList.contains('hidden');
const ensureAppGuard = () => {
  if (!isAppVisible()) return;
  if (history.state?.[APP_HISTORY_KEY] === 'app') return;
  history.pushState({ [APP_HISTORY_KEY]: 'app' }, '');
};

const clearSubscriptions = () => {
  state.unsubGalleries?.();
  state.unsubGalleries = null;
  state.unsubMemories?.();
  state.unsubMemories = null;
};

const showAuth = () => {
  state.user = null;
  clearSubscriptions();
  if (state.heartbeat !== null) window.clearInterval(state.heartbeat);
  state.heartbeat = null;
  $('app-section').classList.add('hidden');
  prepareLampGate();
  $('auth-section').classList.remove('hidden');
  window.scrollTo(0, 0);
};

// =========================================
// SESSION & USER SYNC
// =========================================
const ensureDefaultGalleries = async (uid: string) => {
  const migrationRef = doc(db, 'memori_migrations', 'default-galleries-v1');
  try {
    const snap = await getDoc(migrationRef);
    if (snap.exists()) return;
  } catch (err) {
    if (isOfflineFirestoreError(err)) {
      try {
        const cached = await getDocFromCache(migrationRef);
        if (cached.exists()) return;
      } catch {
        // continue to seed locally if not cached
      }
    } else {
      return;
    }
  }

  const batch = writeBatch(db);
  batch.set(doc(db, 'galleries', 'individu'), {
    name: 'Galeri Individu',
    slug: 'individu',
    sort_order: 0,
    visibility: 'members',
    created_by: uid,
    created_at: serverTimestamp(),
  });
  batch.set(doc(db, 'galleries', 'bersama'), {
    name: 'Galeri Kenangan',
    slug: 'bersama',
    sort_order: 1,
    visibility: 'members',
    created_by: uid,
    created_at: serverTimestamp(),
  });
  batch.set(migrationRef, {
    name: 'default-galleries-v1',
    applied_at: serverTimestamp(),
  });
  await commitWithOfflineSupport(batch.commit(), OperationType.WRITE, 'memori_migrations/default-galleries-v1');
};

const readUserDocOfflineSafe = async (uid: string) => {
  const userRef = doc(db, 'users', uid);
  if (!navigator.onLine) {
    try {
      const cached = await getDocFromCache(userRef);
      if (cached.exists()) return cached.data();
    } catch {
      return null;
    }
  }
  try {
    const snap = await getDoc(userRef);
    return snap.exists() ? snap.data() : null;
  } catch (err) {
    if (isOfflineFirestoreError(err)) {
      try {
        const cached = await getDocFromCache(userRef);
        return cached.exists() ? cached.data() : null;
      } catch {
        return null;
      }
    }
    handleFirestoreError(err, OperationType.GET, `users/${uid}`);
  }
};

const shouldRememberSession = () => {
  try {
    return localStorage.getItem(LS.rememberSession) !== '0';
  } catch {
    return true;
  }
};

const saveRememberedSession = async (user: AppUser) => {
  if (!shouldRememberSession()) {
    await clearRememberedSession();
    return;
  }
  try {
    localStorage.setItem(LS.activeSession, JSON.stringify(user));
  } catch {
    // ignore storage quota
  }
  await saveSessionSnapshot(user);
};

const clearRememberedSession = async () => {
  try {
    localStorage.removeItem(LS.activeSession);
  } catch {
    // ignore
  }
  await clearSessionSnapshot();
};

const loadRememberedSession = async (): Promise<AppUser | null> => {
  if (!shouldRememberSession()) return null;
  const fromIdb = await loadSessionSnapshot<AppUser>();
  if (fromIdb?.uid && fromIdb?.email) return fromIdb;
  try {
    const raw = localStorage.getItem(LS.activeSession);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AppUser;
    return parsed?.uid && parsed?.email ? parsed : null;
  } catch {
    return null;
  }
};

const hydrateCachedAppSnapshot = async (uid: string) => {
  const cached = await loadLocalAppData<GalleryItem, MemoryItem>(uid);
  if (cached) {
    state.galleries = cached.galleries.length
      ? cached.galleries
      : DEFAULT_GALLERIES.map((g) => ({ ...g }));
    state.memories = cached.memories || [];
  } else {
    state.galleries = DEFAULT_GALLERIES.map((g) => ({ ...g }));
    state.memories = [];
  }
  if (!state.galleries.some((g) => String(g.id) === String(state.activeGalleryId))) {
    state.activeGalleryId = state.galleries[0]?.id ?? null;
  }
  renderGalleryTabs();
  renderMemories();
};

let isManualSignIn = false;

const activateRememberedLocalSession = async (cachedUser: AppUser) => {
  state.user = cachedUser;
  clearSubscriptions();
  if (state.heartbeat !== null) window.clearInterval(state.heartbeat);
  state.heartbeat = null;

  $('auth-section').classList.add('hidden');
  $('app-section').classList.remove('hidden');
  ensureAppGuard();
  loadProfileUI();
  await hydrateCachedAppSnapshot(cachedUser.uid);
};

const ensureCloudWriteSession = async (): Promise<boolean> => {
  if (auth.currentUser) return true;
  if (!navigator.onLine) {
    toast(
      'Sesi lokal aktif dalam mode offline. Hubungkan ke internet dan masuk ulang untuk menyimpan perubahan ke server.',
      'error',
      4500
    );
    return false;
  }
  toast('Memverifikasi sesi Google sebelum menyimpan perubahan...', 'info', 2500);
  isManualSignIn = true;
  try {
    await applyAuthPersistence(shouldRememberSession());
    const cred = await signInWithPopup(auth, googleProvider);
    await activateSession(cred.user, null);
    return true;
  } catch (err) {
    toast(
      'Verifikasi sesi Google dibatalkan atau gagal: ' +
        (err instanceof Error ? err.message : String(err)),
      'error'
    );
    return false;
  } finally {
    isManualSignIn = false;
  }
};

const activateSession = async (fbUser: FirebaseUser, expectedRole: 'user' | 'admin' | null = null) => {
  const uid = fbUser.uid;
  const email = (fbUser.email || '').trim().toLowerCase();
  const isBootstrap = email === BOOTSTRAP_ADMIN_EMAIL && fbUser.emailVerified;

  let rawUser: Record<string, unknown> | null = null;
  try {
    rawUser = await readUserDocOfflineSafe(uid);
  } catch (err) {
    console.warn('readUserDocOfflineSafe fallback to local cache:', err);
    rawUser = (await loadLocalProfile<Record<string, unknown>>(uid)) || null;
  }

  if (!rawUser) {
    const cachedLocal = await loadLocalProfile<AppUser>(uid);
    if (cachedLocal && !navigator.onLine) {
      rawUser = cachedLocal as unknown as Record<string, unknown>;
    } else {
      const initialRole: 'admin' | 'user' = isBootstrap ? 'admin' : 'user';
      const fullName = (fbUser.displayName || '').trim().slice(0, 120) || null;
      const avatarUrl = (fbUser.photoURL || '').trim().slice(0, 1000) || null;
      const deviceId = getDeviceId().slice(0, 128);
      const deviceInfo = getDeviceInfo().slice(0, 200);

      const batch = writeBatch(db);
      batch.set(doc(db, 'user_profiles', uid), {
        uid,
        full_name: fullName,
        avatar_url: avatarUrl,
        visibility: 'members',
        updated_at: serverTimestamp(),
      });
      batch.set(doc(db, 'users', uid), {
        uid,
        email: email.slice(0, 320),
        full_name: fullName,
        avatar_url: avatarUrl,
        role: initialRole,
        active_device_id: deviceId,
        active_device_info: deviceInfo,
        last_active_at: serverTimestamp(),
        created_at: serverTimestamp(),
        address: null,
        instagram: null,
        whatsapp: null,
        bio: null,
      });
      await commitWithOfflineSupport(batch.commit(), OperationType.CREATE, `users/${uid}`);
      const nowIso = new Date().toISOString();
      rawUser = {
        uid,
        email,
        full_name: fullName,
        avatar_url: avatarUrl,
        role: initialRole,
        active_device_id: deviceId,
        active_device_info: deviceInfo,
        last_active_at: nowIso,
        created_at: nowIso,
        address: null,
        instagram: null,
        whatsapp: null,
        bio: null,
      };
    }
  }

  const resolvedRole: 'admin' | 'user' =
    isBootstrap || rawUser.role === 'admin' ? 'admin' : 'user';

  if (expectedRole && resolvedRole !== expectedRole) {
    throw new Error(
      `Akun ini terdaftar sebagai ${resolvedRole === 'admin' ? 'administrator' : 'pengguna'}. Pilih jenis akun yang sesuai.`
    );
  }

  const deviceId = getDeviceId().slice(0, 128);
  const deviceInfo = getDeviceInfo().slice(0, 200);
  const fullName = (rawUser.full_name as string | null) || (fbUser.displayName || '').slice(0, 120) || null;
  const avatarUrl = (rawUser.avatar_url as string | null) || (fbUser.photoURL || '').slice(0, 1000) || null;

  state.user = {
    id: uid,
    uid,
    email: String(rawUser.email || email),
    full_name: fullName,
    avatar_url: avatarUrl,
    role: resolvedRole,
    active_device_id: deviceId,
    active_device_info: deviceInfo,
    last_active_at: new Date().toISOString(),
    created_at: toIsoString(rawUser.created_at),
    address: (rawUser.address as string | null) ?? null,
    instagram: (rawUser.instagram as string | null) ?? null,
    whatsapp: (rawUser.whatsapp as string | null) ?? null,
    bio: (rawUser.bio as string | null) ?? null,
  };
  await saveLocalProfile(uid, state.user);
  await saveRememberedSession(state.user);

  // Sync device presence without blocking offline login
  const presenceBatch = writeBatch(db);
  presenceBatch.update(doc(db, 'users', uid), {
    active_device_id: deviceId,
    active_device_info: deviceInfo,
    last_active_at: serverTimestamp(),
    full_name: fullName,
    avatar_url: avatarUrl,
  });
  presenceBatch.update(doc(db, 'user_profiles', uid), {
    full_name: fullName,
    avatar_url: avatarUrl,
    updated_at: serverTimestamp(),
  });
  commitWithOfflineSupport(presenceBatch.commit(), OperationType.UPDATE, `users/${uid}`).catch((err) => {
    console.warn('Device presence sync skipped:', err);
  });

  $('auth-section').classList.add('hidden');
  $('app-section').classList.remove('hidden');
  ensureAppGuard();
  loadProfileUI();
  await hydrateCachedAppSnapshot(uid);

  if (state.user.role === 'admin') {
    try {
      await ensureDefaultGalleries(uid);
    } catch (err) {
      console.warn('Default galleries check skipped:', err);
    }
  }

  subscribeGalleriesAndMemories();
  logActivity('app_open');

  if (state.heartbeat !== null) window.clearInterval(state.heartbeat);
  state.heartbeat = window.setInterval(() => {
    if (!state.user || !navigator.onLine || !auth.currentUser) return;
    const hb = writeBatch(db);
    hb.update(doc(db, 'users', state.user.id), {
      last_active_at: serverTimestamp(),
    });
    commitWithOfflineSupport(hb.commit(), OperationType.UPDATE, `users/${state.user.id}`).catch(() => {
      // ignore heartbeat failures
    });
  }, 60_000);
};

// =========================================
// PROFILE UI
// =========================================
const setProfileLink = (id: string, url: string | null) => {
  const link = $<HTMLAnchorElement>(id);
  if (!url) {
    link.removeAttribute('href');
    link.classList.add('hidden');
    return false;
  }
  link.href = url;
  link.classList.remove('hidden');
  return true;
};

const openProfileModal = (profile: AppUser | null) => {
  if (!profile) return;
  const isOwnProfile = String(profile.id) === String(state.user?.id);
  const details = isOwnProfile && state.user ? { ...state.user, ...profile } : profile;
  $<HTMLImageElement>('profile-avatar').src = details.avatar_url || PLACEHOLDER.avatar(details.full_name || 'U');
  $('profile-name').textContent = details.full_name || 'Anonim';
  $('profile-bio').textContent = details.bio || '';
  $('profile-bio-section').classList.toggle('hidden', !details.bio?.trim());

  const hasAddress = details.address?.trim()
    ? setProfileLink(
        'profile-address-link',
        `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(details.address.trim())}`
      )
    : setProfileLink('profile-address-link', null);
  const hasInstagram = setProfileLink('profile-instagram-link', getInstagramUrl(details.instagram));
  const hasWhatsApp = setProfileLink('profile-whatsapp-link', getWhatsAppUrl(details.whatsapp));
  $('profile-contact-actions').classList.toggle('hidden', !hasAddress && !hasInstagram && !hasWhatsApp);

  $('profile-account-meta').classList.toggle('hidden', !isOwnProfile);
  $('profile-private-info').classList.toggle('hidden', !isOwnProfile);
  if (isOwnProfile) {
    $('profile-email').textContent = details.email || '';
    $('profile-role').textContent = details.role === 'admin' ? 'Administrator' : 'Pengguna';
    $('profile-role').className = `role-badge ${details.role}`;
    $('profile-device').textContent = details.active_device_info || getDeviceInfo();
    $('profile-joined').textContent = details.created_at ? fmtDate(details.created_at) : '-';
  }
  ensureAppGuard();
  $('profile-modal').classList.remove('hidden');
};

const loadProfileUI = () => {
  const u = state.user;
  if (!u) return;
  const avatar = u.avatar_url || PLACEHOLDER.avatar(u.full_name || 'U');
  $<HTMLImageElement>('nav-avatar-img').src = avatar;
  $('nav-profile-name').textContent = u.full_name || u.email;
  $('welcome-name').textContent = (u.full_name || 'teman').split(' ')[0];
  updateRoleUI();
};

const updateRoleUI = () => {
  const isAdmin = state.user?.role === 'admin';
  $('role-label').textContent = isAdmin ? 'Admin' : 'User';
  $('role-label').className = `role-pill ${isAdmin ? 'admin' : 'user'}`;
  $$('.admin-only').forEach((el) => el.classList.toggle('hidden', !isAdmin));
  const activeTab = document.querySelector<HTMLElement>('.tab-btn.active');
  if (activeTab?.dataset.tab === 'admin' && !isAdmin) switchTab('gallery');
};

// =========================================
// GALLERIES & MEMORIES REAL-TIME + OFFLINE CACHE
// =========================================
const getGalleryById = (id: string | null | undefined) =>
  state.galleries.find((gallery) => String(gallery.id) === String(id)) || null;
const getGalleryName = (id: string | null | undefined) => getGalleryById(id)?.name || '';
const isBiodataGallery = (gallery: GalleryItem | null) => {
  if (!gallery) return false;
  const name = String(gallery.name || '').trim().toLowerCase();
  const slug = String(gallery.slug || '').trim().toLowerCase();
  return name === 'biodata' || slug === 'biodata' || slug === 'individu';
};

const fillGallerySelect = (select: HTMLSelectElement | null, selectedValue = '') => {
  if (!select) return;
  select.innerHTML =
    '<option value="" disabled>Pilih galeri</option>' +
    state.galleries
      .map((gallery) => `<option value="${escapeHtml(gallery.id)}">${escapeHtml(gallery.name)}</option>`)
      .join('');
  if (state.galleries.some((gallery) => String(gallery.id) === String(selectedValue))) {
    select.value = String(selectedValue);
  }
};

const fillUploadGallerySelect = (preferredMode?: 'manual' | 'excel') => {
  let targetId = state.activeGalleryId || '';
  if (preferredMode === 'excel') {
    const currentGallery = getGalleryById(targetId);
    if (!isBiodataGallery(currentGallery)) {
      const biodataGallery = state.galleries.find(isBiodataGallery);
      if (biodataGallery) targetId = biodataGallery.id;
    }
  }
  fillGallerySelect($<HTMLSelectElement>('memory-gallery-input'), targetId);
  if (preferredMode) {
    setIndividualEntryMethod(preferredMode);
  } else {
    updateUploadMode();
  }
};

const renderGalleryTabs = () => {
  const tabsBar = document.getElementById('gallery-tabs-bar');
  if (!tabsBar) return;
  tabsBar.innerHTML = state.galleries
    .map(
      (gallery) => `
    <button class="tab-btn" data-tab="gallery" data-gallery-id="${escapeHtml(gallery.id)}" type="button">
      <span aria-hidden="true">${gallery.slug === 'bersama' ? '▧' : '▦'}</span>${escapeHtml(gallery.name)}
    </button>
  `
    )
    .join('');
  const activeTabId = document.querySelector('.tab-content.active')?.id.replace(/^tab-/, '') || 'gallery';
  markActiveTab(activeTabId);
};

const subscribeGalleriesAndMemories = () => {
  clearSubscriptions();

  const galleriesQuery = query(
    collection(db, 'galleries'),
    where('visibility', '==', 'members'),
    limit(50)
  );
  state.unsubGalleries = onSnapshot(
    galleriesQuery,
    { includeMetadataChanges: true },
    (snapshot) => {
      const items: GalleryItem[] = snapshot.docs
        .map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            name: String(d.name || 'Galeri'),
            slug: d.slug ? String(d.slug) : null,
            sort_order: Number(d.sort_order ?? 0),
            visibility: String(d.visibility || 'members'),
            created_by: String(d.created_by || ''),
            created_at: toIsoString(d.created_at),
          };
        })
        .sort((a, b) => a.sort_order - b.sort_order || (a.created_at || '').localeCompare(b.created_at || ''));

      state.galleries = items.length ? items : DEFAULT_GALLERIES.map((g) => ({ ...g }));
      if (!state.galleries.some((g) => String(g.id) === String(state.activeGalleryId))) {
        state.activeGalleryId = state.galleries[0]?.id ?? null;
      }
      renderGalleryTabs();
      renderMemories();
      if (state.user?.id) {
        void saveLocalAppData(state.user.id, state.galleries, state.memories);
      }
      if (document.querySelector<HTMLElement>('.tab-btn.active')?.dataset.tab === 'admin') {
        loadGalleriesAdmin();
      }
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'galleries');
    }
  );

  const memoriesQuery = query(
    collection(db, 'memories'),
    where('visibility', '==', 'members'),
    limit(500)
  );
  state.unsubMemories = onSnapshot(
    memoriesQuery,
    { includeMetadataChanges: true },
    (snapshot) => {
      const items: MemoryItem[] = snapshot.docs.map((docSnap) => {
        const d = docSnap.data();
        return {
          id: docSnap.id,
          user_id: String(d.user_id || ''),
          image_url: String(d.image_url || PLACEHOLDER.image),
          caption: d.caption ? String(d.caption) : null,
          name: d.name ? String(d.name) : null,
          birth_info: d.birth_info ? String(d.birth_info) : null,
          full_address: d.full_address ? String(d.full_address) : null,
          message: d.message ? String(d.message) : null,
          address: d.address ? String(d.address) : null,
          instagram: d.instagram ? String(d.instagram) : null,
          whatsapp: d.whatsapp ? String(d.whatsapp) : null,
          bio: d.bio ? String(d.bio) : null,
          memory_type: d.memory_type === 'bersama' ? 'bersama' : 'individu',
          gallery_id: String(d.gallery_id || state.galleries[0]?.id || 'individu'),
          photo_count: Number(d.photo_count ?? 1),
          created_at: toIsoString(d.created_at),
          updated_at: toIsoString(d.updated_at),
          hasPendingWrites: docSnap.metadata.hasPendingWrites,
        };
      });
      state.memories = items;
      renderMemories();
      if (state.user?.id) {
        void saveLocalAppData(state.user.id, state.galleries, state.memories);
      }
      if (document.querySelector<HTMLElement>('.tab-btn.active')?.dataset.tab === 'admin') {
        loadGalleriesAdmin();
      }
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'memories');
    }
  );
};

// =========================================
// RENDER MEMORIES
// =========================================
const renderMemoryCards = (
  memories: MemoryItem[],
  grid: HTMLElement,
  empty: HTMLElement,
  gallery: GalleryItem,
  hasGalleryMemories: boolean
) => {
  const biodataMode = isBiodataGallery(gallery);
  if (!memories.length) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    $('gallery-empty-title').textContent = hasGalleryMemories
      ? biodataMode
        ? 'Tidak ada data yang cocok'
        : 'Tidak ada album yang cocok'
      : biodataMode
        ? `Belum ada data di ${gallery.name}`
        : `Belum ada album di ${gallery.name}`;
    $('gallery-empty-text').textContent = hasGalleryMemories
      ? 'Coba ubah kata kunci pencarian.'
      : biodataMode
        ? `Tambahkan data individu pertama ke ${gallery.name} agar tampil di sini.`
        : `Tambahkan album pertama ke ${gallery.name} agar tampil di sini.`;
    return;
  }
  empty.classList.add('hidden');

  grid.innerHTML = memories
    .map((m) => {
      const isOwner = m.user_id === state.user?.id;
      const isAdmin = state.user?.role === 'admin';
      const canDelete = isOwner || isAdmin;
      const itemGallery = getGalleryById(m.gallery_id) || gallery;
      const itemBiodata = isBiodataGallery(itemGallery);
      const memoryTitle = itemBiodata ? m.name || 'Tanpa nama' : m.name || m.caption || 'Album';
      const caption = m.message || (m.name ? m.caption : '') || '';
      const photoCount = Number(m.photo_count || 0);
      const fullAddress = itemBiodata ? m.full_address || m.address || '' : '';
      const addressUrl = fullAddress.trim()
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(fullAddress.trim())}`
        : null;
      const itemNoun = itemBiodata ? 'data' : 'album';
      const cutout = isTransparentCutout(m.image_url);

      return `
      <article class="memory-card${cutout ? ' has-cutout' : ''}" data-open-memory="${escapeHtml(m.id)}" tabindex="0" aria-label="Buka ${itemNoun} ${escapeHtml(memoryTitle)}" aria-haspopup="dialog">
        <div class="memory-card-image">
          ${imgWithFallback(m.image_url, memoryTitle)}
          ${photoCount > 1 ? `<span class="memory-photo-count"><span aria-hidden="true">${MEMORY_ROW_ICONS.photos}</span>${photoCount} foto</span>` : ''}
        </div>
        <div class="memory-card-body">
          <div class="memory-card-content">
            <div class="memory-card-row memory-card-name-row">${memoryRowIcon(itemBiodata ? 'name' : 'title')}<span>${escapeHtml(memoryTitle)}</span></div>
            ${itemBiodata && m.birth_info ? `<div class="memory-card-row">${memoryRowIcon('date')}<span>${escapeHtml(m.birth_info)}</span></div>` : ''}
            ${fullAddress && addressUrl ? `<a class="memory-card-row memory-card-row-link" href="${escapeHtml(addressUrl)}" target="_blank" rel="noopener noreferrer" aria-label="Buka alamat di Google Maps: ${escapeHtml(fullAddress)}">${memoryRowIcon('address')}<span>${escapeHtml(fullAddress)}</span></a>` : ''}
            ${itemBiodata && m.instagram ? `<div class="memory-card-row">${memoryRowIcon('instagram', 'memory-card-row-icon-instagram')}<span>${escapeHtml(m.instagram)}</span></div>` : ''}
            ${itemBiodata && m.whatsapp ? `<div class="memory-card-row">${memoryRowIcon('whatsapp', 'memory-card-row-icon-whatsapp')}<span>${escapeHtml(m.whatsapp)}</span></div>` : ''}
            ${caption ? `<div class="memory-card-row memory-card-caption-row">${memoryRowIcon('caption')}<span>${escapeHtml(caption)}</span></div>` : ''}
          </div>
          ${
            isAdmin || canDelete
              ? `
            <div class="memory-card-footer">
              <nav class="memory-card-actions" aria-label="Kelola ${itemNoun} ${escapeHtml(memoryTitle)}">
                ${isAdmin ? `<button class="edit-memory" data-edit="${escapeHtml(m.id)}" type="button" aria-label="Edit ${itemNoun} ${escapeHtml(memoryTitle)}" title="Edit"><span aria-hidden="true">✎</span><span>Edit</span></button>` : ''}
                ${canDelete ? `<button class="delete-memory" data-del="${escapeHtml(m.id)}" type="button" aria-label="Hapus ${itemNoun} ${escapeHtml(memoryTitle)}" title="Hapus"><span aria-hidden="true">×</span><span>Hapus</span></button>` : ''}
              </nav>
            </div>
          `
              : ''
          }
        </div>
      </article>
    `;
    })
    .join('');

  grid.querySelectorAll<HTMLElement>('.memory-card[data-open-memory]').forEach((card) => {
    card.addEventListener('click', (event) => {
      if ((event.target as Element).closest('a, button')) return;
      openMemoryModal(card.dataset.openMemory || '');
    });
    card.addEventListener('keydown', (event) => {
      if (event.target !== card || !['Enter', ' '].includes(event.key)) return;
      event.preventDefault();
      openMemoryModal(card.dataset.openMemory || '');
    });
  });

  grid.querySelectorAll<HTMLButtonElement>('.delete-memory').forEach((button) => {
    button.addEventListener('click', async (event) => {
      event.stopPropagation();
      await deleteMemory(button.dataset.del || '');
    });
  });

  grid.querySelectorAll<HTMLButtonElement>('.edit-memory').forEach((button) => {
    button.addEventListener('click', () => openMemoryEditModal(button.dataset.edit || ''));
  });
};

const renderMemories = () => {
  const gallery = getGalleryById(state.activeGalleryId) || state.galleries[0] || DEFAULT_GALLERIES[0];
  if (!gallery) return;
  state.activeGalleryId = gallery.id;
  const biodataMode = isBiodataGallery(gallery);

  const grid = $('gallery');
  const empty = $('gallery-empty');
  const regionSelect = $<HTMLSelectElement>('gallery-region');
  const galleryMemories = state.memories.filter((memory) => String(memory.gallery_id) === String(gallery.id));

  $('gallery-region-filter').classList.toggle('hidden', !biodataMode);
  if (biodataMode) {
    const regions = [...new Set(galleryMemories.map(getMemoryRegion).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b, 'id', { sensitivity: 'base' })
    );
    regionSelect.innerHTML =
      '<option value="">Semua daerah</option>' +
      regions.map((region) => `<option value="${escapeHtml(region)}">${escapeHtml(region)}</option>`).join('');
    if (regions.includes(state.galleryRegion)) regionSelect.value = state.galleryRegion;
    else {
      state.galleryRegion = '';
      regionSelect.value = '';
    }
  } else {
    state.galleryRegion = '';
  }

  const queryText = state.galleryQuery.trim().toLowerCase();
  const filteredMemories = galleryMemories
    .filter((memory) => {
      if (biodataMode && state.galleryRegion && getMemoryRegion(memory) !== state.galleryRegion) return false;
      if (!queryText) return true;
      const searchable = [
        memory.name,
        memory.birth_info,
        memory.full_address,
        memory.address,
        memory.message,
        memory.caption,
        memory.instagram,
        memory.whatsapp,
        getGalleryName(memory.gallery_id),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return searchable.includes(queryText);
    })
    .sort((a, b) => getMemorySortTitle(a).localeCompare(getMemorySortTitle(b), 'id', { sensitivity: 'base' }));

  const itemLabel = biodataMode ? 'data' : 'album';
  $('gallery-eyebrow').textContent = 'GALERI';
  $('gallery-title').textContent = gallery.name;
  $('gallery-description').textContent = biodataMode
    ? `Kumpulan data individu dalam ${gallery.name}.`
    : `Kumpulan album dalam ${gallery.name}.`;
  $('memory-count').textContent =
    filteredMemories.length === galleryMemories.length
      ? `${galleryMemories.length} ${itemLabel}`
      : `${filteredMemories.length} dari ${galleryMemories.length} ${itemLabel}`;

  renderMemoryCards(filteredMemories, grid, empty, gallery, galleryMemories.length > 0);
};

$('gallery-search').addEventListener('input', (event) => {
  state.galleryQuery = (event.target as HTMLInputElement).value;
  renderMemories();
});

$('gallery-region').addEventListener('change', (event) => {
  state.galleryRegion = (event.target as HTMLSelectElement).value;
  renderMemories();
});

// =========================================
// MEMORY MODAL & PHOTO LOADER
// =========================================
let editingMemoryId: string | null = null;
let selectedEditFile: File | null = null;
let processedEditCoverUrl: string | null = null;
let processedEditFullUrl: string | null = null;

const loadMemoryPhotosOfflineSafe = async (memoryId: string, fallbackCover: string): Promise<string[]> => {
  const local = await loadLocalPhotos(memoryId);
  if (local && local.length) return local;

  const photosRef = query(
    collection(db, 'memories', memoryId, 'photos'),
    where('memory_id', '==', memoryId),
    limit(20)
  );
  try {
    const snap = navigator.onLine ? await getDocs(photosRef) : await getDocsFromCache(photosRef);
    const urls = snap.docs
      .map((d) => ({ order: Number(d.data().order ?? 0), url: String(d.data().image_url || '') }))
      .filter((p) => Boolean(p.url))
      .sort((a, b) => a.order - b.order)
      .map((p) => p.url);
    if (urls.length) {
      await saveLocalPhotos(memoryId, urls);
      return urls;
    }
  } catch (err) {
    if (isOfflineFirestoreError(err)) {
      try {
        const cachedSnap = await getDocsFromCache(photosRef);
        const urls = cachedSnap.docs
          .map((d) => ({ order: Number(d.data().order ?? 0), url: String(d.data().image_url || '') }))
          .filter((p) => Boolean(p.url))
          .sort((a, b) => a.order - b.order)
          .map((p) => p.url);
        if (urls.length) return urls;
      } catch {
        // ignore
      }
    } else {
      console.warn('Error loading photos:', err);
    }
  }
  return fallbackCover ? [fallbackCover] : [];
};

const renderModalPhotos = (photos: string[], memoryTitle: string, selectedPhotoIndex: number) => {
  const viewImg = $<HTMLImageElement>('memory-view-img');
  const firstSrc =
    !photos[selectedPhotoIndex] || photos[selectedPhotoIndex].includes('placehold.co')
      ? PLACEHOLDER.image
      : photos[selectedPhotoIndex];
  viewImg.src = firstSrc;
  viewImg.className = getCardImageClass(firstSrc);
  viewImg.onerror = () => {
    viewImg.onerror = null;
    viewImg.className = 'is-placeholder';
    viewImg.src = PLACEHOLDER.image;
  };
  const gallery = $('memory-view-gallery');
  gallery.innerHTML =
    photos.length > 1
      ? photos
          .map(
            (photo, index) => `
        <button class="${index === selectedPhotoIndex ? 'active' : ''}" type="button" data-photo-index="${index}" aria-label="Tampilkan foto ${index + 1}">
          <img src="${escapeHtml(photo)}" alt="${escapeHtml(memoryTitle)} foto ${index + 1}" loading="lazy" />
        </button>
      `
          )
          .join('')
      : '';
  gallery.classList.toggle('hidden', photos.length <= 1);
  gallery.querySelectorAll<HTMLButtonElement>('[data-photo-index]').forEach((button) => {
    button.addEventListener('click', () => {
      const index = Number(button.dataset.photoIndex);
      const photo = photos[index];
      if (!photo) return;
      const safePhoto = photo.includes('placehold.co') ? PLACEHOLDER.image : photo;
      viewImg.src = safePhoto;
      viewImg.className = getCardImageClass(safePhoto);
      gallery.querySelectorAll('button').forEach((item, itemIndex) => item.classList.toggle('active', itemIndex === index));
    });
  });
};

const openMemoryModal = async (id: string, photoIndex = 0) => {
  const m = state.memories.find((x) => String(x.id) === String(id));
  if (!m) return;
  const itemBiodata = isBiodataGallery(getGalleryById(m.gallery_id));
  const memoryTitle = itemBiodata ? m.name || 'Tanpa nama' : m.name || m.caption || 'Album';

  renderModalPhotos([m.image_url || PLACEHOLDER.image], memoryTitle, 0);

  $<HTMLImageElement>('memory-view-img').alt = memoryTitle;
  $('memory-view-name-label').textContent = itemBiodata ? 'Nama' : 'Judul';
  $('memory-view-title').textContent = memoryTitle;
  const caption = m.message || (m.name ? m.caption : '') || '';
  $('memory-view-message').textContent = caption;
  $('memory-view-message-section').classList.toggle('hidden', !caption.trim());
  $('memory-view-details').classList.toggle('hidden', !itemBiodata);
  if (itemBiodata) {
    const fullAddress = m.full_address || m.address || '';
    $('memory-view-type').textContent = getGalleryName(m.gallery_id) || '—';
    $('memory-view-birth-info').textContent = m.birth_info || '—';
    $('memory-view-address').textContent = fullAddress || '—';
    $('memory-view-address-row').classList.toggle('hidden', !fullAddress);
    const hasAddress = fullAddress.trim()
      ? setProfileLink(
          'memory-address-link',
          `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(fullAddress.trim())}`
        )
      : setProfileLink('memory-address-link', null);
    const hasInstagram = setProfileLink('memory-instagram-link', getInstagramUrl(m.instagram));
    const hasWhatsApp = setProfileLink('memory-whatsapp-link', getWhatsAppUrl(m.whatsapp));
    $('memory-contact-actions').classList.toggle('hidden', !hasAddress && !hasInstagram && !hasWhatsApp);
  } else {
    $('memory-contact-actions').classList.add('hidden');
  }
  $('memory-view-date').textContent = fmtDateTime(m.created_at);
  ensureAppGuard();
  $('memory-modal').classList.remove('hidden');

  if (m.photo_count > 1 || m.memory_type === 'bersama') {
    const photos = await loadMemoryPhotosOfflineSafe(m.id, m.image_url);
    if (photos.length && !$('memory-modal').classList.contains('hidden')) {
      const idx = Number.isInteger(photoIndex) && photoIndex >= 0 && photoIndex < photos.length ? photoIndex : 0;
      renderModalPhotos(photos, memoryTitle, idx);
    }
  }
};

const updateMemoryEditMode = () => {
  const biodataMode = isBiodataGallery(getGalleryById($<HTMLSelectElement>('memory-edit-gallery').value));
  $('memory-edit-name-label').textContent = biodataMode ? 'Nama' : 'Judul album';
  $('memory-edit-biodata-fields').classList.toggle('hidden', !biodataMode);
};

const openMemoryEditModal = (id: string) => {
  if (state.user?.role !== 'admin') {
    toast('Hanya administrator yang dapat mengedit memori.', 'error');
    return;
  }
  const memory = state.memories.find((item) => String(item.id) === String(id));
  if (!memory) {
    toast('Memori tidak ditemukan.', 'error');
    return;
  }

  editingMemoryId = String(memory.id);
  selectedEditFile = null;
  processedEditCoverUrl = null;
  processedEditFullUrl = null;
  fillGallerySelect($<HTMLSelectElement>('memory-edit-gallery'), memory.gallery_id);
  $<HTMLInputElement>('memory-edit-name').value = memory.name || '';
  $<HTMLInputElement>('memory-edit-birth-info').value = memory.birth_info || '';
  $<HTMLInputElement>('memory-edit-full-address').value = memory.full_address || memory.address || '';
  $<HTMLTextAreaElement>('memory-edit-message').value = memory.message || memory.caption || '';
  $<HTMLInputElement>('memory-edit-instagram').value = memory.instagram || '';
  $<HTMLInputElement>('memory-edit-whatsapp').value = memory.whatsapp || '';
  $<HTMLInputElement>('memory-edit-image-input').value = '';
  const isBiodata = isBiodataGallery(getGalleryById(memory.gallery_id));
  $<HTMLInputElement>('memory-edit-remove-bg').checked = isBiodata || isTransparentCutout(memory.image_url);
  const previewSrc =
    !memory.image_url || memory.image_url.includes('placehold.co') ? PLACEHOLDER.image : memory.image_url;
  const previewImg = $<HTMLImageElement>('memory-edit-preview');
  previewImg.src = previewSrc;
  previewImg.className = `memory-edit-preview ${getCardImageClass(previewSrc)}`;
  $('memory-edit-status').className = 'status';
  $('memory-edit-status').textContent = '';
  updateMemoryEditMode();
  ensureAppGuard();
  $('memory-edit-modal').classList.remove('hidden');
};

$('memory-edit-gallery').addEventListener('change', updateMemoryEditMode);
$('memory-close').addEventListener('click', () => $('memory-modal').classList.add('hidden'));
$('memory-modal').addEventListener('click', (e) => {
  if ((e.target as HTMLElement).id === 'memory-modal') $('memory-modal').classList.add('hidden');
});
$('memory-edit-close').addEventListener('click', () => $('memory-edit-modal').classList.add('hidden'));
$('memory-edit-modal').addEventListener('click', (e) => {
  if ((e.target as HTMLElement).id === 'memory-edit-modal') $('memory-edit-modal').classList.add('hidden');
});

// =========================================
// DELETE MEMORY
// =========================================
const deleteMemory = async (id: string) => {
  if (!(await ensureCloudWriteSession())) return;
  if (!window.confirm('Hapus memori ini?')) return;
  const m = state.memories.find((x) => String(x.id) === String(id));
  if (!m) return;

  try {
    const photosRef = query(
      collection(db, 'memories', id, 'photos'),
      where('memory_id', '==', id),
      limit(25)
    );
    let photoDocIds: string[] = [];
    try {
      const snap = navigator.onLine ? await getDocs(photosRef) : await getDocsFromCache(photosRef);
      photoDocIds = snap.docs.map((d) => d.id);
    } catch {
      try {
        const cachedSnap = await getDocsFromCache(photosRef);
        photoDocIds = cachedSnap.docs.map((d) => d.id);
      } catch {
        photoDocIds = [];
      }
    }

    const batch = writeBatch(db);
    for (const pid of photoDocIds) {
      batch.delete(doc(db, 'memories', id, 'photos', pid));
    }
    batch.delete(doc(db, 'memories', id));

    const result = await commitWithOfflineSupport(batch.commit(), OperationType.DELETE, `memories/${id}`);
    await deleteLocalPhotos(id);
    toast(
      result.queuedOffline ? 'Memori dihapus secara lokal (akan sinkron saat online).' : 'Memori dihapus',
      result.queuedOffline ? 'info' : 'success'
    );
    logActivity('delete_memory', { memory_id: id });
  } catch (error) {
    toast('Gagal hapus: ' + (error instanceof Error ? error.message : String(error)), 'error');
  }
};

// =========================================
// EDIT MEMORY FORM
// =========================================
const applyBackgroundRemovalToEditPreview = async (source: File | string) => {
  const status = $('memory-edit-status');
  const previewImg = $<HTMLImageElement>('memory-edit-preview');
  const applyBtn = $<HTMLButtonElement>('memory-edit-apply-bg');
  applyBtn.disabled = true;
  status.className = 'status';
  status.textContent = 'Menghapus background foto & menyesuaikan tema...';
  try {
    const coverCutout = await removeImageBackground(source, 560, 155_000);
    const fullCutout = await removeImageBackground(source, 960, 340_000);
    processedEditCoverUrl = coverCutout;
    processedEditFullUrl = fullCutout;
    previewImg.src = coverCutout;
    previewImg.className = 'memory-edit-preview is-cutout';
    status.className = 'status success';
    status.textContent = 'Background foto berhasil dihapus. Klik Simpan perubahan untuk menerapkan.';
  } catch (err) {
    console.error('Background removal error:', err);
    status.className = 'status error';
    status.textContent =
      'Gagal menghapus background otomatis: ' + (err instanceof Error ? err.message : String(err));
  } finally {
    applyBtn.disabled = false;
  }
};

$('memory-edit-apply-bg').addEventListener('click', async () => {
  if (state.user?.role !== 'admin') return toast('Akses administrator diperlukan.', 'error');
  const editingMemory = state.memories.find((item) => String(item.id) === editingMemoryId);
  const currentSource = selectedEditFile || editingMemory?.image_url || '';
  if (!currentSource || isPlaceholderImage(typeof currentSource === 'string' ? currentSource : '')) {
    toast('Pilih foto terlebih dahulu sebelum menghapus background.', 'info');
    return;
  }
  await applyBackgroundRemovalToEditPreview(currentSource);
});

$<HTMLInputElement>('memory-edit-image-input').addEventListener('change', async (event) => {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] || null;
  const editingMemory = state.memories.find((item) => String(item.id) === editingMemoryId);
  const originalImage =
    !editingMemory?.image_url || editingMemory.image_url.includes('placehold.co')
      ? PLACEHOLDER.image
      : editingMemory.image_url;
  const previewImg = $<HTMLImageElement>('memory-edit-preview');
  selectedEditFile = null;
  processedEditCoverUrl = null;
  processedEditFullUrl = null;

  if (!file) {
    previewImg.src = originalImage;
    previewImg.className = `memory-edit-preview ${getCardImageClass(originalImage)}`;
    return;
  }
  const status = $('memory-edit-status');
  if (state.user?.role !== 'admin') {
    input.value = '';
    previewImg.src = originalImage;
    previewImg.className = `memory-edit-preview ${getCardImageClass(originalImage)}`;
    toast('Hanya administrator yang dapat mengedit memori.', 'error');
    return;
  }
  if (!file.type.startsWith('image/')) {
    input.value = '';
    previewImg.src = originalImage;
    previewImg.className = `memory-edit-preview ${getCardImageClass(originalImage)}`;
    status.className = 'status error';
    status.textContent = 'File harus berupa gambar.';
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    input.value = '';
    previewImg.src = originalImage;
    previewImg.className = `memory-edit-preview ${getCardImageClass(originalImage)}`;
    status.className = 'status error';
    status.textContent = 'Ukuran foto maksimal 5 MB.';
    return;
  }

  selectedEditFile = file;
  if ($<HTMLInputElement>('memory-edit-remove-bg').checked) {
    await applyBackgroundRemovalToEditPreview(file);
    return;
  }

  const reader = new FileReader();
  reader.onload = () => {
    previewImg.src = String(reader.result || originalImage);
    previewImg.className = 'memory-edit-preview';
  };
  reader.onerror = () => {
    selectedEditFile = null;
    previewImg.src = originalImage;
    previewImg.className = `memory-edit-preview ${getCardImageClass(originalImage)}`;
    status.className = 'status error';
    status.textContent = 'Foto tidak dapat dibaca. Coba pilih file lain.';
  };
  reader.readAsDataURL(file);
});

$('memory-edit-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (state.user?.role !== 'admin') {
    toast('Hanya administrator yang dapat mengedit memori.', 'error');
    return;
  }
  if (!editingMemoryId || !state.user) {
    toast('Pilih memori yang akan diedit.', 'error');
    return;
  }
  if (!(await ensureCloudWriteSession())) return;
  const memory = state.memories.find((item) => String(item.id) === editingMemoryId);
  if (!memory) {
    toast('Memori tidak ditemukan.', 'error');
    return;
  }

  const status = $('memory-edit-status');
  const button = $<HTMLButtonElement>('memory-edit-save');
  status.className = 'status';
  status.textContent = '';

  const title = $<HTMLInputElement>('memory-edit-name').value.trim().slice(0, 150);
  if (!title) {
    status.className = 'status error';
    status.textContent = isBiodataGallery(getGalleryById($<HTMLSelectElement>('memory-edit-gallery').value))
      ? 'Masukkan nama terlebih dahulu.'
      : 'Masukkan judul album terlebih dahulu.';
    return;
  }
  const targetGallery = getGalleryById($<HTMLSelectElement>('memory-edit-gallery').value);
  if (!targetGallery) {
    status.className = 'status error';
    status.textContent = 'Pilih galeri tujuan terlebih dahulu.';
    return;
  }
  const biodata = isBiodataGallery(targetGallery);
  const instagramInput = biodata ? $<HTMLInputElement>('memory-edit-instagram').value.trim() : '';
  const whatsappInput = biodata ? $<HTMLInputElement>('memory-edit-whatsapp').value.trim() : '';
  const instagramUrl = getInstagramUrl(instagramInput);
  const whatsappUrl = getWhatsAppUrl(whatsappInput);

  if (instagramInput && !instagramUrl) {
    status.className = 'status error';
    status.textContent = 'Masukkan username Instagram atau tautan profil yang valid.';
    return;
  }
  if (whatsappInput && !whatsappUrl) {
    status.className = 'status error';
    status.textContent = 'Masukkan nomor WhatsApp dengan kode negara, misalnya 628123456789.';
    return;
  }

  button.disabled = true;
  button.textContent = 'Menyimpan...';

  try {
    const batch = writeBatch(db);
    let newCoverUrl = memory.image_url;
    let newPhotoCount = memory.photo_count;
    const removeBgChecked = $<HTMLInputElement>('memory-edit-remove-bg').checked;

    if (processedEditCoverUrl && processedEditFullUrl) {
      newCoverUrl = processedEditCoverUrl;
      const fullPhotoUrl = processedEditFullUrl;

      const photosRef = query(
        collection(db, 'memories', memory.id, 'photos'),
        where('memory_id', '==', memory.id),
        limit(25)
      );
      try {
        const oldSnap = navigator.onLine ? await getDocs(photosRef) : await getDocsFromCache(photosRef);
        oldSnap.docs.forEach((d) => batch.delete(d.ref));
      } catch {
        // ignore
      }

      const photoId = generateDocId();
      batch.set(doc(db, 'memories', memory.id, 'photos', photoId), {
        memory_id: memory.id,
        user_id: state.user.id,
        order: 0,
        image_url: fullPhotoUrl,
        created_at: serverTimestamp(),
      });
      newPhotoCount = 1;
      await saveLocalPhotos(memory.id, [fullPhotoUrl]);
    } else if (selectedEditFile) {
      newCoverUrl = removeBgChecked
        ? await removeImageBackground(selectedEditFile, 560, 155_000)
        : await compressImageFile(selectedEditFile, 560, 140_000);
      const fullPhotoUrl = removeBgChecked
        ? await removeImageBackground(selectedEditFile, 960, 340_000)
        : await compressImageFile(selectedEditFile, 1080, 350_000);

      // Remove old photos in subcollection
      const photosRef = query(
        collection(db, 'memories', memory.id, 'photos'),
        where('memory_id', '==', memory.id),
        limit(25)
      );
      try {
        const oldSnap = navigator.onLine ? await getDocs(photosRef) : await getDocsFromCache(photosRef);
        oldSnap.docs.forEach((d) => batch.delete(d.ref));
      } catch {
        // ignore
      }

      const photoId = generateDocId();
      batch.set(doc(db, 'memories', memory.id, 'photos', photoId), {
        memory_id: memory.id,
        user_id: state.user.id,
        order: 0,
        image_url: fullPhotoUrl,
        created_at: serverTimestamp(),
      });
      newPhotoCount = 1;
      await saveLocalPhotos(memory.id, [fullPhotoUrl]);
    }

    batch.update(doc(db, 'memories', memory.id), {
      gallery_id: targetGallery.id,
      memory_type: biodata ? 'individu' : 'bersama',
      name: title,
      message: $<HTMLTextAreaElement>('memory-edit-message').value.trim().slice(0, 1000) || null,
      birth_info: biodata ? $<HTMLInputElement>('memory-edit-birth-info').value.trim().slice(0, 150) || null : null,
      full_address: biodata ? $<HTMLInputElement>('memory-edit-full-address').value.trim().slice(0, 500) || null : null,
      instagram: instagramUrl ? new URL(instagramUrl).pathname.split('/').filter(Boolean)[0].slice(0, 200) : null,
      whatsapp: whatsappUrl ? (whatsappUrl.split('/').pop() || '').slice(0, 50) : null,
      image_url: newCoverUrl,
      photo_count: newPhotoCount,
      updated_at: serverTimestamp(),
    });

    const result = await commitWithOfflineSupport(
      batch.commit(),
      OperationType.UPDATE,
      `memories/${memory.id}`
    );

    await logActivity('update_memory', { memory_id: memory.id });
    state.activeGalleryId = targetGallery.id;
    selectedEditFile = null;
    processedEditCoverUrl = null;
    processedEditFullUrl = null;
    editingMemoryId = null;
    $<HTMLInputElement>('memory-edit-image-input').value = '';
    $('memory-edit-modal').classList.add('hidden');
    renderGalleryTabs();
    renderMemories();
    toast(
      result.queuedOffline
        ? 'Perubahan disimpan lokal (offline). Akan sinkron otomatis saat online.'
        : 'Memori berhasil diperbarui.',
      result.queuedOffline ? 'info' : 'success'
    );
  } catch (error) {
    console.error(error);
    status.className = 'status error';
    status.textContent = 'Gagal menyimpan perubahan: ' + (error instanceof Error ? error.message : String(error));
  } finally {
    button.disabled = false;
    button.textContent = 'Simpan perubahan →';
  }
});

// =========================================
// UPLOAD (ALBUM & BIODATA + EXCEL)
// =========================================
const dropzone = $('dropzone');
const imageInput = $<HTMLInputElement>('image-input');
const dropzoneContent = $('dropzone-content');
const galleryPreview = $('gallery-preview');
const memoryGalleryInput = $<HTMLSelectElement>('memory-gallery-input');
const albumFields = $('album-fields');
const biodataFields = $('biodata-fields');
const individualMethodInput = $<HTMLInputElement>('individual-entry-method');
const individualManualFields = $('individual-manual-fields');
const individualImportFields = $('individual-import-fields');
const importInput = $<HTMLInputElement>('memory-import-input');
const importPreview = $('individual-import-preview');
const downloadTemplateButton = $<HTMLButtonElement>('download-individual-template');
const quickDownloadTemplateButton = document.getElementById('quick-download-template') as HTMLButtonElement | null;
const uploadButton = $<HTMLButtonElement>('upload-btn');
const individualImageInput = $<HTMLInputElement>('individual-image-input');
const individualPhotoPreview = $<HTMLImageElement>('individual-photo-preview');
const individualClearPhotoBtn = $<HTMLButtonElement>('individual-clear-photo');
const individualRemoveBgInput = $<HTMLInputElement>('individual-remove-bg');

let selectedFiles: File[] = [];
let selectedIndividualFile: File | null = null;
let processedIndividualCoverUrl: string | null = null;
let processedIndividualFullUrl: string | null = null;
let individualPhotoSequence = 0;
let individualImportRows: ImportRow[] = [];
let importReadSequence = 0;

const canUploadMemories = () => state.user?.role === 'admin';
const getUploadBiodata = () => isBiodataGallery(getGalleryById(memoryGalleryInput.value));

const syncEntryMethodButtons = (mode: 'manual' | 'excel') => {
  $$<HTMLButtonElement>('[data-entry-method]').forEach((btn) => {
    const active = btn.dataset.entryMethod === mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
};

const setIndividualEntryMethod = (mode: 'manual' | 'excel') => {
  individualMethodInput.value = mode;
  syncEntryMethodButtons(mode);
  updateUploadMode();
  const activeTabId = document.querySelector('.tab-content.active')?.id.replace(/^tab-/, '') || 'gallery';
  if (activeTabId === 'upload') markActiveTab('upload');
};

const updateUploadMode = () => {
  const biodataMode = getUploadBiodata();
  const method = individualMethodInput.value === 'excel' ? 'excel' : 'manual';
  const excelMode = biodataMode && method === 'excel';
  syncEntryMethodButtons(method);
  albumFields.classList.toggle('hidden', biodataMode);
  biodataFields.classList.toggle('hidden', !biodataMode);
  individualManualFields.classList.toggle('hidden', excelMode);
  individualImportFields.classList.toggle('hidden', !excelMode);

  let ready = Boolean(getGalleryById(memoryGalleryInput.value));
  let label = 'Simpan album';
  if (biodataMode) {
    ready = ready && (excelMode ? individualImportRows.length > 0 : true);
    label = excelMode ? 'Impor data individu' : 'Simpan data individu';
  } else {
    ready = ready && selectedFiles.length > 0;
  }
  uploadButton.disabled = !ready;
  uploadButton.innerHTML = `${label} <span>→</span>`;
};

memoryGalleryInput.addEventListener('change', () => {
  updateUploadMode();
  const activeTabId = document.querySelector('.tab-content.active')?.id.replace(/^tab-/, '') || 'gallery';
  if (activeTabId === 'upload') markActiveTab('upload');
});

$$<HTMLButtonElement>('[data-entry-method]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.entryMethod === 'excel' ? 'excel' : 'manual';
    setIndividualEntryMethod(mode);
  });
});

updateUploadMode();

const normalizeImportHeader = (value: unknown) =>
  String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const IMPORT_FIELD_ALIASES: Record<keyof ImportRow, string[]> = {
  name: ['nama', 'nama lengkap', 'name'],
  birth_info: ['tanggal acara', 'ttl', 'tanggal lahir', 'tanggal acara ttl', 'tanggal'],
  full_address: ['daerah', 'alamat', 'alamat lengkap', 'daerah alamat', 'address'],
  message: ['caption', 'keterangan', 'pesan', 'catatan', 'message'],
  instagram: ['instagram', 'ig', 'instagram username'],
  whatsapp: ['whatsapp', 'wa', 'nomor whatsapp', 'nomor wa', 'telepon', 'phone'],
};

const resolveImportField = (header: unknown): keyof ImportRow | null => {
  const normalized = normalizeImportHeader(header);
  if (!normalized) return null;
  for (const [field, aliases] of Object.entries(IMPORT_FIELD_ALIASES)) {
    if (aliases.some((alias) => normalized === alias || normalized.startsWith(`${alias} `))) {
      return field as keyof ImportRow;
    }
  }
  return null;
};

const readIndividualSpreadsheet = async (file: File) => {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) return { rows: [] as ImportRow[], skippedContacts: 0, missingName: true };

  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, blankrows: false, defval: '' });
  if (matrix.length < 2) return { rows: [] as ImportRow[], skippedContacts: 0, missingName: false };

  const headers = matrix[0].map(resolveImportField);
  if (!headers.includes('name')) return { rows: [] as ImportRow[], skippedContacts: 0, missingName: true };

  const rows: ImportRow[] = [];
  let skippedContacts = 0;
  matrix.slice(1).forEach((cells) => {
    const record: Partial<Record<keyof ImportRow, unknown>> = {};
    headers.forEach((field, index) => {
      if (!field || record[field] !== undefined) return;
      record[field] = cells[index] ?? '';
    });
    const name = String(record.name || '')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 150);
    if (!name) return;

    const instagramInput = String(record.instagram || '').trim();
    const whatsappInput = String(record.whatsapp || '').trim();
    const instagramUrl = getInstagramUrl(instagramInput);
    const whatsappUrl = getWhatsAppUrl(whatsappInput);
    if ((instagramInput && !instagramUrl) || (whatsappInput && !whatsappUrl)) skippedContacts += 1;

    rows.push({
      name,
      birth_info: String(record.birth_info || '').trim().slice(0, 150) || null,
      full_address: String(record.full_address || '').trim().slice(0, 500) || null,
      message: String(record.message || '').trim().slice(0, 1000) || null,
      instagram: instagramUrl ? new URL(instagramUrl).pathname.split('/').filter(Boolean)[0].slice(0, 200) : null,
      whatsapp: whatsappUrl ? (whatsappUrl.split('/').pop() || '').slice(0, 50) : null,
    });
  });

  return { rows, skippedContacts, missingName: false };
};

const resetIndividualPhotoSelection = () => {
  individualPhotoSequence += 1;
  selectedIndividualFile = null;
  processedIndividualCoverUrl = null;
  processedIndividualFullUrl = null;
  individualImageInput.value = '';
  individualPhotoPreview.src = PLACEHOLDER.image;
  individualPhotoPreview.className = 'memory-edit-preview is-placeholder';
  individualClearPhotoBtn.classList.add('hidden');
};

const renderIndividualPhotoPreview = async () => {
  const sequence = ++individualPhotoSequence;
  const status = $('upload-status');
  if (!selectedIndividualFile) {
    resetIndividualPhotoSelection();
    return;
  }

  individualClearPhotoBtn.classList.remove('hidden');
  if (individualRemoveBgInput.checked) {
    status.className = 'status';
    status.textContent = 'Menghapus background foto individu...';
    try {
      const [coverCutout, fullCutout] = await Promise.all([
        removeImageBackground(selectedIndividualFile, 560, 155_000),
        removeImageBackground(selectedIndividualFile, 960, 340_000),
      ]);
      if (sequence !== individualPhotoSequence) return;
      processedIndividualCoverUrl = coverCutout;
      processedIndividualFullUrl = fullCutout;
      individualPhotoPreview.src = coverCutout;
      individualPhotoPreview.className = 'memory-edit-preview is-cutout';
      status.className = 'status success';
      status.textContent = 'Background foto individu dihapus dan siap disimpan.';
    } catch (err) {
      if (sequence !== individualPhotoSequence) return;
      processedIndividualCoverUrl = null;
      processedIndividualFullUrl = null;
      status.className = 'status error';
      status.textContent =
        'Gagal menghapus background otomatis: ' + (err instanceof Error ? err.message : String(err));
    }
    return;
  }

  processedIndividualCoverUrl = null;
  processedIndividualFullUrl = null;
  const reader = new FileReader();
  reader.onload = () => {
    if (sequence !== individualPhotoSequence) return;
    individualPhotoPreview.src = String(reader.result || PLACEHOLDER.image);
    individualPhotoPreview.className = 'memory-edit-preview';
    status.className = 'status';
    status.textContent = '';
  };
  reader.onerror = () => {
    if (sequence !== individualPhotoSequence) return;
    resetIndividualPhotoSelection();
    status.className = 'status error';
    status.textContent = 'Foto tidak dapat dibaca. Coba pilih file lain.';
  };
  reader.readAsDataURL(selectedIndividualFile);
};

individualPhotoPreview.src = PLACEHOLDER.image;

individualImageInput.addEventListener('change', async (event) => {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] || null;
  const status = $('upload-status');
  if (!file) {
    resetIndividualPhotoSelection();
    return;
  }
  if (!canUploadMemories()) {
    resetIndividualPhotoSelection();
    return toast('Hanya administrator yang dapat menambah data.', 'error');
  }
  if (!file.type.startsWith('image/')) {
    resetIndividualPhotoSelection();
    status.className = 'status error';
    status.textContent = 'File foto harus berupa gambar.';
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    resetIndividualPhotoSelection();
    status.className = 'status error';
    status.textContent = 'Ukuran foto maksimal 5 MB.';
    return;
  }
  selectedIndividualFile = file;
  await renderIndividualPhotoPreview();
});

individualRemoveBgInput.addEventListener('change', () => {
  if (selectedIndividualFile) void renderIndividualPhotoPreview();
});

individualClearPhotoBtn.addEventListener('click', () => {
  resetIndividualPhotoSelection();
  $('upload-status').className = 'status';
  $('upload-status').textContent = '';
});

const resetIndividualManualFields = () => {
  [
    'individual-name-input',
    'individual-birth-info-input',
    'individual-address-input',
    'individual-caption-input',
    'individual-instagram-input',
    'individual-whatsapp-input',
  ].forEach((id) => {
    $<HTMLInputElement>(id).value = '';
  });
  resetIndividualPhotoSelection();
};

const downloadExcelTemplate = (triggerBtn?: HTMLButtonElement | null) => {
  if (!canUploadMemories()) {
    toast('Hanya administrator yang dapat mengunduh template.', 'error');
    return;
  }
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const sheet = XLSX.utils.aoa_to_sheet([
      ['Nama', 'Tanggal acara / TTL', 'Daerah / Alamat', 'Caption', 'Instagram', 'WhatsApp'],
      ['Contoh: Ahmad Fauzi', '12 Mei 2024', 'Kec. Sukamaju, Kab. Bandung', 'Alumni angkatan 2020', '@ahmadfauzi', '628123456789'],
    ]);
    sheet['!cols'] = [{ wch: 28 }, { wch: 22 }, { wch: 34 }, { wch: 34 }, { wch: 20 }, { wch: 18 }];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Data Individu');

    const filename = 'template-data-individu.xlsx';
    const data = XLSX.write(book, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
    const blob = new Blob([data], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('Template Excel berhasil diunduh (template-data-individu.xlsx).', 'success');
  } catch (error) {
    console.error(error);
    try {
      const sheet = XLSX.utils.aoa_to_sheet([
        ['Nama', 'Tanggal acara / TTL', 'Daerah / Alamat', 'Caption', 'Instagram', 'WhatsApp'],
        ['Contoh: Ahmad Fauzi', '12 Mei 2024', 'Kec. Sukamaju, Kab. Bandung', 'Alumni angkatan 2020', '@ahmadfauzi', '628123456789'],
      ]);
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, sheet, 'Data Individu');
      XLSX.writeFile(book, 'template-data-individu.xlsx');
      toast('Template Excel berhasil diunduh.', 'success');
    } catch (fallbackErr) {
      toast(
        'Gagal membuat template Excel: ' + (fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)),
        'error'
      );
    }
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
};

downloadTemplateButton.addEventListener('click', () => downloadExcelTemplate(downloadTemplateButton));
quickDownloadTemplateButton?.addEventListener('click', () => downloadExcelTemplate(quickDownloadTemplateButton));

importInput.addEventListener('change', async (event) => {
  const file = (event.target as HTMLInputElement).files?.[0];
  const sequence = ++importReadSequence;
  individualImportRows = [];
  importPreview.textContent = '';
  updateUploadMode();
  if (!file) return;

  importPreview.textContent = 'Membaca file...';
  try {
    const result = await readIndividualSpreadsheet(file);
    if (sequence !== importReadSequence) return;
    if (result.missingName) {
      importPreview.textContent = 'Kolom Nama tidak ditemukan. Gunakan template Excel yang tersedia.';
    } else if (!result.rows.length) {
      importPreview.textContent = 'Tidak ada baris dengan nama yang terisi.';
    } else if (result.rows.length > 200) {
      importPreview.textContent = 'Maksimal 200 baris per impor. Pecah file menjadi beberapa bagian.';
    } else {
      individualImportRows = result.rows;
      const contactNote = result.skippedContacts
        ? ` ${result.skippedContacts} kontak Instagram/WhatsApp tidak valid dan dilewati.`
        : '';
      importPreview.textContent = `${result.rows.length} baris siap diimpor.${contactNote}`;
    }
  } catch (error) {
    console.error(error);
    if (sequence !== importReadSequence) return;
    importPreview.textContent = 'Gagal membaca file. Pastikan format Excel/CSV sesuai template.';
  }
  updateUploadMode();
});

dropzone.addEventListener('click', () => {
  if (!canUploadMemories()) return toast('Hanya administrator yang dapat menambah album.', 'error');
  if (getUploadBiodata()) return toast('Tab Biodata tidak memakai foto album.', 'info');
  imageInput.click();
});
dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('dragover');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  if (!canUploadMemories()) return toast('Hanya administrator yang dapat menambah album.', 'error');
  if (getUploadBiodata()) return toast('Tab Biodata tidak memakai foto album.', 'info');
  const files = [...(e.dataTransfer?.files || [])].filter((file) => file.type.startsWith('image/'));
  if (files.length) handleFiles(files);
  else toast('File harus berupa gambar', 'error');
});
imageInput.addEventListener('change', (e) => {
  const target = e.target as HTMLInputElement;
  if (!canUploadMemories()) {
    target.value = '';
    return toast('Hanya administrator yang dapat menambah album.', 'error');
  }
  if (getUploadBiodata()) {
    target.value = '';
    return toast('Tab Biodata tidak memakai foto album.', 'info');
  }
  handleFiles([...(target.files || [])]);
});

const handleFiles = (files: File[]) => {
  if (!canUploadMemories()) return toast('Hanya administrator yang dapat menambah album.', 'error');
  if (getUploadBiodata()) return;
  const validFiles = files.filter((file) => file.type.startsWith('image/') && file.size <= 5 * 1024 * 1024);
  if (validFiles.length !== files.length) {
    toast('Beberapa foto dilewati karena bukan gambar atau lebih dari 5 MB.', 'error');
  }
  if (!validFiles.length) return;
  selectedFiles = validFiles.slice(0, 20);
  if (validFiles.length > 20) toast('Maksimal 20 foto dalam satu album.', 'error');

  galleryPreview.innerHTML = '';
  selectedFiles.forEach((file) => {
    const reader = new FileReader();
    reader.onload = (event) => {
      const item = document.createElement('img');
      item.src = String(event.target?.result || '');
      item.alt = `Pratinjau ${file.name}`;
      galleryPreview.appendChild(item);
    };
    reader.readAsDataURL(file);
  });
  dropzoneContent.classList.add('hidden');
  galleryPreview.classList.remove('hidden');
  updateUploadMode();
};

const handleAlbumUpload = async () => {
  if (!canUploadMemories()) return toast('Hanya administrator yang dapat menambah album.', 'error');
  if (!state.user) return toast('User belum siap', 'error');
  if (!(await ensureCloudWriteSession())) return;

  const targetGallery = getGalleryById(memoryGalleryInput.value);
  const btn = uploadButton;
  const status = $('upload-status');
  status.className = 'status';
  status.textContent = '';
  if (!targetGallery) {
    status.className = 'status error';
    status.textContent = 'Pilih galeri tujuan terlebih dahulu.';
    return;
  }
  if (!selectedFiles.length) {
    status.className = 'status error';
    status.textContent = 'Pilih foto album dulu.';
    return;
  }
  const name = $<HTMLInputElement>('memory-name-input').value.trim().slice(0, 150);
  if (!name) {
    status.className = 'status error';
    status.textContent = 'Masukkan judul album.';
    return;
  }
  const message = $<HTMLTextAreaElement>('memory-message-input').value.trim().slice(0, 1000);
  btn.disabled = true;
  btn.textContent = '⏳ Memproses & menyimpan...';

  try {
    const removeBg = $<HTMLInputElement>('upload-remove-bg').checked;
    const coverDataUrl = removeBg
      ? await removeImageBackground(selectedFiles[0], 560, 155_000)
      : await compressImageFile(selectedFiles[0], 560, 140_000);
    const fullPhotos = await Promise.all(
      selectedFiles.map((file) =>
        removeBg
          ? removeImageBackground(file, 960, 340_000)
          : compressImageFile(file, 1080, 350_000)
      )
    );

    const memoryId = generateDocId();
    const batch = writeBatch(db);
    batch.set(doc(db, 'memories', memoryId), {
      user_id: state.user.id,
      image_url: coverDataUrl,
      name,
      message: message || null,
      memory_type: 'bersama',
      gallery_id: targetGallery.id,
      photo_count: fullPhotos.length,
      visibility: 'members',
      created_at: serverTimestamp(),
      updated_at: serverTimestamp(),
    });

    fullPhotos.forEach((photoDataUrl, index) => {
      const photoId = generateDocId();
      batch.set(doc(db, 'memories', memoryId, 'photos', photoId), {
        memory_id: memoryId,
        user_id: state.user!.id,
        order: index,
        image_url: photoDataUrl,
        created_at: serverTimestamp(),
      });
    });

    await saveLocalPhotos(memoryId, fullPhotos);
    const result = await commitWithOfflineSupport(
      batch.commit(),
      OperationType.CREATE,
      `memories/${memoryId}`
    );

    await logActivity('upload_memory', { gallery_id: targetGallery.id, photo_count: fullPhotos.length });

    status.className = 'status success';
    status.textContent = result.queuedOffline
      ? '✅ Album tersimpan lokal (offline). Akan sinkron otomatis saat online.'
      : '✅ Album berhasil disimpan!';

    selectedFiles = [];
    $<HTMLInputElement>('memory-name-input').value = '';
    $<HTMLTextAreaElement>('memory-message-input').value = '';
    imageInput.value = '';
    galleryPreview.innerHTML = '';
    galleryPreview.classList.add('hidden');
    dropzoneContent.classList.remove('hidden');

    state.activeGalleryId = targetGallery.id;
    renderGalleryTabs();
    renderMemories();
    switchTab('gallery');
    if (result.queuedOffline) {
      toast('Album tersimpan lokal (offline). Akan sinkron saat online.', 'info', 4000);
    }
  } catch (e) {
    console.error(e);
    status.className = 'status error';
    status.textContent = '❌ Gagal: ' + (e instanceof Error ? e.message : String(e));
  } finally {
    updateUploadMode();
  }
};

const handleIndividualUpload = async (targetGallery: GalleryItem) => {
  if (!canUploadMemories()) return toast('Hanya administrator yang dapat menambah data.', 'error');
  if (!state.user) return toast('User belum siap', 'error');
  if (!(await ensureCloudWriteSession())) return;

  const btn = uploadButton;
  const status = $('upload-status');
  status.className = 'status';
  status.textContent = '';
  const excelMode = individualMethodInput.value === 'excel';
  let records: ImportRow[];

  if (excelMode) {
    if (!individualImportRows.length) {
      status.className = 'status error';
      status.textContent = 'Pilih file Excel atau CSV yang berisi data individu terlebih dahulu.';
      return;
    }
    records = individualImportRows;
  } else {
    const name = $<HTMLInputElement>('individual-name-input').value.trim().slice(0, 150);
    if (!name) {
      status.className = 'status error';
      status.textContent = 'Masukkan nama individu terlebih dahulu.';
      return;
    }
    const instagramInput = $<HTMLInputElement>('individual-instagram-input').value.trim();
    const whatsappInput = $<HTMLInputElement>('individual-whatsapp-input').value.trim();
    const instagramUrl = getInstagramUrl(instagramInput);
    const whatsappUrl = getWhatsAppUrl(whatsappInput);
    if (instagramInput && !instagramUrl) {
      status.className = 'status error';
      status.textContent = 'Masukkan username Instagram atau tautan profil yang valid.';
      return;
    }
    if (whatsappInput && !whatsappUrl) {
      status.className = 'status error';
      status.textContent = 'Masukkan nomor WhatsApp dengan kode negara, misalnya 628123456789.';
      return;
    }
    records = [
      {
        name,
        birth_info: $<HTMLInputElement>('individual-birth-info-input').value.trim().slice(0, 150) || null,
        full_address: $<HTMLInputElement>('individual-address-input').value.trim().slice(0, 500) || null,
        message: $<HTMLTextAreaElement>('individual-caption-input').value.trim().slice(0, 1000) || null,
        instagram: instagramUrl ? new URL(instagramUrl).pathname.split('/').filter(Boolean)[0].slice(0, 200) : null,
        whatsapp: whatsappUrl ? (whatsappUrl.split('/').pop() || '').slice(0, 50) : null,
      },
    ];
  }

  btn.disabled = true;
  btn.textContent = '⏳ Memproses & menyimpan...';
  try {
    let manualCoverUrl = PLACEHOLDER.image;
    let manualFullUrl: string | null = null;
    if (!excelMode && selectedIndividualFile) {
      if (individualRemoveBgInput.checked) {
        manualCoverUrl =
          processedIndividualCoverUrl || (await removeImageBackground(selectedIndividualFile, 560, 155_000));
        manualFullUrl =
          processedIndividualFullUrl || (await removeImageBackground(selectedIndividualFile, 960, 340_000));
      } else {
        manualCoverUrl = await compressImageFile(selectedIndividualFile, 560, 140_000);
        manualFullUrl = await compressImageFile(selectedIndividualFile, 1080, 350_000);
      }
    }

    const batch = writeBatch(db);
    let savedMemoryIdWithPhoto: string | null = null;
    records.forEach((record, index) => {
      const memoryId = generateDocId();
      const hasPhoto = !excelMode && index === 0 && Boolean(manualFullUrl);
      batch.set(doc(db, 'memories', memoryId), {
        user_id: state.user!.id,
        image_url: hasPhoto ? manualCoverUrl : PLACEHOLDER.image,
        memory_type: 'individu',
        gallery_id: targetGallery.id,
        name: record.name,
        birth_info: record.birth_info,
        full_address: record.full_address,
        message: record.message,
        instagram: record.instagram,
        whatsapp: record.whatsapp,
        photo_count: hasPhoto ? 1 : 0,
        visibility: 'members',
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      });
      if (hasPhoto && manualFullUrl) {
        savedMemoryIdWithPhoto = memoryId;
        const photoId = generateDocId();
        batch.set(doc(db, 'memories', memoryId, 'photos', photoId), {
          memory_id: memoryId,
          user_id: state.user!.id,
          order: 0,
          image_url: manualFullUrl,
          created_at: serverTimestamp(),
        });
      }
    });

    if (savedMemoryIdWithPhoto && manualFullUrl) {
      await saveLocalPhotos(savedMemoryIdWithPhoto, [manualFullUrl]);
    }

    const result = await commitWithOfflineSupport(batch.commit(), OperationType.CREATE, 'memories');
    await logActivity('upload_memory', { gallery_id: targetGallery.id, count: records.length });

    status.className = 'status success';
    status.textContent = excelMode
      ? `✅ ${records.length} data individu berhasil diimpor!`
      : '✅ Data individu berhasil disimpan!';

    resetIndividualManualFields();
    individualImportRows = [];
    importInput.value = '';
    importPreview.textContent = '';

    state.activeGalleryId = targetGallery.id;
    renderGalleryTabs();
    renderMemories();
    switchTab('gallery');
    if (result.queuedOffline) {
      toast('Data tersimpan lokal (offline). Akan sinkron otomatis saat online.', 'info', 4000);
    }
  } catch (error) {
    console.error(error);
    status.className = 'status error';
    status.textContent = '❌ Gagal: ' + (error instanceof Error ? error.message : String(error));
  } finally {
    updateUploadMode();
  }
};

uploadButton.addEventListener('click', () => {
  if (!canUploadMemories()) return toast('Hanya administrator yang dapat menambah data.', 'error');
  const targetGallery = getGalleryById(memoryGalleryInput.value);
  if (!targetGallery) {
    const status = $('upload-status');
    status.className = 'status error';
    status.textContent = 'Pilih galeri tujuan terlebih dahulu.';
    return;
  }
  if (isBiodataGallery(targetGallery)) return handleIndividualUpload(targetGallery);
  return handleAlbumUpload();
});

// =========================================
// TABS
// =========================================
const markActiveTab = (name: string) => {
  const uploadMode = getUploadBiodata() && individualMethodInput.value === 'excel' ? 'excel' : 'manual';
  $$<HTMLButtonElement>('.tab-btn').forEach((btn) => {
    let isActive = false;
    if (name === 'gallery' && btn.dataset.tab === 'gallery') {
      isActive = String(btn.dataset.galleryId) === String(state.activeGalleryId);
    } else if (name === 'upload' && btn.dataset.tab === 'upload') {
      isActive = (btn.dataset.uploadMode || 'manual') === uploadMode;
    } else {
      isActive = btn.dataset.tab === name;
    }
    btn.classList.toggle('active', isActive);
  });
  $$<HTMLElement>('.tab-content').forEach((content) => content.classList.toggle('active', content.id === `tab-${name}`));
};

const switchTab = (name: string, uploadMode?: 'manual' | 'excel') => {
  if (['upload', 'admin'].includes(name) && state.user?.role !== 'admin') {
    toast('Fitur ini hanya tersedia untuk administrator.', 'error');
    name = 'gallery';
  }
  if (name === 'upload') fillUploadGallerySelect(uploadMode);
  markActiveTab(name);
  $('gallery-toolbar').classList.toggle('hidden', name !== 'gallery');
  if (name === 'gallery') renderMemories();
  if (name === 'admin') loadAdminData();
  ensureAppGuard();
};

document.querySelector('.tabs-shell')?.addEventListener('click', (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>('.tab-btn');
  if (!button) return;
  if (button.dataset.tab === 'gallery') state.activeGalleryId = button.dataset.galleryId || null;
  const uploadMode =
    button.dataset.tab === 'upload'
      ? button.dataset.uploadMode === 'excel'
        ? 'excel'
        : 'manual'
      : undefined;
  switchTab(button.dataset.tab || 'gallery', uploadMode);
});

$$<HTMLButtonElement>('.subtab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    $$('.subtab-btn').forEach((b) => b.classList.toggle('active', b === btn));
    $$('.subtab-content').forEach((c) => c.classList.toggle('active', c.id === `subtab-${btn.dataset.subtab}`));
  });
});

// =========================================
// ADMIN PANEL
// =========================================
const loadAdminData = async () => {
  if (state.user?.role !== 'admin') return;

  try {
    if (navigator.onLine && auth.currentUser) {
      const [uCount, mCount, lCount] = await Promise.all([
        getCountFromServer(collection(db, 'users')),
        getCountFromServer(collection(db, 'memories')),
        getCountFromServer(collection(db, 'activity_logs')),
      ]);
      $('stat-users').textContent = String(uCount.data().count ?? 0);
      $('stat-memories').textContent = String(mCount.data().count ?? state.memories.length);
      $('stat-logs').textContent = String(lCount.data().count ?? 0);
    } else {
      $('stat-memories').textContent = String(state.memories.length);
    }
  } catch (err) {
    console.warn('Stats load warning:', err);
    $('stat-memories').textContent = String(state.memories.length);
  }

  await Promise.all([loadUsersTable(), loadGalleriesAdmin(), loadLogsTable()]);
};

const loadUsersTable = async () => {
  const q = query(collection(db, 'users'), orderBy('created_at', 'desc'), limit(200));
  let usersList: AppUser[] = [];
  try {
    const snap = navigator.onLine && auth.currentUser ? await getDocs(q) : await getDocsFromCache(q);
    usersList = snap.docs.map((docSnap) => {
      const u = docSnap.data();
      return {
        id: docSnap.id,
        uid: String(u.uid || docSnap.id),
        email: String(u.email || ''),
        full_name: u.full_name ? String(u.full_name) : null,
        avatar_url: u.avatar_url ? String(u.avatar_url) : null,
        role: u.role === 'admin' ? 'admin' : 'user',
        active_device_id: u.active_device_id ? String(u.active_device_id) : null,
        active_device_info: u.active_device_info ? String(u.active_device_info) : null,
        last_active_at: toIsoString(u.last_active_at),
        created_at: toIsoString(u.created_at),
        address: u.address ? String(u.address) : null,
        instagram: u.instagram ? String(u.instagram) : null,
        whatsapp: u.whatsapp ? String(u.whatsapp) : null,
        bio: u.bio ? String(u.bio) : null,
      };
    });
  } catch (error) {
    if (isOfflineFirestoreError(error)) {
      try {
        const cached = await getDocsFromCache(q);
        usersList = cached.docs.map((docSnap) => {
          const u = docSnap.data();
          return {
            id: docSnap.id,
            uid: String(u.uid || docSnap.id),
            email: String(u.email || ''),
            full_name: u.full_name ? String(u.full_name) : null,
            avatar_url: u.avatar_url ? String(u.avatar_url) : null,
            role: u.role === 'admin' ? 'admin' : 'user',
            active_device_id: u.active_device_id ? String(u.active_device_id) : null,
            active_device_info: u.active_device_info ? String(u.active_device_info) : null,
            last_active_at: toIsoString(u.last_active_at),
            created_at: toIsoString(u.created_at),
            address: u.address ? String(u.address) : null,
            instagram: u.instagram ? String(u.instagram) : null,
            whatsapp: u.whatsapp ? String(u.whatsapp) : null,
            bio: u.bio ? String(u.bio) : null,
          };
        });
      } catch {
        usersList = state.user ? [state.user] : [];
      }
    } else {
      handleFirestoreError(error, OperationType.LIST, 'users');
    }
  }

  $('stat-users').textContent = String(usersList.length);
  const tbody = $('users-tbody');
  if (!usersList.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted" style="text-align:center;padding:20px">Belum ada user</td></tr>`;
    return;
  }

  tbody.innerHTML = usersList
    .map(
      (u) => `
    <tr>
      <td>${escapeHtml(u.email)}${u.id === state.user?.id ? ' <small class="muted">(anda)</small>' : ''}</td>
      <td>${escapeHtml(u.full_name || '-')}</td>
      <td><span class="role-badge ${u.role}">${u.role === 'admin' ? 'Admin' : 'User'}</span></td>
      <td>${u.active_device_id ? escapeHtml(u.active_device_info || 'Aktif') : '<span class="muted">-</span>'}</td>
      <td>
        <button class="btn-small btn-profile" data-edit-profile="${escapeHtml(u.id)}">Atur profil</button>
        <button class="btn-small btn-warn" data-toggle-role="${escapeHtml(u.id)}" data-current-role="${u.role}">
          ${u.role === 'admin' ? 'Jadikan user' : 'Jadikan admin'}
        </button>
        <button class="btn-small btn-danger" data-reset-device="${escapeHtml(u.id)}">Reset Device</button>
      </td>
    </tr>
  `
    )
    .join('');

  tbody.querySelectorAll<HTMLButtonElement>('[data-edit-profile]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const profile = usersList.find((user) => String(user.id) === String(btn.dataset.editProfile));
      if (!profile) return toast('Profil pengguna tidak ditemukan.', 'error');
      $('profile-edit-form').dataset.userId = profile.id;
      $('profile-edit-user').textContent = profile.full_name || profile.email;
      $<HTMLInputElement>('edit-profile-address').value = profile.address || '';
      $<HTMLInputElement>('edit-profile-instagram').value = profile.instagram || '';
      $<HTMLInputElement>('edit-profile-whatsapp').value = profile.whatsapp || '';
      $<HTMLTextAreaElement>('edit-profile-bio').value = profile.bio || '';
      $('profile-edit-status').className = 'status';
      $('profile-edit-status').textContent = '';
      ensureAppGuard();
      $('profile-edit-modal').classList.remove('hidden');
    });
  });

  tbody.querySelectorAll<HTMLButtonElement>('[data-toggle-role]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.toggleRole || '';
      const newRole: 'admin' | 'user' = btn.dataset.currentRole === 'admin' ? 'user' : 'admin';
      if (id === state.user?.id) {
        return toast('Role akun yang sedang digunakan tidak dapat diubah.', 'error');
      }
      const adminCount = usersList.filter((u) => u.role === 'admin').length;
      if (newRole === 'user' && adminCount <= 1) {
        return toast('Setidaknya satu administrator harus tetap aktif.', 'error');
      }

      try {
        const batch = writeBatch(db);
        batch.update(doc(db, 'users', id), {
          role: newRole,
          last_active_at: serverTimestamp(),
        });
        if (newRole === 'admin') {
          batch.set(doc(db, 'admins', id), {
            uid: id,
            granted_by: state.user!.id,
            created_at: serverTimestamp(),
          });
        } else {
          batch.delete(doc(db, 'admins', id));
        }
        const result = await commitWithOfflineSupport(batch.commit(), OperationType.UPDATE, `users/${id}`);
        toast(
          result.queuedOffline ? `Role diubah ke ${newRole} (offline queue)` : `Role diubah ke ${newRole}`,
          result.queuedOffline ? 'info' : 'success'
        );
        logActivity('admin_change_role', { target_id: id, new_role: newRole });
        await loadUsersTable();
      } catch (err) {
        toast('Gagal: ' + (err instanceof Error ? err.message : String(err)), 'error');
      }
    });
  });

  tbody.querySelectorAll<HTMLButtonElement>('[data-reset-device]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.resetDevice || '';
      if (!window.confirm('Reset device user ini?')) return;
      try {
        const batch = writeBatch(db);
        batch.update(doc(db, 'users', id), {
          active_device_id: null,
          active_device_info: null,
          last_active_at: serverTimestamp(),
        });
        const result = await commitWithOfflineSupport(batch.commit(), OperationType.UPDATE, `users/${id}`);
        toast(result.queuedOffline ? 'Device direset (offline queue)' : 'Device direset', 'success');
        logActivity('admin_reset_device', { target_id: id });
        await loadUsersTable();
      } catch (err) {
        toast('Gagal: ' + (err instanceof Error ? err.message : String(err)), 'error');
      }
    });
  });
};

const loadGalleriesAdmin = () => {
  const tbody = $('galleries-tbody');
  if (!tbody) return;
  if (!state.galleries.length) {
    tbody.innerHTML =
      '<tr><td colspan="3" class="muted" style="text-align:center;padding:20px">Belum ada galeri</td></tr>';
    return;
  }

  tbody.innerHTML = state.galleries
    .map((gallery) => {
      const count = state.memories.filter((memory) => String(memory.gallery_id) === String(gallery.id)).length;
      return `
      <tr>
        <td><input class="gallery-name-input" type="text" maxlength="60" value="${escapeHtml(gallery.name)}" aria-label="Nama tab ${escapeHtml(gallery.name)}" /></td>
        <td>${count}</td>
        <td><button class="btn-small btn-profile" data-save-gallery="${escapeHtml(gallery.id)}" type="button">Simpan nama</button></td>
      </tr>
    `;
    })
    .join('');

  tbody.querySelectorAll<HTMLButtonElement>('[data-save-gallery]').forEach((button) => {
    const row = button.closest('tr');
    const input = row?.querySelector<HTMLInputElement>('.gallery-name-input') || null;
    button.addEventListener('click', () => renameGallery(button.dataset.saveGallery || '', input, button));
    input?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      renameGallery(button.dataset.saveGallery || '', input, button);
    });
  });
};

const renameGallery = async (id: string, input: HTMLInputElement | null, button: HTMLButtonElement) => {
  if (state.user?.role !== 'admin') return toast('Akses administrator diperlukan.', 'error');
  if (!(await ensureCloudWriteSession())) return;
  const gallery = getGalleryById(id);
  if (!gallery || !input) return;
  const name = input.value.trim().slice(0, 60);
  if (!name) return toast('Nama galeri tidak boleh kosong.', 'error');
  if (name === gallery.name) return toast('Nama galeri belum berubah.', 'info');
  if (state.galleries.some((g) => g.id !== gallery.id && g.name.trim().toLowerCase() === name.toLowerCase())) {
    return toast('Nama galeri sudah dipakai.', 'error');
  }

  button.disabled = true;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'galleries', gallery.id), {
      name,
      sort_order: gallery.sort_order,
    });
    const result = await commitWithOfflineSupport(batch.commit(), OperationType.UPDATE, `galleries/${gallery.id}`);
    logActivity('rename_gallery', { gallery_id: gallery.id, name });
    toast(result.queuedOffline ? 'Nama tab diperbarui lokal (offline).' : 'Nama tab diperbarui.', 'success');
  } catch (err) {
    toast('Gagal mengubah nama: ' + (err instanceof Error ? err.message : String(err)), 'error');
  } finally {
    button.disabled = false;
  }
};

$('gallery-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (state.user?.role !== 'admin') return toast('Akses administrator diperlukan.', 'error');
  if (!(await ensureCloudWriteSession())) return;

  const input = $<HTMLInputElement>('gallery-name-input');
  const status = $('gallery-admin-status');
  const button = (event.submitter as HTMLButtonElement | null) || $<HTMLButtonElement>('gallery-form button[type="submit"]');
  const name = input.value.trim().slice(0, 60);
  status.className = 'status';
  if (!name) {
    status.className = 'status error';
    status.textContent = 'Isi nama galeri terlebih dahulu.';
    return;
  }
  if (state.galleries.some((gallery) => gallery.name.trim().toLowerCase() === name.toLowerCase())) {
    status.className = 'status error';
    status.textContent = 'Nama galeri sudah dipakai.';
    return;
  }

  button.disabled = true;
  status.textContent = 'Menyimpan galeri...';
  try {
    const sortOrder =
      state.galleries.reduce((max, gallery) => Math.max(max, Number(gallery.sort_order) || 0), 0) + 1;
    const galleryId = generateDocId();
    const batch = writeBatch(db);
    batch.set(doc(db, 'galleries', galleryId), {
      name,
      slug: null,
      sort_order: sortOrder,
      visibility: 'members',
      created_by: state.user.id,
      created_at: serverTimestamp(),
    });
    const result = await commitWithOfflineSupport(batch.commit(), OperationType.CREATE, `galleries/${galleryId}`);
    input.value = '';
    status.className = 'status success';
    status.textContent = result.queuedOffline
      ? 'Galeri ditambahkan lokal (offline). Akan sinkron saat online.'
      : 'Galeri baru berhasil ditambahkan.';
    logActivity('create_gallery', { name });
  } catch (err) {
    status.className = 'status error';
    status.textContent = 'Gagal menambah galeri: ' + (err instanceof Error ? err.message : String(err));
  } finally {
    button.disabled = false;
  }
});

const loadLogsTable = async (search = '') => {
  const tbody = $('logs-tbody');
  const q = query(collection(db, 'activity_logs'), orderBy('created_at', 'desc'), limit(200));
  let rows: ActivityLogItem[] = [];
  try {
    const snap = navigator.onLine && auth.currentUser ? await getDocs(q) : await getDocsFromCache(q);
    rows = snap.docs.map((docSnap) => {
      const l = docSnap.data();
      return {
        id: docSnap.id,
        user_id: String(l.user_id || ''),
        user_email: l.user_email ? String(l.user_email) : null,
        user_name: l.user_name ? String(l.user_name) : null,
        action: String(l.action || ''),
        metadata: (l.metadata as Record<string, unknown>) || {},
        device_info: l.device_info ? String(l.device_info) : null,
        created_at: toIsoString(l.created_at),
      };
    });
  } catch (error) {
    if (isOfflineFirestoreError(error)) {
      try {
        const cached = await getDocsFromCache(q);
        rows = cached.docs.map((docSnap) => {
          const l = docSnap.data();
          return {
            id: docSnap.id,
            user_id: String(l.user_id || ''),
            user_email: l.user_email ? String(l.user_email) : null,
            user_name: l.user_name ? String(l.user_name) : null,
            action: String(l.action || ''),
            metadata: (l.metadata as Record<string, unknown>) || {},
            device_info: l.device_info ? String(l.device_info) : null,
            created_at: toIsoString(l.created_at),
          };
        });
      } catch {
        rows = [];
      }
    } else {
      console.error('LOGS ERR:', error);
      tbody.innerHTML = `<tr><td colspan="4" class="muted" style="text-align:center;padding:20px;color:#ef4444">Gagal load log</td></tr>`;
      return;
    }
  }

  $('stat-logs').textContent = String(rows.length);
  if (search) {
    const qText = search.toLowerCase();
    rows = rows.filter(
      (l) =>
        (l.action || '').toLowerCase().includes(qText) ||
        (l.user_email || '').toLowerCase().includes(qText) ||
        (l.user_name || '').toLowerCase().includes(qText)
    );
  }

  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="muted" style="text-align:center;padding:20px">${PLACEHOLDER.logEmpty}</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
    .map(
      (l) => `
    <tr>
      <td>${fmtDateTime(l.created_at)}</td>
      <td>${escapeHtml(l.user_email || '-')}<br><small class="muted">${escapeHtml(l.user_name || '')}</small></td>
      <td><strong>${escapeHtml(l.action)}</strong></td>
      <td><small class="muted">${escapeHtml(JSON.stringify(l.metadata || {}))}</small></td>
    </tr>
  `
    )
    .join('');
};

$('log-search').addEventListener('input', (e) => loadLogsTable((e.target as HTMLInputElement).value));
$('refresh-logs').addEventListener('click', () => loadLogsTable($<HTMLInputElement>('log-search').value));

// =========================================
// AUTHENTICATION (GOOGLE LOGIN + OFFLINE RESUME)
// =========================================
let loginRole: 'user' | 'admin' = 'user';

const setAuthStatus = (message = '', type = '') => {
  const status = $('auth-status');
  status.textContent = message;
  status.className = `auth-status${type ? ` ${type}` : ''}`;
};

$$<HTMLButtonElement>('[data-login-role]').forEach((button) => {
  button.addEventListener('click', () => {
    loginRole = button.dataset.loginRole === 'admin' ? 'admin' : 'user';
    $$<HTMLButtonElement>('[data-login-role]').forEach((option) => option.classList.toggle('active', option === button));
    setAuthStatus();
  });
});

const rememberSessionCheckbox = document.getElementById('auth-remember-session') as HTMLInputElement | null;
if (rememberSessionCheckbox) {
  rememberSessionCheckbox.checked = shouldRememberSession();
  rememberSessionCheckbox.addEventListener('change', () => {
    try {
      localStorage.setItem(LS.rememberSession, rememberSessionCheckbox.checked ? '1' : '0');
    } catch {
      // ignore
    }
  });
}

$('auth-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!navigator.onLine) {
    setAuthStatus('Perlu koneksi internet untuk masuk pertama kali dengan Google.', 'error');
    return;
  }

  const remember = rememberSessionCheckbox ? rememberSessionCheckbox.checked : true;
  try {
    localStorage.setItem(LS.rememberSession, remember ? '1' : '0');
  } catch {
    // ignore
  }

  const button = $<HTMLButtonElement>('auth-submit');
  button.disabled = true;
  setAuthStatus('Membuka masuk dengan Google...');
  isManualSignIn = true;

  try {
    await applyAuthPersistence(remember);
    const credential = await signInWithPopup(auth, googleProvider);
    setAuthStatus('Memeriksa akun...');
    await activateSession(credential.user, loginRole);
    setAuthStatus('');
  } catch (error) {
    console.error(error);
    try {
      await clearRememberedSession();
      await signOut(auth);
    } catch {
      // ignore
    }
    const code = (error as { code?: string })?.code || '';
    let message = error instanceof Error ? error.message : 'Tidak dapat masuk dengan Google.';
    if (code === 'auth/popup-blocked') {
      message = 'Pop-up login diblokir oleh browser. Izinkan pop-up pada browser HP/desktop lalu coba lagi.';
    } else if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      message = 'Proses masuk dibatalkan sebelum selesai. Silakan coba lagi.';
    } else if (code === 'auth/network-request-failed') {
      message = 'Koneksi internet tidak stabil. Periksa jaringan lalu coba lagi.';
    }
    setAuthStatus(message, 'error');
  } finally {
    isManualSignIn = false;
    button.disabled = false;
  }
});

$('logout-btn').addEventListener('click', async () => {
  try {
    await clearRememberedSession();
    await signOut(auth);
    showAuth();
    loginRole = 'user';
    $$<HTMLButtonElement>('[data-login-role]').forEach((option) =>
      option.classList.toggle('active', option.dataset.loginRole === loginRole)
    );
    setAuthStatus();
  } catch (error) {
    toast('Gagal keluar: ' + (error instanceof Error ? error.message : String(error)), 'error');
  }
});

document.querySelector('[data-go-tab="upload"]')?.addEventListener('click', () => switchTab('upload'));

// =========================================
// PROFILE MODAL
// =========================================
$('profile-btn').addEventListener('click', () => openProfileModal(state.user));
$('profile-close').addEventListener('click', () => $('profile-modal').classList.add('hidden'));
$('profile-modal').addEventListener('click', (e) => {
  if ((e.target as HTMLElement).id === 'profile-modal') $('profile-modal').classList.add('hidden');
});
$('profile-edit-close').addEventListener('click', () => $('profile-edit-modal').classList.add('hidden'));
$('profile-edit-modal').addEventListener('click', (e) => {
  if ((e.target as HTMLElement).id === 'profile-edit-modal') $('profile-edit-modal').classList.add('hidden');
});

$('profile-edit-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (state.user?.role !== 'admin') return toast('Akses administrator diperlukan.', 'error');
  if (!(await ensureCloudWriteSession())) return;

  const form = $('profile-edit-form');
  const userId = form.dataset.userId;
  if (!userId) return toast('Pilih akun yang akan diperbarui.', 'error');

  const address = $<HTMLInputElement>('edit-profile-address').value.trim().slice(0, 500);
  const instagramInput = $<HTMLInputElement>('edit-profile-instagram').value.trim();
  const whatsappInput = $<HTMLInputElement>('edit-profile-whatsapp').value.trim();
  const bio = $<HTMLTextAreaElement>('edit-profile-bio').value.trim().slice(0, 1000);
  const instagramUrl = getInstagramUrl(instagramInput);
  const whatsappUrl = getWhatsAppUrl(whatsappInput);
  const status = $('profile-edit-status');

  if (instagramInput && !instagramUrl) {
    status.className = 'status error';
    status.textContent = 'Masukkan username Instagram atau tautan profil yang valid.';
    return;
  }
  if (whatsappInput && !whatsappUrl) {
    status.className = 'status error';
    status.textContent = 'Masukkan nomor WhatsApp dengan kode negara, misalnya 628123456789.';
    return;
  }

  const profileUpdates = {
    address: address || null,
    instagram: instagramUrl ? new URL(instagramUrl).pathname.split('/').filter(Boolean)[0].slice(0, 200) : null,
    whatsapp: whatsappUrl ? (whatsappUrl.split('/').pop() || '').slice(0, 50) : null,
    bio: bio || null,
  };
  const saveButton = $<HTMLButtonElement>('profile-edit-save');
  saveButton.disabled = true;
  status.className = 'status';
  status.textContent = 'Menyimpan profil...';

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'users', userId), {
      ...profileUpdates,
      last_active_at: serverTimestamp(),
    });
    const result = await commitWithOfflineSupport(batch.commit(), OperationType.UPDATE, `users/${userId}`);

    if (String(state.user.id) === String(userId)) {
      Object.assign(state.user, profileUpdates);
      await saveLocalProfile(state.user.id, state.user);
      loadProfileUI();
    }
    await logActivity('admin_update_profile', { target_id: userId });
    $('profile-edit-modal').classList.add('hidden');
    toast(
      result.queuedOffline ? 'Profil diperbarui lokal (offline).' : 'Profil berhasil diperbarui.',
      result.queuedOffline ? 'info' : 'success'
    );
    if (document.querySelector<HTMLElement>('.tab-btn.active')?.dataset.tab === 'admin') {
      await loadUsersTable();
    }
  } catch (error) {
    console.error('Gagal memperbarui profil pengguna:', error);
    status.className = 'status error';
    status.textContent = `Gagal menyimpan: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    saveButton.disabled = false;
  }
});

// =========================================
// POPSTATE & BOOTSTRAP
// =========================================
window.addEventListener('popstate', () => {
  if (!isAppVisible()) return;
  const openModal = $$<HTMLElement>('.modal')
    .reverse()
    .find((modal) => !modal.classList.contains('hidden'));
  if (openModal) {
    openModal.classList.add('hidden');
    ensureAppGuard();
    return;
  }
  const activeTab = document.querySelector<HTMLElement>('.tab-btn.active');
  if (activeTab && activeTab.dataset.tab !== 'gallery') {
    switchTab('gallery');
    return;
  }
  toast('Tekan kembali sekali lagi untuk keluar.', 'info', 2400);
});

const bootstrap = async () => {
  showLoading();
  let initialResolved = false;

  try {
    await Promise.race([
      auth.authStateReady(),
      new Promise<void>((resolve) => window.setTimeout(resolve, 2500)),
    ]);
  } catch (err) {
    console.warn('authStateReady warning:', err);
  }

  onAuthStateChanged(auth, async (fbUser) => {
    if (isManualSignIn) return;
    try {
      if (fbUser) {
        if (!state.user || state.user.id !== fbUser.uid || !state.unsubMemories) {
          await activateSession(fbUser, null);
        }
      } else {
        const remembered = await loadRememberedSession();
        if (remembered) {
          await activateRememberedLocalSession(remembered);
        } else {
          showAuth();
        }
      }
    } catch (error) {
      console.error('Auth bootstrap error:', error);
      const remembered = await loadRememberedSession();
      if (remembered) {
        await activateRememberedLocalSession(remembered);
      } else {
        toast('Gagal memuat sesi: ' + (error instanceof Error ? error.message : String(error)), 'error', 6000);
        showAuth();
      }
    } finally {
      if (!initialResolved) {
        initialResolved = true;
        hideLoading();
      }
    }
  });
};

// =========================================
// THEME (SIANG & MALAM GLASSMORPHISM)
// =========================================
const THEME_STORAGE_KEY = 'nahla_theme';

const syncThemeButtons = (isDark: boolean) => {
  const buttons = [
    document.getElementById('theme-toggle-auth'),
    document.getElementById('theme-toggle-nav'),
  ].filter((btn): btn is HTMLButtonElement => Boolean(btn));

  buttons.forEach((btn) => {
    const iconEl = btn.querySelector('.theme-icon');
    const labelEl = btn.querySelector('.theme-label');
    if (iconEl) iconEl.textContent = isDark ? '☾' : '☀';
    if (labelEl) labelEl.textContent = isDark ? 'Malam' : 'Siang';
    btn.setAttribute('aria-pressed', String(isDark));
    btn.setAttribute('aria-label', isDark ? 'Beralih ke tema siang' : 'Beralih ke tema malam');
    btn.setAttribute('title', isDark ? 'Tema Malam (ketuk untuk Siang)' : 'Tema Siang (ketuk untuk Malam)');
  });
};

const applyTheme = (isDark: boolean, persist = false) => {
  document.documentElement.classList.toggle('dark', isDark);
  const metaThemeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (metaThemeColor) {
    metaThemeColor.setAttribute('content', isDark ? '#0b1312' : '#eef2ee');
  }
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, isDark ? 'dark' : 'light');
    } catch {
      // ignore storage failure
    }
  }
  syncThemeButtons(isDark);
};

const initTheme = () => {
  const isInitiallyDark = document.documentElement.classList.contains('dark');
  applyTheme(isInitiallyDark, false);

  const handleToggle = () => {
    const nextDark = !document.documentElement.classList.contains('dark');
    applyTheme(nextDark, true);
  };

  document.getElementById('theme-toggle-auth')?.addEventListener('click', handleToggle);
  document.getElementById('theme-toggle-nav')?.addEventListener('click', handleToggle);

  const colorSchemeQuery = window.matchMedia?.('(prefers-color-scheme: dark)');
  colorSchemeQuery?.addEventListener?.('change', (event) => {
    try {
      if (!localStorage.getItem(THEME_STORAGE_KEY)) {
        applyTheme(event.matches, false);
      }
    } catch {
      applyTheme(event.matches, false);
    }
  });
};

initTheme();
syncOfflineIndicator();
initPWAInstall();
setupAppUpdates();
bootstrap();
