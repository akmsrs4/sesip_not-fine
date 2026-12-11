import { deleteApp, initializeApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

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
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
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

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
    return false;
  }
}

testConnection();

export async function loginWithGoogle() {
  return signInWithPopup(auth, googleProvider);
}

export async function loginWithMobileAndPassword(mobileOrEmail: string, password: string) {
  const cleaned = mobileOrEmail.trim();
  const authEmail = cleaned.includes('@') ? cleaned : `${cleaned}@sesip-welfare.app`;
  return signInWithEmailAndPassword(auth, authEmail, password);
}

export async function logoutUser() {
  return signOut(auth);
}

/**
 * Creates a Firebase Auth credential for a staff user without signing out the current Admin,
 * and rolls back the newly created Auth account if the Firestore write callback fails.
 */
export async function createStaffAuthWithCommit<T>(
  mobile: string,
  password: string,
  customEmail: string | undefined,
  onPersist: (cred: { uid: string; email: string }) => Promise<T>
): Promise<T> {
  const secondaryName = `StaffCreator_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const secondaryApp = initializeApp(firebaseConfig, secondaryName);
  const secondaryAuth = getAuth(secondaryApp);
  const authEmail =
    customEmail && customEmail.includes('@') ? customEmail.trim() : `${mobile}@sesip-welfare.app`;
  let createdUser: import('firebase/auth').User | null = null;
  try {
    const cred = await createUserWithEmailAndPassword(secondaryAuth, authEmail, password);
    createdUser = cred.user;
    const result = await onPersist({ uid: cred.user.uid, email: authEmail });
    await signOut(secondaryAuth);
    return result;
  } catch (err) {
    if (createdUser) {
      await createdUser.delete().catch(() => undefined);
    }
    throw err;
  } finally {
    await deleteApp(secondaryApp).catch(() => undefined);
  }
}

