// Firebase Authentication Service
import { 
  signInWithPopup, 
  GoogleAuthProvider, 
  OAuthProvider,
  FacebookAuthProvider,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  onAuthStateChanged,
  User as FirebaseUser,
  AuthError
} from 'firebase/auth';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db } from './firebase';

// Tipos de datos
export interface User {
  id: string;
  email: string;
  display_name: string | null;
  nickname?: string; // Apodo visible para rivales
  photo_url: string | null;
  balanceMicro: number; // en micro-USDT (enteros)
  virtualBalanceMicro?: number; // en micro-vUSDT (enteros)
  role: 'user' | 'admin';
  created_at: unknown;
}

const INITIAL_BALANCE = 1_000_000_000; // 1000 USDT = 1,000,000,000 micro-USDT

// Obtener perfil público de un usuario (solo nickname)
export async function getPublicUserProfile(uid: string): Promise<{ nickname: string } | null> {
  try {
    const userRef = doc(db, 'users', uid);
    const userSnap = await getDoc(userRef);
    
    if (userSnap.exists()) {
      const data = userSnap.data() as User;
      // Retornar nickname, o display_name, o parte del email, o default
      const emailPart = data.email ? data.email.split('@')[0] : 'Usuario';
      const nickname = data.nickname || data.display_name || emailPart;
      return { nickname };
    }
    return null;
  } catch (error) {
    console.error('Error getting public user profile:', error);
    return null;
  }
}

// Crear o actualizar usuario en Firestore
async function createOrUpdateUser(firebaseUser: FirebaseUser): Promise<User> {
  const userRef = doc(db, 'users', firebaseUser.uid);
  const userSnap = await getDoc(userRef);

  if (!userSnap.exists()) {
    // Usuario nuevo - crear documento
    const newUser: User = {
      id: firebaseUser.uid,
      email: firebaseUser.email!,
      display_name: firebaseUser.displayName,
      nickname: firebaseUser.displayName || firebaseUser.email?.split('@')[0] || 'Usuario', // Default nickname
      photo_url: firebaseUser.photoURL,
      balanceMicro: 0, // 0 USDT REALES
      virtualBalanceMicro: 1_000_000_000, // 1000 vUSDT de bono inicial
      role: 'user',
      created_at: serverTimestamp(),
    };

    await setDoc(userRef, newUser);
    console.log('✅ Usuario creado en Firestore:', firebaseUser.uid);
    return newUser;
  } else {
    // Usuario existente - retornar datos
    return userSnap.data() as User;
  }
}

// Obtener usuario actual de Firestore
export async function getCurrentUser(uid: string): Promise<User | null> {
  try {
    const userRef = doc(db, 'users', uid);
    const userSnap = await getDoc(userRef);
    
    if (userSnap.exists()) {
      return userSnap.data() as User;
    }
    return null;
  } catch (error) {
    console.error('Error getting user:', error);
    return null;
  }
}

// Sign in con Google
export async function signInWithGoogle(): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({
    prompt: 'select_account'
  });

  try {
    const result = await signInWithPopup(auth, provider);
    const user = await createOrUpdateUser(result.user);
    return user;
  } catch (error) {
    console.error('Error signing in with Google:', error);
    const authError = error as AuthError;
    if (authError.code === 'auth/popup-blocked') {
      throw new Error('El navegador bloqueó la ventana emergente. Si estás usando el visor de VS Code, abre la app en Chrome/Edge externo.');
    }
    throw new Error(authError.message || 'Error al iniciar sesión con Google');
  }
}

// Sign in con Apple
export async function signInWithApple(): Promise<User> {
  const provider = new OAuthProvider('apple.com');
  provider.addScope('email');
  provider.addScope('name');

  try {
    const result = await signInWithPopup(auth, provider);
    const user = await createOrUpdateUser(result.user);
    return user;
  } catch (error) {
    console.error('Error signing in with Apple:', error);
    const authError = error as AuthError;
    throw new Error(authError.message || 'Error al iniciar sesión con Apple');
  }
}

// Sign in con Facebook
export async function signInWithFacebook(): Promise<User> {
  const provider = new FacebookAuthProvider();
  provider.addScope('email');

  try {
    const result = await signInWithPopup(auth, provider);
    const user = await createOrUpdateUser(result.user);
    return user;
  } catch (error) {
    console.error('Error signing in with Facebook:', error);
    const authError = error as AuthError;
    throw new Error(authError.message || 'Error al iniciar sesión con Facebook');
  }
}

// Sign up con Email/Password
export async function signUpWithEmail(email: string, password: string, displayName?: string): Promise<User> {
  try {
    const result = await createUserWithEmailAndPassword(auth, email, password);
    
    // Si se proporciona displayName, actualizar el perfil
    if (displayName && result.user) {
      // Crear usuario con displayName personalizado
      const userRef = doc(db, 'users', result.user.uid);
      const newUser: User = {
        id: result.user.uid,
        email: result.user.email!,
        display_name: displayName,
        photo_url: null,
        role: 'user',
        balanceMicro: 0, // 0 USDT REALES
        virtualBalanceMicro: 1_000_000_000, // 1000 vUSDT de bono inicial
        created_at: serverTimestamp(),
      };
      await setDoc(userRef, newUser);
      return newUser;
    }
    
    const user = await createOrUpdateUser(result.user);
    return user;
  } catch (error) {
    console.error('Error signing up with email:', error);
    const authError = error as AuthError;
    
    // Mensajes de error en español
    if (authError.code === 'auth/email-already-in-use') {
      throw new Error('Este email ya está registrado');
    } else if (authError.code === 'auth/invalid-email') {
      throw new Error('Email inválido');
    } else if (authError.code === 'auth/weak-password') {
      throw new Error('La contraseña debe tener al menos 6 caracteres');
    }
    
    throw new Error(authError.message || 'Error al registrarse');
  }
}

// Sign in con Email/Password
export async function signInWithEmail(email: string, password: string): Promise<User> {
  try {
    const result = await signInWithEmailAndPassword(auth, email, password);
    const user = await createOrUpdateUser(result.user);
    return user;
  } catch (error) {
    console.error('Error signing in with email:', error);
    const authError = error as AuthError;
    
    // Mensajes de error en español
    if (authError.code === 'auth/user-not-found' || authError.code === 'auth/wrong-password') {
      throw new Error('Email o contraseña incorrectos');
    } else if (authError.code === 'auth/invalid-email') {
      throw new Error('Email inválido');
    } else if (authError.code === 'auth/user-disabled') {
      throw new Error('Esta cuenta ha sido deshabilitada');
    }
    
    throw new Error(authError.message || 'Error al iniciar sesión');
  }
}

// Sign out
export async function signOut(): Promise<void> {
  try {
    await firebaseSignOut(auth);
  } catch (error) {
    console.error('Error signing out:', error);
    throw error;
  }
}

// Listener de cambios de autenticación
export function onAuthChange(callback: (user: FirebaseUser | null) => void): () => void {
  return onAuthStateChanged(auth, callback);
}