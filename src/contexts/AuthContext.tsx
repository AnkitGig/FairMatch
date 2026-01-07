import { createContext, useContext, useEffect, useState, ReactNode } from 'react';
import { User, onAuthStateChanged, signOut as firebaseSignOut } from 'firebase/auth';
import { auth, db, functions } from '@/lib/firebase';
import { doc, getDoc, setDoc, serverTimestamp, updateDoc, onSnapshot } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { useWallet } from '@/lib/store';
import { toast } from 'sonner';
import { useUserBalance } from '@/hooks/useUserBalance';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  signOut: async () => {},
});

export const useAuth = () => useContext(AuthContext);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const { setBalance, setVirtualBalance } = useWallet();

  // Hook para balance en tiempo real
  const { balanceMicro, virtualBalanceMicro } = useUserBalance(user?.uid);

  // Sincronizar balance con el store global
  useEffect(() => {
    if (user) {
      const newBalance = balanceMicro / 1_000000;
      const newVirtualBalance = virtualBalanceMicro / 1_000000;
      
      setBalance(newBalance);
      setVirtualBalance(newVirtualBalance);
      
      // console.log('💰 [AuthContext] Balance sincronizado:', newBalance, newVirtualBalance);
    }
  }, [user, balanceMicro, virtualBalanceMicro, setBalance, setVirtualBalance]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setUser(user);

      if (user) {
        try {
          // Verificar si el documento del usuario existe
          const userDocRef = doc(db, 'users', user.uid);
          const userDoc = await getDoc(userDocRef);

          if (!userDoc.exists()) {
            // Crear documento del usuario con balances iniciales
            console.log('📝 Creando documento de usuario nuevo...');
            await setDoc(userDocRef, {
              email: user.email,
              displayName: user.displayName || '',
              photoURL: user.photoURL || '',
              balanceMicro: 0, // 0 USDT real inicial
              virtualBalanceMicro: 1000_000000, // 1000 vUSDT virtual inicial
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            
            // Establecer balances iniciales en el estado
            setBalance(0); // USDT real
            setVirtualBalance(1000); // vUSDT virtual
            toast.success('¡Bienvenido! Se te han acreditado 1000 vUSDT para empezar');
            console.log('✅ Usuario creado con 0 USDT real y 1000 vUSDT virtual');
          } else {
            // Usuario existente, obtener sus balances
            const userData = userDoc.data();
            // Sanitizar balances para evitar NaN
            const balanceMicro = Number(userData.balanceMicro) || 0;
            const balanceUsdt = balanceMicro / 1_000000;
            
            // Obtener el balance virtual en micro (más preciso)
            // Sanitizamos con Number() || 0 para convertir NaN/null/undefined a 0
            const virtualBalanceMicro = Number(userData.virtualBalanceMicro) || 0;
            let virtualBalanceUsdt = virtualBalanceMicro / 1_000000;
            
            console.log(`🔍 Verificando balance virtual del usuario...`);
            console.log(`   virtualBalanceMicro en Firestore: ${virtualBalanceMicro}`);
            console.log(`   virtualBalanceUsdt calculado: ${virtualBalanceUsdt}`);
            
            // 🔄 AUTO-RENOVACIÓN: Si el balance virtual es bajo (< 5 vUSDT), intentar recarga segura
            if (virtualBalanceUsdt < 5) {
              console.log('🔄 Balance virtual bajo, verificando elegibilidad para recarga automática...');
              
              // Llamar a la Cloud Function para recarga segura
              // No esperamos el resultado aquí para no bloquear el login, el listener onSnapshot actualizará la UI
              const topUpFn = httpsCallable(functions, 'topUpVirtualBalance');
              topUpFn()
                .then((result) => {
                  const data = result.data as any;
                  if (data.success) {
                    toast.success('💰 ' + data.message);
                    console.log('✅ Recarga exitosa:', data);
                  } else {
                    console.log('ℹ️ Estado de recarga:', data.message);
                  }
                })
                .catch((error) => {
                  console.error('❌ Error al intentar recarga automática:', error);
                });
            } else {
              console.log(`✅ Balance virtual OK: ${virtualBalanceUsdt.toFixed(2)} vUSDT`);
            }
            
            setBalance(balanceUsdt);
            setVirtualBalance(virtualBalanceUsdt);
            console.log(`✅ Balances sincronizados: ${balanceUsdt.toFixed(2)} USDT real, ${virtualBalanceUsdt.toFixed(2)} vUSDT virtual`);
          }
        } catch (error) {
          console.error('❌ Error al inicializar usuario:', error);
          // En caso de error, establecer balances por defecto
          setBalance(0);
          setVirtualBalance(1000);
          toast.error('Error al cargar los balances. Usando balances por defecto.');
        }
      } else {
        // Usuario no autenticado, resetear balances
        setBalance(0);
        setVirtualBalance(0);
      }

      setLoading(false);
    });

    return unsubscribe;
  }, [setBalance, setVirtualBalance]);

  

  const signOut = async () => {
    try {
      // Cerrar sesión en Firebase
      await firebaseSignOut(auth);
      
      // Limpiar el estado local
      setUser(null);
      
      // Resetear los balances a 0
      setBalance(0);
      setVirtualBalance(0);
      
      console.log('✅ Sesión cerrada exitosamente');
    } catch (error) {
      console.error('❌ Error al cerrar sesión:', error);
      throw error;
    }
  };

  return (
    <AuthContext.Provider value={{ user, loading, signOut }}>
      {children}
    </AuthContext.Provider>
  );
};
