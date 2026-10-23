// src/lib/firebase-client.ts
import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getFirestore, type Firestore } from 'firebase/firestore';

export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyBKOrh4GSzWnQ0xNirdmUeeWQJzhXIMW94',
  authDomain: 'enot-warung.firebaseapp.com',
  databaseURL:
    'https://enot-warung-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'enot-warung',
  storageBucket: 'enot-warung.firebasestorage.app',
  messagingSenderId: '97437032832',
  appId: '1:97437032832:web:8b601775d803a215e26165',
};

export function getFirebaseClientApp(): FirebaseApp {
  const apps = getApps();
  if (apps.length > 0) return apps[0];
  return initializeApp(FIREBASE_CONFIG);
}

export function getFs(): Firestore {
  return getFirestore(getFirebaseClientApp());
}
