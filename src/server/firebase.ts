// src/server/firebase.ts
import { initializeApp, getApps, cert, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

export const FIREBASE_PROJECT_ID =
  process.env.FIREBASE_PROJECT_ID ?? 'enot-warung';

let cachedApp: App | null = null;
let cachedDb: Firestore | null = null;

function getServiceAccountJson(): string | null {
  return (
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON ??
    process.env.GOOGLE_SERVICE_ACCOUNT_JSON ??
    null
  );
}

export function getFirebaseApp(): App {
  if (cachedApp) return cachedApp;
  const apps = getApps();
  if (apps.length > 0) {
    cachedApp = apps[0];
    return cachedApp;
  }

  const serviceAccountJson = getServiceAccountJson();
  if (serviceAccountJson) {
    const parsed = JSON.parse(serviceAccountJson);
    cachedApp = initializeApp({
      credential: cert(parsed),
      projectId: FIREBASE_PROJECT_ID,
    });
    return cachedApp;
  }

  cachedApp = initializeApp({ projectId: FIREBASE_PROJECT_ID });
  return cachedApp;
}

export function getDb(): Firestore {
  if (cachedDb) return cachedDb;
  cachedDb = getFirestore(getFirebaseApp());
  return cachedDb;
}

export const COLLECTIONS = {
  users: 'users',
  categories: 'categories',
  menuItems: 'menu_items',
  dailyBooks: 'daily_books',
  transactions: 'transactions',
  transactionItems: 'transaction_items',
  cashMovements: 'cash_movements',
  auditLogs: 'audit_logs',
  storeSettings: 'store_settings',
  invoiceCounters: 'invoice_counters',
  systemMeta: 'system_meta',
} as const;
