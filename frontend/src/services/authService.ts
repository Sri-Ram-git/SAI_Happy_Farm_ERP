import { auth } from '../config/firebase';

export async function loginUser(email: string, password: string) {
  return auth.signInWithEmailAndPassword(email, password);
}

/**
 * Ends the session completely: Firebase sign-out (propagates to every open tab via
 * shared auth persistence), then a full page load of the login screen so no in-memory
 * state from this user (React state, listeners, module caches) survives into the next
 * session. `replace` keeps the logged-out page out of the history stack.
 *
 * The Firestore offline cache is intentionally not cleared here: clearPersistence()
 * deletes the IndexedDB shared by all tabs and shuts down Firestore in any other open
 * tab. Access to data is enforced server-side by Firestore rules for the new user.
 */
export async function logoutUser(redirectTo = '/login'): Promise<void> {
  try {
    await auth.signOut();
  } finally {
    window.location.replace(redirectTo);
  }
}
