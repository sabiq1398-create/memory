import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserPopupRedirectResolver,
  browserSessionPersistence,
  getAuth,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  setPersistence,
  type Auth,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  waitForPendingWrites,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

export const db = initializeFirestore(
  app,
  {
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager(),
    }),
  },
  firebaseConfig.firestoreDatabaseId
);

let authInstance: Auth;
try {
  authInstance = initializeAuth(app, {
    persistence: [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence],
    popupRedirectResolver: browserPopupRedirectResolver,
  });
} catch {
  authInstance = getAuth(app);
}
export const auth = authInstance;

export async function applyAuthPersistence(remember: boolean): Promise<void> {
  const targets = remember
    ? [indexedDBLocalPersistence, browserLocalPersistence]
    : [browserSessionPersistence];
  for (const persistence of targets) {
    try {
      await setPersistence(auth, persistence);
      return;
    } catch {
      // try next persistence strategy
    }
  }
}

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function isOfflineFirestoreError(error: unknown): boolean {
  const code = (error as { code?: string })?.code || '';
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    code === 'unavailable' ||
    code === 'failed-precondition' ||
    msg.includes('offline') ||
    msg.includes('network') ||
    msg.includes('failed to get document because the client is offline')
  );
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

export interface CommitResult {
  queuedOffline: boolean;
}

/**
 * Resolves immediately from local cache when offline (or if network is unreachable),
 * while allowing Firestore's persistent queue to sync in the background when online.
 */
export async function commitWithOfflineSupport(
  writePromise: Promise<unknown>,
  operationType: OperationType,
  path: string
): Promise<CommitResult> {
  let settled = false;
  const wrapped = writePromise
    .then(() => {
      settled = true;
      return { queuedOffline: false };
    })
    .catch((err) => {
      settled = true;
      if (isOfflineFirestoreError(err)) {
        return { queuedOffline: true };
      }
      handleFirestoreError(err, operationType, path);
    });

  const timeoutMs = navigator.onLine ? 3500 : 120;
  const timeoutPromise = new Promise<CommitResult>((resolve) => {
    window.setTimeout(() => {
      if (!settled) {
        resolve({ queuedOffline: true });
      }
    }, timeoutMs);
  });

  // Prevent unhandled rejection if background sync fails later
  wrapped.catch((bgErr) => {
    console.warn('Background Firestore sync error:', bgErr);
  });

  return Promise.race([wrapped, timeoutPromise]);
}

export async function syncPendingWrites(): Promise<void> {
  if (!navigator.onLine) return;
  await waitForPendingWrites(db);
}

testConnection();
