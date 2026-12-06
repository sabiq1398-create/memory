/**
 * Dirty Dozen Security Test Suite Specification for NAHLA Firestore Rules.
 * Run against Firebase Emulator with @firebase/rules-unit-testing when testing locally.
 */
export interface SecurityTestCase {
  id: string;
  title: string;
  collection: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  auth: { uid: string; email: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_TESTS: SecurityTestCase[] = [
  {
    id: 'DD-01',
    title: 'Self-assigned admin role on user creation',
    collection: 'users/attackerUid',
    operation: 'create',
    auth: { uid: 'attackerUid', email: 'attacker@example.com', email_verified: true },
    payload: { uid: 'attackerUid', email: 'attacker@example.com', role: 'admin' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-02',
    title: 'User privilege escalation via role update',
    collection: 'users/userUid',
    operation: 'update',
    auth: { uid: 'userUid', email: 'user@example.com', email_verified: true },
    payload: { role: 'admin' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-03',
    title: 'Direct admin marker injection by non-admin',
    collection: 'admins/attackerUid',
    operation: 'create',
    auth: { uid: 'attackerUid', email: 'attacker@example.com', email_verified: true },
    payload: { uid: 'attackerUid', granted_by: 'attackerUid' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-04',
    title: 'Shadow update with undeclared ghost field',
    collection: 'memories/mem1',
    operation: 'update',
    auth: { uid: 'adminUid', email: 'sabiq1398@gmail.com', email_verified: true },
    payload: { isVerified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-05',
    title: 'PII blanket read of another user document',
    collection: 'users/victimUid',
    operation: 'get',
    auth: { uid: 'userUid', email: 'user@example.com', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-06',
    title: 'Email spoofing with unverified admin email',
    collection: 'galleries/gal1',
    operation: 'create',
    auth: { uid: 'spoofUid', email: 'sabiq1398@gmail.com', email_verified: false },
    payload: { name: 'Spoofed', sort_order: 1, visibility: 'members', created_by: 'spoofUid' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-07',
    title: 'Non-admin contact profile tampering',
    collection: 'users/userUid',
    operation: 'update',
    auth: { uid: 'userUid', email: 'user@example.com', email_verified: true },
    payload: { whatsapp: '628111111111' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-08',
    title: 'Orphaned memory pointing to missing gallery',
    collection: 'memories/memOrphan',
    operation: 'create',
    auth: { uid: 'adminUid', email: 'sabiq1398@gmail.com', email_verified: true },
    payload: { gallery_id: 'does_not_exist' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-09',
    title: 'Identity spoofing in activity log',
    collection: 'activity_logs/log1',
    operation: 'create',
    auth: { uid: 'attackerUid', email: 'attacker@example.com', email_verified: true },
    payload: { user_id: 'victimUid', action: 'app_open', metadata: {} },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-10',
    title: 'Immutable created_at tampering on memory update',
    collection: 'memories/mem1',
    operation: 'update',
    auth: { uid: 'adminUid', email: 'sabiq1398@gmail.com', email_verified: true },
    payload: { created_at: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-11',
    title: 'Path variable ID poisoning with invalid characters',
    collection: 'memories/invalid$id!',
    operation: 'create',
    auth: { uid: 'adminUid', email: 'sabiq1398@gmail.com', email_verified: true },
    payload: { name: 'Bad ID' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-12',
    title: 'Client timestamp forgery in activity log',
    collection: 'activity_logs/logForge',
    operation: 'create',
    auth: { uid: 'userUid', email: 'user@example.com', email_verified: true },
    payload: { user_id: 'userUid', action: 'app_open', metadata: {}, created_at: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
];
