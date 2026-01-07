import { useEffect, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useNavigate } from 'react-router-dom';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { useWallet } from '@/lib/store';
import { Loader2, Wallet, TrendingUp, TrendingDown, Calendar, ArrowUpRight, ArrowDownRight, Save, User as UserIcon, Filter } from 'lucide-react';
import { format } from 'date-fns';
import { es, enUS } from 'date-fns/locale';
import { doc, getDoc, updateDoc, Timestamp, collection, query, where, orderBy, limit, getDocs } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { toast } from 'sonner';
import { useLanguage } from '@/contexts/LanguageContext';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { normalizeTimestamp } from '@/lib/utils';
import { MyBetsList } from '@/components/MyBetsList';

interface UserProfile {
  displayName: string;
  email: string;
  nickname?: string;
  photoURL: string;
  balanceMicro: number;
  virtualBalanceMicro: number;
  lockedMicro?: number;
  createdAt: Timestamp;
}

interface Transaction {
  id: string;
  type: string;
  amountMicro: number;
  mode: 'REAL' | 'VIRTUAL';
  createdAt: any; // Can be Timestamp, Date, or string
  description?: string;
  eventId?: string;
}

export default function Profile() {
  const { user, loading } = useAuth();
  const { balance, virtualBalance } = useWallet();
  const navigate = useNavigate();
  const { t, language } = useLanguage();
  const locale = language === 'es' ? es : enUS;
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  
  // Data States
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loadingTx, setLoadingTx] = useState(false);
  
  // Filter & Pagination State
  const [currencyFilter, setCurrencyFilter] = useState<'all' | 'real' | 'virtual'>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [visibleTxCount, setVisibleTxCount] = useState(5);
  
  // Nickname state
  const [nickname, setNickname] = useState('');
  const [savingNickname, setSavingNickname] = useState(false);

  useEffect(() => {
    if (!loading && !user) {
      navigate('/');
    }
  }, [loading, user, navigate]);

  useEffect(() => {
    const loadUserData = async () => {
      if (user) {
        try {
          const userDocRef = doc(db, 'users', user.uid);
          const userDoc = await getDoc(userDocRef);
          if (userDoc.exists()) {
            const data = userDoc.data() as UserProfile;
            setUserProfile(data);
            // Inicializar nickname: campo nickname > displayName > parte del email
            setNickname(data.nickname || data.displayName || user.email?.split('@')[0] || '');
          }
        } catch (error) {
          console.error("Error loading user profile:", error);
        }
      }
    };
    loadUserData();
  }, [user]);

  const handleSaveNickname = async () => {
    if (!user || !nickname.trim()) return;
    
    setSavingNickname(true);
    try {
      const userRef = doc(db, 'users', user.uid);
      await updateDoc(userRef, { 
        nickname: nickname.trim(),
        updatedAt: Timestamp.now()
      });
      
      // Actualizar estado local
      if (userProfile) {
        setUserProfile({ ...userProfile, nickname: nickname.trim() });
      }
      
      toast.success(t('profile.nicknameUpdated'));
    } catch (error) {
      console.error('Error updating nickname:', error);
      toast.error(t('profile.nicknameError'));
    } finally {
      setSavingNickname(false);
    }
  };

  // Load Transactions
  useEffect(() => {
    const loadTransactions = async () => {
      if (!user) return;
      
      setLoadingTx(true);
      try {
        let q = query(
          collection(db, 'ledger'),
          where('userId', '==', user.uid),
          orderBy('createdAt', 'desc'),
          limit(100)
        );

        // Note: Filtering by mode in Firestore along with orderBy requires a composite index.
        // To avoid index errors for now, we'll fetch all and filter in memory.
        // If volume grows, we should add the index and filter in query.
        
        const snapshot = await getDocs(q);
        let txs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Transaction));

        if (currencyFilter !== 'all') {
          const targetMode = currencyFilter === 'real' ? 'REAL' : 'VIRTUAL';
          txs = txs.filter(tx => tx.mode === targetMode);
        }

        setTransactions(txs);
      } catch (error) {
        console.error("Error loading transactions:", error);
        toast.error("Error loading transactions");
      } finally {
        setLoadingTx(false);
      }
    };

    loadTransactions();
  }, [user, currencyFilter]);

  // Filter Logic
  const filteredTransactions = transactions.filter(tx => {
    if (!searchTerm) return true;
    const term = searchTerm.toLowerCase();
    return (
      tx.description?.toLowerCase().includes(term) ||
      tx.type.toLowerCase().includes(term) ||
      tx.id.toLowerCase().includes(term)
    );
  });

  const visibleTransactions = filteredTransactions.slice(0, visibleTxCount);

  if (loading || !user) {
    return (
      <div className="flex items-center justify-center min-h-[calc(100vh-4rem)]">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const getInitials = (name: string | null | undefined) => {
    if (!name) return 'U';
    return name
      .split(' ')
      .map((n) => n[0])
      .join('')
      .toUpperCase()
      .slice(0, 2);
  };

  const getTransactionIcon = (type: string) => {
    switch (type) {
      case 'initial_bonus':
      case 'deposit':
        return <TrendingUp className="h-4 w-4 text-green-500" />;
      case 'bet_create':
      case 'bet_placement':
        return <ArrowDownRight className="h-4 w-4 text-orange-500" />;
      case 'bet_cancel':
      case 'bet_refund_manual':
        return <ArrowUpRight className="h-4 w-4 text-blue-500" />;
      case 'bet_win':
      case 'payout':
        return <TrendingUp className="h-4 w-4 text-green-500" />;
      case 'bet_loss':
        return <TrendingDown className="h-4 w-4 text-red-500" />;
      default:
        return <Wallet className="h-4 w-4 text-muted-foreground" />;
    }
  };

  const getTransactionLabel = (type: string) => {
    switch (type) {
      case 'initial_bonus': return 'Bono Inicial';
      case 'deposit': return 'Depósito';
      case 'bet_create': return 'Orden Creada';
      case 'bet_placement': return 'Apuesta Realizada';
      case 'bet_hold': return 'Retención de Apuesta';
      case 'bet_cancel': return 'Apuesta Cancelada';
      case 'bet_refund_manual': return 'Reembolso Manual';
      case 'bet_fill': return 'Orden Completada';
      case 'bet_win': return 'Apuesta Ganada';
      case 'payout': 
      case 'settlement_payout': return 'Pago de Ganancias';
      case 'bet_loss': return 'Apuesta Perdida';
      case 'settlement_refund': return 'Reembolso por Cancelación';
      default: return type.replace(/_/g, ' ');
    }
  };

  const microToVUSDT = (micro: number) => (micro / 1_000_000).toFixed(2);

  return (
    <div className="container py-8 max-w-6xl">
      {/* User Info Card */}
      <Card className="mb-8">
        <CardHeader>
          <div className="flex items-center gap-4">
            <Avatar className="h-20 w-20">
              <AvatarImage src={user.photoURL || undefined} alt={user.displayName || t('profile.user')} />
              <AvatarFallback className="bg-gradient-to-br from-green-500 to-emerald-600 text-white text-2xl">
                {getInitials(user.displayName)}
              </AvatarFallback>
            </Avatar>
            <div className="flex-1">
              <CardTitle className="text-2xl">{user.displayName || t('profile.user')}</CardTitle>
              <CardDescription>{user.email}</CardDescription>
              <div className="flex gap-2 mt-2">
                <Badge variant="outline" className="capitalize">
                  Firebase Auth
                </Badge>
                {userProfile?.createdAt && (
                  <Badge variant="outline" className="text-green-600">
                    <Calendar className="h-3 w-3 mr-1" />
                    {t('profile.memberSince')} {format(normalizeTimestamp(userProfile.createdAt), 'MMM yyyy', { locale })}
                  </Badge>
                )}
              </div>
            </div>
          </div>

          {/* Nickname Edit Section */}
          <div className="mt-6 pt-4 border-t border-border">
            <div className="flex items-end gap-4 max-w-md">
              <div className="grid w-full gap-1.5">
                <Label htmlFor="nickname" className="text-xs text-muted-foreground">
                  {t('profile.nicknameLabel')}
                </Label>
                <div className="relative">
                  <UserIcon className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    id="nickname"
                    value={nickname}
                    onChange={(e) => setNickname(e.target.value)}
                    className="pl-9 bg-background"
                    placeholder={t('profile.nicknamePlaceholder')}
                  />
                </div>
              </div>
              <Button 
                onClick={handleSaveNickname} 
                disabled={savingNickname || !nickname.trim() || nickname === userProfile?.nickname}
                size="sm"
                className="mb-0.5"
              >
                {savingNickname ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4 mr-2" />
                )}
                {t('profile.save')}
              </Button>
            </div>
          </div>
        </CardHeader>
      </Card>

      {/* Wallet Stats */}
      <div className="grid gap-4 md:grid-cols-3 mb-8">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">{t('profile.totalBalance')}</CardTitle>
            <Wallet className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-green-600">{balance.toFixed(2)} USDT</div>
            <p className="text-xs text-muted-foreground">{t('profile.realBalance')}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">{t('profile.virtualBalance')}</CardTitle>
            <TrendingUp className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-blue-600">{virtualBalance.toFixed(2)} vUSDT</div>
            <p className="text-xs text-muted-foreground">{t('profile.testBalance')}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">{t('profile.locked')}</CardTitle>
            <TrendingDown className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-orange-600">
              {userProfile?.lockedMicro ? microToVUSDT(userProfile.lockedMicro) : '0.00'}
            </div>
            <p className="text-xs text-muted-foreground">{t('profile.activeOrders')}</p>
          </CardContent>
        </Card>
      </div>

      {/* Filter Control */}
      <div className="flex flex-col sm:flex-row justify-between items-end sm:items-center mb-4 gap-4">
        <div className="w-full sm:w-auto flex-1 max-w-sm">
          <Input 
            placeholder="Buscar por equipo, evento o ID..." 
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full"
          />
        </div>
        <div className="flex items-center gap-2">
          <Filter className="h-4 w-4 text-muted-foreground" />
          <Select value={currencyFilter} onValueChange={(val: any) => setCurrencyFilter(val)}>
            <SelectTrigger className="w-[140px]">
              <SelectValue placeholder="Moneda" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todas</SelectItem>
              <SelectItem value="real">USDT (Real)</SelectItem>
              <SelectItem value="virtual">vUSDT (Virtual)</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Tabs */}
      <Tabs defaultValue="transactions" className="space-y-4">
        <TabsList>
          <TabsTrigger value="transactions">{t('profile.transactions')}</TabsTrigger>
          <TabsTrigger value="bets">{t('profile.myBets')}</TabsTrigger>
        </TabsList>

        <TabsContent value="transactions" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>{t('profile.transactionHistory')}</CardTitle>
              <CardDescription>{t('profile.transactionHistoryDesc')}</CardDescription>
            </CardHeader>
            <CardContent>
              {loadingTx ? (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                </div>
              ) : filteredTransactions.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">{t('profile.noTransactions')}</div>
              ) : (
                <div className="space-y-3">
                  {visibleTransactions.map((tx) => (
                    <div key={tx.id} className="flex items-center justify-between p-4 rounded-lg border hover:bg-muted/50 transition-colors">
                      <div className="flex items-center gap-3">
                        <div className="p-2 rounded-full bg-muted">{getTransactionIcon(tx.type)}</div>
                        <div>
                          <div className="font-medium">{getTransactionLabel(tx.type)}</div>
                          <div className="text-sm text-muted-foreground">
                            {tx.description || format(normalizeTimestamp(tx.createdAt), "d 'de' MMMM, yyyy 'a las' HH:mm", { locale })}
                          </div>
                          <div className="text-xs text-muted-foreground mt-1">
                            ID: {tx.id.slice(0, 8)}...
                          </div>
                        </div>
                      </div>
                      <div className="text-right">
                        <div className={`font-semibold ${tx.amountMicro > 0 ? 'text-green-600' : 'text-red-600'}`}>
                          {tx.amountMicro > 0 ? '+' : ''}
                          {microToVUSDT(tx.amountMicro)} {tx.mode === 'REAL' ? 'USDT' : 'vUSDT'}
                        </div>
                        <Badge variant="outline" className="text-[10px] mt-1">
                          {tx.mode === 'REAL' ? 'REAL' : 'VIRTUAL'}
                        </Badge>
                      </div>
                    </div>
                  ))}
                  
                  {visibleTxCount < filteredTransactions.length && (
                    <div className="pt-4 flex justify-center">
                      <Button variant="outline" onClick={() => setVisibleTxCount(prev => prev + 5)}>
                        Cargar más transacciones
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="bets" className="space-y-4">
          <MyBetsList showHeader={false} compact={true} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
