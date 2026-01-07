import React, { useState, useEffect } from 'react';
import { httpsCallable, getFunctions } from 'firebase/functions';
import { app, db, auth } from '@/lib/firebase';
import { collection, onSnapshot, query, where, orderBy, limit, getDocs, getDoc, addDoc, serverTimestamp, Timestamp, doc, setDoc } from 'firebase/firestore';
import { 
  Activity, 
  AlertTriangle, 
  CheckCircle, 
  Clock, 
  DollarSign, 
  RefreshCw, 
  ShieldAlert,
  ShieldCheck,
  ArrowUpDown,
  ChevronDown,
  ChevronUp,
  Trash2
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { AiConfidenceBadge } from '@/components/AiConfidenceBadge';
import { AdminHospital } from '@/components/AdminHospital';
import { SportSelector } from '@/components/admin/SportSelector';
import { CommissionDetailsDialog } from '@/components/admin/CommissionDetailsDialog';
import { clearCache } from '@/lib/cache-manager';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EventResultPreview } from '@/components/EventResultPreview';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

interface DashboardMetrics {
  settlements: {
    total: number;
    automated: number;
    manual: number;
    failed: number;
    successRate: number;
  };
  financial: {
    totalCommissions: number;
    todayCommissions: number;
    averageCommission: number;
  };
  events: {
    pending: number;
    processedToday: number;
    autoSettlementRate: number;
  };
  performance: {
    avgProcessingTime: number;
    lastRun: string | null;
    nextRun: string | null;
  };
}

// TODO: Mover a configuración o base de datos si es necesario dinámico
const ADMIN_EMAILS = ['eltubo48@gmail.com', 'eltubo@gmail.com'];

const Admin = () => {
  const { user } = useAuth();
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [loadingMetrics, setLoadingMetrics] = useState(true);
  const [pendingEvents, setPendingEvents] = useState<any[]>([]);
  const [activeMatchedEventIds, setActiveMatchedEventIds] = useState<Set<string>>(new Set());
  const [debugEvents, setDebugEvents] = useState<any[]>([]);
  const [recentBets, setRecentBets] = useState<any[]>([]);
  const [loadingBets, setLoadingBets] = useState(false);
  const [lastCreatedAt, setLastCreatedAt] = useState<string | null>(null);
  const [hasMoreBets, setHasMoreBets] = useState(true);
  const [processingId, setProcessingId] = useState<string | null>(null);
  
  // Debug State
  const [debugSportKey, setDebugSportKey] = useState('');
  const [debugEventId, setDebugEventId] = useState('');
  const [debugResult, setDebugResult] = useState<string | null>(null);
  const [debugLoading, setDebugLoading] = useState(false);
  const [manualCheckLoading, setManualCheckLoading] = useState(false);
  const [cleaningZombies, setCleaningZombies] = useState(false);

  const [searchBetId, setSearchBetId] = useState('');
  const [currency, setCurrency] = useState<'vUSDT' | 'USDT'>('vUSDT');
  const [timeRange, setTimeRange] = useState<'24h' | '48h' | '7d' | '14d' | '30d' | 'all'>('24h');
  


  // Commission History State
  const [showCommissions, setShowCommissions] = useState(false);
  const [commissionHistory, setCommissionHistory] = useState<any[]>([]);
  const [loadingCommissions, setLoadingCommissions] = useState(false);
  const [lastCommissionCreatedAt, setLastCommissionCreatedAt] = useState<string | null>(null);
  const [hasMoreCommissions, setHasMoreCommissions] = useState(true);
  const [commissionSearch, setCommissionSearch] = useState('');
  const [visibleCommissionCount, setVisibleCommissionCount] = useState(5);
  const [selectedPreviewEvent, setSelectedPreviewEvent] = useState<any | null>(null);
  const [resettingProject, setResettingProject] = useState(false);
  const [resetStep, setResetStep] = useState(0);

  const handleResetProject = async () => {
    setResettingProject(true);
    try {
      const functions = getFunctions(app);
      const resetFn = httpsCallable(functions, 'resetProject');
      const result = await resetFn();
      const data = result.data as any;
      
      if (data.success) {
        toast({
          title: "Proyecto Reseteado",
          description: "Todos los datos han sido eliminados y los saldos restablecidos a 0.",
          variant: "default",
        });
        // Recargar la página para limpiar estados locales
        window.location.reload();
      }
    } catch (error: any) {
      console.error("Error resetting project:", error);
      toast({
        title: "Error",
        description: error.message || "No se pudo resetear el proyecto",
        variant: "destructive",
      });
    } finally {
      setResettingProject(false);
      setResetStep(0);
    }
  };

  // Reset pagination when search changes
  useEffect(() => {
    setVisibleCommissionCount(5);
  }, [commissionSearch]);

  // Estado para creación manual de eventos
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newEvent, setNewEvent] = useState({
    homeTeam: '',
    awayTeam: '',
    startTime: '',
    sportKey: '',
    leagueTitle: '',
    sportGroup: ''
  });
  const [creatingEvent, setCreatingEvent] = useState(false);

  // Estados para ordenamiento y paginación
  const [sortConfig, setSortConfig] = useState<{ key: string; direction: 'asc' | 'desc' } | null>(null);
  const [visibleCount, setVisibleCount] = useState(5);

  // Estados para búsqueda y paginación de eventos pendientes
  const [searchPendingEvent, setSearchPendingEvent] = useState('');
  const [visiblePendingCount, setVisiblePendingCount] = useState(5);

  // Commission Sort State
  const [commissionSortConfig, setCommissionSortConfig] = useState<{ key: string; direction: 'asc' | 'desc' } | null>(null);

  // Commission Details Dialog State
  const [selectedCommission, setSelectedCommission] = useState<any>(null);
  const [showCommissionDetails, setShowCommissionDetails] = useState(false);

  // Manual Settlement History State
  const [showManualSettlements, setShowManualSettlements] = useState(false);
  const [manualSettlements, setManualSettlements] = useState<any[]>([]);
  const [loadingManualSettlements, setLoadingManualSettlements] = useState(false);
  const [lastManualSettlementTimestamp, setLastManualSettlementTimestamp] = useState<string | null>(null);
  const [hasMoreManualSettlements, setHasMoreManualSettlements] = useState(true);

  const loadManualSettlements = async (append: boolean = false) => {
    if (!auth.currentUser || !ADMIN_EMAILS.includes(auth.currentUser.email || '')) return;
    
    setLoadingManualSettlements(true);
    try {
      const token = await auth.currentUser.getIdToken(true);
      const functionsInstance = getFunctions(app, 'us-central1');
      const getHistory = httpsCallable(functionsInstance, 'getManualSettlementHistory');
      
      const payload: any = { 
        limit: 50, 
        token: token, 
        lastTimestamp: append ? lastManualSettlementTimestamp : null,
        timeRange: timeRange
      };

      const result = await getHistory(payload);
      const data = result.data as any;
      const newActions = data.actions || [];

      if (append) {
        setManualSettlements(prev => [...prev, ...newActions]);
      } else {
        setManualSettlements(newActions);
      }
      
      setLastManualSettlementTimestamp(data.lastTimestamp || null);
      setHasMoreManualSettlements(!!data.lastTimestamp && newActions.length > 0);

    } catch (error: any) {
      console.error('❌ Error loading manual settlements:', error);
      toast({
        variant: "destructive",
        title: "Error cargando historial manual",
        description: error.message
      });
    } finally {
      setLoadingManualSettlements(false);
    }
  };

  const handleCommissionSort = (key: string) => {
    let direction: 'asc' | 'desc' = 'asc';
    if (commissionSortConfig && commissionSortConfig.key === key && commissionSortConfig.direction === 'asc') {
      direction = 'desc';
    }
    setCommissionSortConfig({ key, direction });
  };

  const getSortedCommissions = () => {
    let sorted = [...commissionHistory];

    // Filtrado por búsqueda
    if (commissionSearch) {
      const searchLower = commissionSearch.toLowerCase();
      sorted = sorted.filter(comm => 
        (comm.eventName && comm.eventName.toLowerCase().includes(searchLower)) ||
        (comm.sourceBetId && comm.sourceBetId.toLowerCase().includes(searchLower)) ||
        (comm.type && comm.type.toLowerCase().includes(searchLower)) ||
        (comm.description && comm.description.toLowerCase().includes(searchLower)) ||
        (comm.userEmail && comm.userEmail.toLowerCase().includes(searchLower))
      );
    }

    if (commissionSortConfig) {
      sorted.sort((a, b) => {
        let aValue = a[commissionSortConfig.key];
        let bValue = b[commissionSortConfig.key];

        // Special handling
        if (commissionSortConfig.key === 'amount') {
           // Calculate actual amount for sorting
           aValue = a.amount || (a.amountMicro ? a.amountMicro / 1000000 : 0);
           bValue = b.amount || (b.amountMicro ? b.amountMicro / 1000000 : 0);
        }
        
        if (commissionSortConfig.key === 'createdAt') {
           const getTimestamp = (val: any) => {
             if (!val) return 0;
             if (val.seconds) return val.seconds * 1000;
             if (val._seconds) return val._seconds * 1000;
             if (typeof val === 'number') return val < 1e11 ? val * 1000 : val;
             return new Date(val).getTime();
           };
           aValue = getTimestamp(aValue);
           bValue = getTimestamp(bValue);
        }

        if (commissionSortConfig.key === 'type') {
           aValue = a.type || a.description || '';
           bValue = b.type || b.description || '';
        }

        // String handling
        if (typeof aValue === 'string') aValue = aValue.toLowerCase();
        if (typeof bValue === 'string') bValue = bValue.toLowerCase();

        if (aValue < bValue) return commissionSortConfig.direction === 'asc' ? -1 : 1;
        if (aValue > bValue) return commissionSortConfig.direction === 'asc' ? 1 : -1;
        return 0;
      });
    }
    return sorted;
  };

  const SortableCommissionHeader = ({ label, sortKey }: { label: string, sortKey: string }) => (
    <th 
      className="px-6 py-3 cursor-pointer hover:bg-gray-700 transition-colors select-none"
      onClick={() => handleCommissionSort(sortKey)}
    >
      <div className="flex items-center space-x-1">
        <span>{label}</span>
        {commissionSortConfig?.key === sortKey ? (
          commissionSortConfig.direction === 'asc' ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />
        ) : (
          <ArrowUpDown className="h-3 w-3 text-gray-600" />
        )}
      </div>
    </th>
  );

  const { toast } = useToast();

  const isAdmin = user && ADMIN_EMAILS.includes(user.email || '');

  // Función reutilizable para cargar métricas
  const loadMetrics = async () => {
    if (!auth.currentUser || !ADMIN_EMAILS.includes(auth.currentUser.email || '')) return;
    
    setLoadingMetrics(true);
    try {
      console.log('🔄 Obteniendo token explícitamente...');
      
      // 1. Obtener token explícitamente
      const token = await auth.currentUser.getIdToken(true);
      console.log('🎫 Token obtenido para envío:', token.length);

      // 2. Instanciar functions localmente
      const functionsInstance = getFunctions(app, 'us-central1');
      const getMetrics = httpsCallable(functionsInstance, 'getDashboardMetrics');
      
      // 3. Enviar token en el payload (estructura simple)
      console.log('📤 Enviando token explícitamente...');
      // NOTA: Enviamos un objeto plano simple para evitar problemas de anidación
      const result = await getMetrics({ token: token, currency: currency, timeRange: timeRange });
      
      console.log('✅ Métricas cargadas exitosamente');
      setMetrics(result.data as DashboardMetrics);
    } catch (error: any) {
      console.error('❌ Error loading metrics:', error);
      toast({
        variant: "destructive",
        title: "Error cargando métricas",
        description: error.message
      });
    } finally {
      setLoadingMetrics(false);
    }
  };

  const loadBets = async (searchQuery?: string, append: boolean = false) => {
    if (!auth.currentUser || !ADMIN_EMAILS.includes(auth.currentUser.email || '')) return;
    
    setLoadingBets(true);
    try {
      const token = await auth.currentUser.getIdToken(true);
      const functionsInstance = getFunctions(app, 'us-central1');
      const getAdminBets = httpsCallable(functionsInstance, 'getAdminBets');
      const mode = currency === 'USDT' ? 'REAL' : 'VIRTUAL';
      
      const payload: any = { 
        limit: 50, 
        token: token, 
        mode: mode,
        lastCreatedAt: append ? lastCreatedAt : null // Send cursor if appending
      };
      
      if (searchQuery) {
        if (searchQuery.includes('@')) {
          payload.email = searchQuery;
        } else {
          payload.betId = searchQuery;
        }
      }
      
      const result = await getAdminBets(payload);
      const data = result.data as any;
      const newBets = data.bets || [];
      
      if (append) {
        setRecentBets(prev => [...prev, ...newBets]);
      } else {
        setRecentBets(newBets);
      }

      // Update cursor and hasMore flag
      setLastCreatedAt(data.lastCreatedAt || null);
      setHasMoreBets(!!data.lastCreatedAt && newBets.length > 0);

    } catch (error: any) {
      console.error('❌ Error loading bets:', error);
      toast({
        variant: "destructive",
        title: "Error cargando apuestas",
        description: error.message
      });
    } finally {
      setLoadingBets(false);
    }
  };

  const loadCommissions = async (append: boolean = false) => {
    if (!auth.currentUser || !ADMIN_EMAILS.includes(auth.currentUser.email || '')) return;
    
    setLoadingCommissions(true);
    try {
      const token = await auth.currentUser.getIdToken(true);
      const functionsInstance = getFunctions(app, 'us-central1');
      const getHistory = httpsCallable(functionsInstance, 'getCommissionHistory');
      
      const payload: any = { 
        limit: 50, 
        token: token, 
        currency: currency,
        lastCreatedAt: append ? lastCommissionCreatedAt : null
      };

      // Si hay un email en la búsqueda, lo enviamos para filtrar en backend
      if (commissionSearch && commissionSearch.includes('@')) {
        payload.email = commissionSearch.trim();
      }

      const result = await getHistory(payload);
      const data = result.data as any;
      const newCommissions = data.commissions || [];

      if (append) {
        setCommissionHistory(prev => [...prev, ...newCommissions]);
      } else {
        setCommissionHistory(newCommissions);
      }
      
      setLastCommissionCreatedAt(data.lastCreatedAt || null);
      setHasMoreCommissions(!!data.lastCreatedAt && newCommissions.length > 0);

    } catch (error: any) {
      console.error('❌ Error loading commissions:', error);
      toast({
        variant: "destructive",
        title: "Error cargando comisiones",
        description: error.message
      });
    } finally {
      setLoadingCommissions(false);
    }
  };

  // Helpers de formato
  const formatDate = (dateVal: any) => {
    if (!dateVal) return '-';
    try {
      let d: Date;
      
      // Caso 1: Timestamp de Firestore estándar { seconds, nanoseconds }
      if (dateVal.seconds) {
        d = new Date(dateVal.seconds * 1000);
      }
      // Caso 2: Timestamp serializado internamente { _seconds, _nanoseconds }
      else if (dateVal._seconds) {
        d = new Date(dateVal._seconds * 1000);
      }
      // Caso 3: Número (Unix Timestamp)
      else if (typeof dateVal === 'number') {
        const ms = dateVal < 1e11 ? dateVal * 1000 : dateVal;
        d = new Date(ms);
      }
      // Caso 4: String o Date object
      else {
        d = new Date(dateVal);
      }

      if (isNaN(d.getTime())) {
        return '-';
      }

      // Formato solicitado: Dia Mes Año Hora (DD/MM/YYYY HH:mm)
      return d.toLocaleString('es-ES', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      });
    } catch (e) {
      console.error('Error formateando fecha:', e);
      return 'Error fecha';
    }
  };

  const getSelectionName = (bet: any) => {
    if (bet.selection === 'home') return bet.homeTeam || 'Local';
    if (bet.selection === 'away') return bet.awayTeam || 'Visitante';
    if (bet.selection === 'draw') return 'Empate';
    return bet.selection;
  };

  const translateSide = (side: string) => {
    const map: Record<string, string> = { 'back': 'A Favor', 'lay': 'En Contra', 'BACK': 'A Favor', 'LAY': 'En Contra' };
    return map[side] || side;
  };







  // 1. Cargar Métricas (Optimizado con Auth Listener)
  useEffect(() => {
    let unsubscribeAuth: (() => void) | undefined;

    const initAdmin = async () => {
      // Escuchar el estado de autenticación directamente
      unsubscribeAuth = auth.onAuthStateChanged(async (currentUser) => {
        if (currentUser && ADMIN_EMAILS.includes(currentUser.email || '')) {
          // DEBUG: Verificar estado de autenticación y functions
          console.log('=== DEBUG DESDE ADMIN.TSX ===');
          console.log('🔐 Usuario:', currentUser.uid);
          console.log('📧 Email:', currentUser.email);
          
          try {
            const token = await currentUser.getIdToken();
            console.log('🎫 Token length:', token.length);
            
            // Probar la función directamente aquí para aislar el problema
            const functionsInstance = getFunctions(app, 'us-central1');
            console.log('📍 Functions region:', functionsInstance.region);
            
            // Llamar a loadMetrics cuando detectamos que el usuario está listo
            await loadMetrics();
            await loadBets();
          } catch (e) {
            console.error('❌ Error debug auth:', e);
          }
        } else {
          setLoadingMetrics(false);
        }
      });
    };

    initAdmin();

    // Recargar métricas cada 5 minutos automáticamente
    const interval = setInterval(() => {
      if (auth.currentUser && ADMIN_EMAILS.includes(auth.currentUser.email || '')) {
        loadMetrics();
        loadBets();
      }
    }, 5 * 60 * 1000);

    return () => {
      if (unsubscribeAuth) unsubscribeAuth();
      clearInterval(interval);
    };
  }, [currency, timeRange]);

  // 1.5 Recargar comisiones y manual settlements si cambia la moneda/rango y está abierto
  useEffect(() => {
    if (showCommissions) {
      loadCommissions();
    }
    if (showManualSettlements) {
      loadManualSettlements();
    }
  }, [currency, timeRange, showCommissions, showManualSettlements]);

  // 2. Carga de Eventos Pendientes y Debug (Manual Fetch)
  const loadPendingEvents = async () => {
    if (!isAdmin) return;

    try {
      // 1. Obtener IDs de eventos con dinero en juego (Matched Bets)
      // Consultamos tanto REAL como VIRTUAL para ser exhaustivos
      const betsQuery = query(
        collection(db, 'bets'),
        where('status', '==', 'matched')
      );
      const betsSnap = await getDocs(betsQuery);
      const eventsWithMoney = new Set<string>();
      betsSnap.forEach(doc => {
        const data = doc.data();
        if (data.eventId) eventsWithMoney.add(data.eventId);
      });

      const eventIds = Array.from(eventsWithMoney);

      if (eventIds.length === 0) {
        setPendingEvents([]);
        return;
      }

      // 2. Cargar SOLO los eventos específicos (Optimización de Lectura)
      // En lugar de buscar en toda la colección de eventos (que puede ser enorme),
      // traemos solo los documentos de los eventos que tienen apuestas activas.
      // Esto reduce drásticamente las lecturas y mejora la velocidad.
      
      const eventPromises = eventIds.map(id => getDoc(doc(db, 'events', id)));
      const eventSnaps = await Promise.all(eventPromises);
      
      const events = eventSnaps
          .filter(snap => snap.exists())
          .map(snap => ({
            id: snap.id,
            ...snap.data()
          }))
          .filter((e: any) => {
            const getMillis = (ts: any) => {
              if (!ts) return 0;
              if (typeof ts === 'number') return ts;
              if (ts.seconds) return ts.seconds * 1000; // Firestore Timestamp
              if (ts._seconds) return ts._seconds * 1000; // Admin SDK Timestamp (sometimes leaks)
              if (ts.toDate && typeof ts.toDate === 'function') return ts.toDate().getTime();
              if (ts instanceof Date) return ts.getTime();
              return 0;
            };

            const eventTime = getMillis(e.kickoffAt) || getMillis(e.startTime);
            
            if (!eventTime) return false;
            
            // CRITERIO 1: Pasaron más de 3 horas desde el inicio (Regla de Negocio)
            const threeHoursAgo = Date.now() - (3 * 60 * 60 * 1000);
            const isOldEnough = eventTime <= threeHoursAgo;

            // CRITERIO 2: No está completado/liquidado
            const isNotSettled = e.status !== 'completed' && e.status !== 'SETTLED' && e.status !== 'FINISHED' && e.completed !== true;

            // CRITERIO 3: (Implícito) Tiene dinero en juego
            return isOldEnough && isNotSettled;
          });

      setPendingEvents(events);
    } catch (error: any) {
      console.error("Error loading pending events:", error);
    }
  };

  useEffect(() => {
    if (!isAdmin) return;

    loadPendingEvents();

    // B. Cargar Eventos Recientes para Debug (Selector)
    const loadDebugEvents = async () => {
      try {
        const qDebug = query(collection(db, 'events'), orderBy('startTime', 'desc'), limit(50));
        const snap = await getDocs(qDebug);
        const evts = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        setDebugEvents(evts);
      } catch (e) {
        console.error('Error loading debug events:', e);
      }
    };
    loadDebugEvents();

  }, [isAdmin]);

  // C. Cargar IDs de eventos con apuestas matched (Para filtrar pendientes)
  useEffect(() => {
    if (!isAdmin) return;
    
    const mode = currency === 'USDT' ? 'REAL' : 'VIRTUAL';
    
    const q = query(
      collection(db, 'bets'),
      where('status', '==', 'matched'),
      where('mode', '==', mode)
    );

    // OPTIMIZACIÓN: Eliminamos el listener en tiempo real para evitar errores de permisos y sobrecarga
    // Si necesitamos ver eventos activos, podemos hacerlo bajo demanda o con una Cloud Function
    /*
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const ids = new Set<string>();
      snapshot.docs.forEach(doc => {
        const data = doc.data();
        if (data.eventId) ids.add(data.eventId);
      });
      setActiveMatchedEventIds(ids);
    });

    return unsubscribe;
    */
  }, [isAdmin, currency]);

  // Lógica de Ordenamiento
  const handleSort = (key: string) => {
    let direction: 'asc' | 'desc' = 'asc';
    if (sortConfig && sortConfig.key === key && sortConfig.direction === 'asc') {
      direction = 'desc';
    }
    setSortConfig({ key, direction });
  };

  const getSortedBets = () => {
    // 1. Filtrar
    let filtered = recentBets.filter(bet => 
      bet.id.toLowerCase().includes(searchBetId.toLowerCase()) ||
      (bet.userEmail && bet.userEmail.toLowerCase().includes(searchBetId.toLowerCase()))
    );

    // 2. Ordenar
    if (sortConfig) {
      filtered.sort((a, b) => {
        let aValue = a[sortConfig.key];
        let bValue = b[sortConfig.key];

        // Manejo especial para fechas y nulos
        if (sortConfig.key === 'eventDate' || sortConfig.key === 'createdAt') {
           // Helper para obtener timestamp de cualquier formato de fecha
           const getTimestamp = (val: any) => {
             if (!val) return 0;
             if (val.seconds) return val.seconds * 1000;
             if (val._seconds) return val._seconds * 1000;
             if (typeof val === 'number') return val < 1e11 ? val * 1000 : val;
             return new Date(val).getTime();
           };
           
           aValue = getTimestamp(aValue);
           bValue = getTimestamp(bValue);
        }
        
        if (sortConfig.key === 'stakeMicro') {
           aValue = a.stakeMicro || 0;
           bValue = b.stakeMicro || 0;
        }
        if (sortConfig.key === 'odds') {
           aValue = a.odds || 0;
           bValue = b.odds || 0;
        }

        if (sortConfig.key === 'eventResult') {
           const getResultLabel = (bet: any) => {
             if (bet.status === 'settled') {
               return bet.eventResult === bet.selection ? 'GANADA' : 'PERDIDA';
             }
             if (bet.status === 'cancelled') return 'Retornada';
             if (bet.status === 'open') return 'Abierta';
             if (bet.status === 'matched') return 'En Juego';
             return '-';
           };
           aValue = getResultLabel(a);
           bValue = getResultLabel(b);
        }
        
        // Manejo de strings para evitar crash con null/undefined
        if (typeof aValue === 'string') aValue = aValue.toLowerCase();
        if (typeof bValue === 'string') bValue = bValue.toLowerCase();
        
        if (!aValue && bValue) return sortConfig.direction === 'asc' ? -1 : 1;
        if (aValue && !bValue) return sortConfig.direction === 'asc' ? 1 : -1;

        if (aValue < bValue) return sortConfig.direction === 'asc' ? -1 : 1;
        if (aValue > bValue) return sortConfig.direction === 'asc' ? 1 : -1;
        return 0;
      });
    }
    return filtered;
  };

  const sortedBets = getSortedBets();
  // Si estamos paginando, mostramos todo lo que tenemos cargado (la paginación la maneja el botón "Cargar más")
  // Si NO estamos paginando (búsqueda local o inicio), usamos visibleCount para no saturar el DOM si hay muchos
  const visibleBets = sortedBets.slice(0, visibleCount);

  // Renderizador de encabezado ordenable
  const SortableHeader = ({ label, sortKey }: { label: string, sortKey: string }) => (
    <th 
      className="px-4 py-3 cursor-pointer hover:bg-gray-700 transition-colors select-none"
      onClick={() => handleSort(sortKey)}
    >
      <div className="flex items-center space-x-1">
        <span>{label}</span>
        {sortConfig?.key === sortKey ? (
          sortConfig.direction === 'asc' ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />
        ) : (
          <ArrowUpDown className="h-3 w-3 text-gray-600" />
        )}
      </div>
    </th>
  );

  // 3. Acción de Forzar Settlement
  const handleVoidEvent = async (eventId: string) => {
    if (!auth.currentUser) return;
    
    // 1. Primera Confirmación (Advertencia General)
    if (!confirm(`⚠️ PELIGRO: ¿Estás seguro de ANULAR este evento? \n\nEsto reembolsará TODAS las apuestas (Makers y Takers) y cancelará el evento definitivamente.\n\nEsta acción NO se puede deshacer.`)) return;

    // 2. Segunda Confirmación (Check Final de Seguridad)
    if (!confirm(`🛑 CONFIRMACIÓN FINAL DE SEGURIDAD 🛑\n\nEstás a punto de ejecutar una ANULACIÓN MASIVA para el evento ${eventId}.\n\n¿Estás 100% seguro de que quieres proceder?`)) return;

    setProcessingId(eventId);
    try {
      const token = await auth.currentUser.getIdToken(true);
      const functionsInstance = getFunctions(app, 'us-central1');
      const voidFn = httpsCallable(functionsInstance, 'voidEvent');
      
      const result = await voidFn({ eventId });
      const data = result.data as any;

      toast({
        title: "Evento Anulado",
        description: data.message || "El evento ha sido anulado y los fondos reembolsados.",
        variant: "default",
        className: "bg-red-900 border-red-700 text-white"
      });
      
      loadMetrics();
    } catch (error: any) {
      console.error('Error voiding event:', error);
      toast({
        variant: "destructive",
        title: "Error al Anular",
        description: error.message
      });
    } finally {
      setProcessingId(null);
    }
  };

  const handleForceSettlement = async (eventId: string, outcome: 'home' | 'away' | 'draw') => {
    if (!auth.currentUser) return;
    
    // 1. Primera Confirmación
    if (!confirm(`¿Estás seguro de forzar el resultado ${outcome.toUpperCase()} para este evento?`)) return;

    // 2. Segunda Confirmación
    if (!confirm(`⚠️ CONFIRMACIÓN FINAL ⚠️\n\nVas a liquidar el evento como: ${outcome.toUpperCase()}.\n\nEsto moverá fondos reales/virtuales a los ganadores.\n¿Proceder?`)) return;

    setProcessingId(eventId);
    try {
      const token = await auth.currentUser.getIdToken(true);
      // Usar instancia local de functions
      const functionsInstance = getFunctions(app, 'us-central1');
      const forceSettle = httpsCallable(functionsInstance, 'forceSettlement');
      
      await forceSettle({ eventId, outcome, token: token });
      
      toast({
        title: "Settlement Exitoso",
        description: `Evento liquidado correctamente como ${outcome}`,
        variant: "default"
      });
      
      // Actualizar estado local para remover el evento de la lista inmediatamente
      setPendingEvents(prev => prev.filter(e => e.id !== eventId));

      // Recargar métricas para reflejar el cambio
      loadMetrics();
    } catch (error: any) {
      console.error('Error forcing settlement:', error);
      toast({
        variant: "destructive",
        title: "Error en Settlement",
        description: error.message
      });
    } finally {
      setProcessingId(null);
    }
  };

  const handleResetEvent = async (eventId: string) => {
    if (!auth.currentUser) return;
    if (!confirm(`¿Estás seguro de RESETEAR este evento? Esto reabrirá las apuestas para intentar liquidarlas de nuevo.`)) return;

    setProcessingId(eventId);
    try {
      const token = await auth.currentUser.getIdToken(true);
      const functionsInstance = getFunctions(app, 'us-central1');
      const resetFn = httpsCallable(functionsInstance, 'resetEventForReSettlement');
      
      const result = await resetFn({ eventId, token: token });
      const data = result.data as any;

      toast({
        title: "Evento Reseteado",
        description: `Se reabrieron ${data.fillsReset} apuestas. Ahora puedes intentar forzar el resultado de nuevo.`,
        variant: "default"
      });
      
      loadMetrics();
    } catch (error: any) {
      console.error('Error resetting event:', error);
      toast({
        variant: "destructive",
        title: "Error al Resetear",
        description: error.message
      });
    } finally {
      setProcessingId(null);
    }
  };

  const handleDebugOddsApi = async () => {
    if (!debugSportKey || !debugEventId) {
      toast({
        variant: "destructive",
        title: "Faltan datos",
        description: "Ingresa Sport Key y Event ID"
      });
      return;
    }

    setDebugLoading(true);
    setDebugResult(null);
    try {
      const functionsInstance = getFunctions(app, 'us-central1');
      const debugFn = httpsCallable(functionsInstance, 'debugOddsApi');
      const result = await debugFn({ sportKey: debugSportKey, eventId: debugEventId });
      setDebugResult(JSON.stringify(result.data, null, 2));
    } catch (error: any) {
      console.error('Debug error:', error);
      setDebugResult(`Error: ${error.message}`);
    } finally {
      setDebugLoading(false);
    }
  };

  const handleManualSettlementCheck = async () => {
    if (!auth.currentUser) return;
    setManualCheckLoading(true);
    try {
      const token = await auth.currentUser.getIdToken(true);
      const functionsInstance = getFunctions(app, 'us-central1');
      const triggerCheck = httpsCallable(functionsInstance, 'triggerSettlementCheck');
      const result = await triggerCheck({ token: token });
      const data = result.data as any;
      
      toast({
        title: "✅ Liquidación Forzada (Odds API)",
        description: `Se ha forzado la verificación con Odds API. Revisa los eventos pendientes.`,
        className: "bg-green-900 border-green-700 text-white"
      });
      console.log("Manual Check Logs:", data.logs);
      
      // Recargar datos
      loadMetrics();
      loadBets();
    } catch (error: any) {
      console.error('Manual check error:', error);
      toast({
        variant: "destructive",
        title: "Error en Chequeo Manual",
        description: error.message
      });
    } finally {
      setManualCheckLoading(false);
    }
  };

  const handleCleanupZombies = async () => {
    if (!auth.currentUser) return;
    if (!confirm("¿Estás seguro de limpiar eventos 'Zombie' (Tests antiguos, SHADOW-TEST, etc)?\n\nEsto los marcará como CANCELLED y desaparecerán de esta lista.")) return;
    
    setCleaningZombies(true);
    try {
      const token = await auth.currentUser.getIdToken(true);
      const functionsInstance = getFunctions(app, 'us-central1');
      const cleanupFn = httpsCallable(functionsInstance, 'cleanupZombieEvents');
      
      const result = await cleanupFn({ token });
      const data = result.data as any;
      
      toast({
        title: "Limpieza Completada",
        description: `Se limpiaron ${data.processed} eventos zombies.`,
        variant: "default",
        className: "bg-green-900 border-green-700 text-white"
      });
      
      // Reload page to refresh all lists
      setTimeout(() => window.location.reload(), 1500);

    } catch (error: any) {
      console.error('Cleanup error:', error);
      toast({
        variant: "destructive",
        title: "Error en Limpieza",
        description: error.message
      });
    } finally {
      setCleaningZombies(false);
    }
  };

  const handleCreateTestEvent = async () => {
    if (!auth.currentUser) return;
    if (!confirm("¿Crear evento de prueba que inicia en 2 minutos?")) return;
    
    try {
      const token = await auth.currentUser.getIdToken(true);
      const functionsInstance = getFunctions(app, 'us-central1');
      const createFn = httpsCallable(functionsInstance, 'createTestEventInminent');
      await createFn({ token });
      toast({ title: "Evento Creado", description: "Busca 'Test Team A' en el inicio." });
    } catch (e: any) {
      toast({ variant: "destructive", title: "Error", description: e.message });
    }
  };

  const handleCreateManualEvent = async () => {
    if (!newEvent.homeTeam || !newEvent.awayTeam || !newEvent.startTime || !newEvent.sportKey) {
      toast({
        variant: "destructive",
        title: "Faltan datos",
        description: "Completa todos los campos obligatorios (*)"
      });
      return;
    }

    setCreatingEvent(true);
    try {
      // Mapeo simple de grupo a deporte técnico
      let sport = 'soccer';
      const group = newEvent.sportGroup.toLowerCase();
      if (group.includes('basket')) sport = 'basketball';
      else if (group.includes('american')) sport = 'americanfootball';
      else if (group.includes('baseball')) sport = 'baseball';
      else if (group.includes('hockey')) sport = 'icehockey';
      else if (group.includes('mma') || group.includes('ufc')) sport = 'mma';
      else if (group.includes('tennis')) sport = 'tennis';

      const eventData = {
        homeTeam: newEvent.homeTeam,
        awayTeam: newEvent.awayTeam,
        league: newEvent.leagueTitle, // Lo bonito para mostrar
        oddsApiSportKey: newEvent.sportKey, // Lo técnico para liquidar
        sport: sport,
        startTime: Timestamp.fromDate(new Date(newEvent.startTime)),
        status: 'active',
        marketClosed: false,
        resultChecked: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        manualCreation: true
      };

      const docRef = await addDoc(collection(db, 'events'), eventData);
      
      toast({
        title: "Evento Creado Exitosamente",
        description: `ID: ${docRef.id} - ${newEvent.homeTeam} vs ${newEvent.awayTeam}`,
        variant: "default"
      });

      // Reset form
      setNewEvent({
        homeTeam: '',
        awayTeam: '',
        startTime: '',
        sportKey: '',
        leagueTitle: '',
        sportGroup: ''
      });
      setShowCreateForm(false);
      
    } catch (error: any) {
      console.error('Error creating event:', error);
      toast({
        variant: "destructive",
        title: "Error al crear evento",
        description: error.message
      });
    } finally {
      setCreatingEvent(false);
    }
  };

  const handleAdminCancelBet = async (betId: string) => {
    if (!confirm('¿Estás seguro de cancelar esta apuesta y devolver el dinero?')) return;
    
    try {
      const functionsInstance = getFunctions(app, 'us-central1');
      const adminCancelFn = httpsCallable(functionsInstance, 'adminCancelBet');
      const token = await auth.currentUser?.getIdToken(true);

      const result = await adminCancelFn({ betId, token });
      const data = result.data as any;

      if (data.success) {
        toast({
          title: "Apuesta Cancelada",
          description: data.message || "Se ha reembolsado el dinero correctamente.",
          variant: "default"
        });
        loadBets(searchBetId);
      } else {
        toast({
          variant: "destructive",
          title: "Error al cancelar",
          description: data.error || "No se pudo cancelar la apuesta"
        });
      }
    } catch (error: any) {
      console.error('Error cancelling bet:', error);
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message
      });
    }
  };

  if (!user) {
    return (
      <div className="min-h-screen bg-[#0a0e14] flex items-center justify-center">
        <Card className="bg-[#1a1f2e] border-[#2a3142] p-8 text-center">
          <ShieldAlert className="h-16 w-16 text-red-500 mx-auto mb-4" />
          <p className="text-white text-lg">Debes iniciar sesión</p>
        </Card>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="min-h-screen bg-[#0a0e14] flex items-center justify-center">
        <Card className="bg-[#1a1f2e] border-[#2a3142] p-8 text-center max-w-md">
          <ShieldAlert className="h-16 w-16 text-red-500 mx-auto mb-4" />
          <h2 className="text-2xl font-bold text-white mb-2">Acceso Denegado</h2>
          <p className="text-gray-400 mb-4">No tienes permisos para acceder al panel de administrador.</p>
          <p className="text-sm text-gray-500">Usuario actual: {user.email}</p>
        </Card>
      </div>
    );
  }

  const getFilteredPendingEvents = () => {
    // MODIFICADO: Mostrar TODOS los eventos pendientes, no solo los que tienen apuestas matched.
    // Esto permite al admin ver eventos que terminaron pero nadie apostó, o que tienen apuestas no detectadas.
    // let filtered = pendingEvents.filter(e => activeMatchedEventIds.has(e.id));
    let filtered = pendingEvents;
    
    if (searchPendingEvent) {
      const lowerQuery = searchPendingEvent.toLowerCase();
      filtered = filtered.filter(e => 
        e.homeTeam.toLowerCase().includes(lowerQuery) ||
        e.awayTeam.toLowerCase().includes(lowerQuery) ||
        e.id.toLowerCase().includes(lowerQuery) ||
        (e.league && e.league.toLowerCase().includes(lowerQuery))
      );
    }
    return filtered;
  };

  const allFilteredPendingEvents = getFilteredPendingEvents();
  const visiblePendingEvents = allFilteredPendingEvents.slice(0, visiblePendingCount);

  const getTimeLabel = () => {
    switch(timeRange) {
      case '24h': return '24h';
      case '48h': return '48h';
      case '7d': return '7 días';
      case '14d': return '14 días';
      case '30d': return '30 días';
      case 'all': return 'Histórico';
      default: return '24h';
    }
  };

  return (
    <div className="p-6 space-y-8 max-w-7xl mx-auto min-h-screen bg-[#0a0e14] text-white">
      <div className="flex flex-col space-y-4">
        {/* FILA 1: Título, Subtítulo y Selectores */}
        <div className="flex justify-between items-center">
          <div className="flex items-baseline gap-4">
            <h1 className="text-3xl font-bold text-white">Centro de Control</h1>
            <p className="text-gray-400">Gestión de Settlement y Métricas Operativas ({getTimeLabel()})</p>
          </div>
          
          <div className="flex items-center space-x-4">
            {/* SELECTOR DE RANGO DE TIEMPO */}
            <div className="bg-gray-800 p-1 rounded-lg flex">
              <select 
                value={timeRange}
                onChange={(e) => setTimeRange(e.target.value as any)}
                className="bg-transparent text-white text-sm font-medium px-2 py-1 focus:outline-none cursor-pointer [&>option]:bg-gray-800 [&>option]:text-white"
              >
                <option value="24h">Últimas 24h</option>
                <option value="48h">Últimas 48h</option>
                <option value="7d">Últimos 7 días</option>
                <option value="14d">Últimos 14 días</option>
                <option value="30d">Últimos 30 días</option>
                <option value="all">Todo el Historial</option>
              </select>
            </div>

            <div className="bg-gray-800 p-1 rounded-lg flex">
              <button
                onClick={() => setCurrency('vUSDT')}
                className={`px-4 py-2 rounded-md text-sm font-medium transition-colors ${
                  currency === 'vUSDT' 
                    ? 'bg-yellow-500 text-black' 
                    : 'text-gray-400 hover:text-white'
                }`}
              >
                vUSDT (Virtual)
              </button>
              <button
                onClick={() => setCurrency('USDT')}
                className={`px-4 py-2 rounded-md text-sm font-medium transition-colors ${
                  currency === 'USDT' 
                    ? 'bg-green-500 text-white' 
                    : 'text-gray-400 hover:text-white'
                }`}
              >
                USDT (Real)
              </button>
            </div>
          </div>
        </div>

        {/* FILA 2: Botones de Acción */}
        <div className="flex items-center justify-center space-x-4">
          <Button 
            onClick={() => { 
              clearCache(); 
              toast({ title: "Caché Limpiado", description: "El caché local de eventos ha sido eliminado." }); 
            }} 
            variant="outline" 
            className="border-orange-500 text-orange-500 hover:bg-orange-500 hover:text-black"
          >
            <Trash2 className="mr-2 h-4 w-4" />
            Limpiar Caché
          </Button>
          
          <div className="flex items-center bg-gray-900 rounded-md border border-gray-700 overflow-hidden">
            <Button 
              onClick={handleManualSettlementCheck}
              disabled={manualCheckLoading}
              className="bg-green-600 hover:bg-green-700 text-white border-0 shadow-lg shadow-green-900/20"
            >
              {manualCheckLoading ? (
                <>
                  <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                  Procesando...
                </>
              ) : (
                <>
                  <CheckCircle className="mr-2 h-4 w-4" />
                  Forzar Liquidaciones (Odds API)
                </>
              )}
            </Button>
          </div>

          <Button 
            onClick={handleCleanupZombies}
            disabled={cleaningZombies}
            variant="outline"
            className="border-red-500 text-red-500 hover:bg-red-500 hover:text-white"
          >
            <Trash2 className={`mr-2 h-4 w-4 ${cleaningZombies ? 'animate-spin' : ''}`} />
            Limpiar Zombies
          </Button>

          <Button onClick={() => { loadMetrics(); loadBets(); }} disabled={loadingMetrics || loadingBets} variant="outline" className="border-gray-700 text-white hover:bg-gray-800">
            <RefreshCw className={`mr-2 h-4 w-4 ${loadingMetrics || loadingBets ? 'animate-spin' : ''}`} />
            Actualizar
          </Button>
        </div>
      </div>

      {/* SECCIÓN 1: INDICADORES DE SALUD (MÉTRICAS) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
        <MetricCard 
          title={`Settlements (${getTimeLabel()})`}
          value={metrics?.settlements.total.toString() || '-'}
          subtitle={`${metrics?.settlements.automated || 0} automáticos`}
          icon={<CheckCircle className="h-6 w-6 text-green-500" />}
          loading={loadingMetrics}
        />
        <MetricCard 
          title="Tasa de Éxito"
          value={metrics ? `${metrics.settlements.successRate.toFixed(1)}%` : '-'}
          subtitle={`${metrics?.settlements.failed || 0} fallidos`}
          icon={<Activity className="h-6 w-6 text-blue-500" />}
          loading={loadingMetrics}
        />
        <MetricCard 
          title={`Comisiones (${getTimeLabel()})`}
          value={metrics ? `${metrics.financial.todayCommissions.toFixed(2)}` : '-'}
          subtitle={`${currency} Generados`}
          icon={<DollarSign className="h-6 w-6 text-yellow-500" />}
          loading={loadingMetrics}
          onClick={() => {
            setShowCommissions(!showCommissions);
            if (!showCommissions) loadCommissions();
          }}
        />
        <MetricCard 
          title={`Acciones Manuales (${getTimeLabel()})`}
          value={metrics?.settlements.manual.toString() || '-'}
          subtitle="Intervenciones Admin"
          icon={<ShieldCheck className="h-6 w-6 text-purple-500" />}
          loading={loadingMetrics}
          onClick={() => {
            setShowManualSettlements(!showManualSettlements);
            if (!showManualSettlements) loadManualSettlements();
          }}
        />
        <MetricCard 
          title="Eventos Pendientes"
          value={metrics?.events.pending.toString() || '-'}
          subtitle="Esperando resultado"
          icon={<Clock className="h-6 w-6 text-orange-500" />}
          loading={loadingMetrics}
          alert={metrics && metrics.events.pending > 10}
        />
      </div>

      {/* SECCIÓN 1.3: HISTORIAL DE ACCIONES MANUALES */}
      {showManualSettlements && (
        <Card className="border-purple-900 bg-[#1a1f2e] animate-in fade-in slide-in-from-top-4">
          <CardHeader className="bg-purple-900/20 border-b border-purple-900/30 flex flex-row items-center justify-between">
            <div className="flex items-center space-x-2">
              <ShieldCheck className="h-5 w-5 text-purple-500" />
              <CardTitle className="text-purple-100">Historial de Liquidaciones Manuales</CardTitle>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setShowManualSettlements(false)}>
              <ChevronUp className="h-4 w-4" />
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left text-gray-400">
                <thead className="text-xs text-gray-400 uppercase bg-gray-900/50">
                  <tr>
                    <th className="px-4 py-3">Fecha</th>
                    <th className="px-4 py-3">Admin</th>
                    <th className="px-4 py-3">Evento</th>
                    <th className="px-4 py-3">Resultado</th>
                    <th className="px-4 py-3">Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {manualSettlements.map((action) => (
                    <tr key={action.id} className="border-b border-gray-800 hover:bg-gray-800/30">
                      <td className="px-4 py-3 font-mono text-xs text-gray-500">
                        {formatDate(action.timestamp)}
                      </td>
                      <td className="px-4 py-3 text-white">
                        {action.adminId}
                      </td>
                      <td className="px-4 py-3 text-blue-400">
                        {action.eventName || action.eventId}
                        <div className="text-xs text-gray-600">{formatDate(action.eventDate)}</div>
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant="outline" className="bg-purple-900/20 text-purple-400 border-purple-800">
                          {action.outcome?.toUpperCase()}
                        </Badge>
                      </td>
                      <td className="px-4 py-3">
                        {action.result === 'success' ? (
                          <span className="text-green-500 flex items-center"><CheckCircle className="w-3 h-3 mr-1"/> Exitoso</span>
                        ) : (
                          <span className="text-red-500 flex items-center"><AlertTriangle className="w-3 h-3 mr-1"/> Error</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {hasMoreManualSettlements && (
                <div className="p-4 text-center border-t border-gray-700">
                  <Button 
                    variant="ghost" 
                    className="text-purple-400 hover:text-purple-300 hover:bg-purple-900/20"
                    onClick={() => loadManualSettlements(true)}
                    disabled={loadingManualSettlements}
                  >
                    {loadingManualSettlements ? <RefreshCw className="h-4 w-4 animate-spin mr-2" /> : null}
                    Cargar más
                  </Button>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* SECCIÓN 1.2: HISTORIAL DE COMISIONES (DETALLE) */}
      {showCommissions && (
        <Card className="border-yellow-900 bg-[#1a1f2e] animate-in fade-in slide-in-from-top-4">
          <CardHeader className="bg-yellow-900/20 border-b border-yellow-900/30 flex flex-row items-center justify-between">
            <div className="flex items-center space-x-4">
              <div className="flex items-center space-x-2">
                <DollarSign className="h-5 w-5 text-yellow-500" />
                <CardTitle className="text-yellow-100">Historial de Comisiones ({currency})</CardTitle>
              </div>
              <div className="flex space-x-2">
                <Input 
                  placeholder="Buscar por Email o Texto..." 
                  className="bg-gray-900 border-gray-700 text-white w-64 h-8 text-xs"
                  value={commissionSearch}
                  onChange={(e) => setCommissionSearch(e.target.value)}
                  onKeyDown={(e) => { if(e.key === 'Enter') loadCommissions(); }}
                />
                <Button 
                  size="sm" 
                  variant="secondary" 
                  className="h-8 text-xs"
                  onClick={() => loadCommissions()}
                >
                  Buscar
                </Button>
                {commissionSearch && (
                  <Button 
                    size="sm" 
                    variant="ghost" 
                    className="h-8 text-gray-400"
                    onClick={() => { setCommissionSearch(''); setTimeout(() => loadCommissions(), 0); }}
                  >
                    X
                  </Button>
                )}
              </div>
            </div>
            <Button 
              variant="ghost" 
              size="sm" 
              onClick={() => setShowCommissions(false)}
              className="text-yellow-400 hover:bg-yellow-900/50"
            >
              Cerrar
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            {loadingCommissions && commissionHistory.length === 0 ? (
              <div className="p-8 text-center text-gray-500">
                <RefreshCw className="h-8 w-8 mx-auto animate-spin mb-2" />
                <p>Cargando historial...</p>
              </div>
            ) : commissionHistory.length === 0 ? (
              <div className="p-8 text-center text-gray-500">
                <p>No hay comisiones registradas recientemente.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-gray-800 text-gray-400 uppercase">
                    <tr>
                      <SortableCommissionHeader label="Fecha" sortKey="createdAt" />
                      <SortableCommissionHeader label="Evento" sortKey="eventName" />
                      <SortableCommissionHeader label="Monto" sortKey="amount" />
                      <SortableCommissionHeader label="Tipo" sortKey="type" />
                      <SortableCommissionHeader label="ID Apuesta" sortKey="sourceBetId" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-700">
                    {getSortedCommissions().slice(0, visibleCommissionCount).map((comm, idx) => (
                      <tr 
                        key={idx} 
                        className="bg-[#1f2937] hover:bg-gray-800/50 cursor-pointer transition-colors"
                        onClick={() => {
                          setSelectedCommission(comm);
                          setShowCommissionDetails(true);
                        }}
                      >
                        <td className="px-6 py-4 text-gray-300">
                          {formatDate(comm.createdAt)}
                        </td>
                        <td className="px-6 py-4 font-medium text-white">
                          {comm.eventName || 'Evento Desconocido'}
                        </td>
                        <td className="px-6 py-4 text-yellow-400 font-bold">
                          +{(comm.amount || (comm.amountMicro ? comm.amountMicro / 1000000 : 0)).toFixed(2)} {comm.currency}
                        </td>
                        <td className="px-6 py-4 text-gray-400">
                          {comm.type || comm.description || '-'}
                        </td>
                        <td className="px-6 py-4 text-xs text-gray-500 font-mono">
                          {comm.sourceBetId}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                
                {/* Botón Ver Más Comisiones */}
                {(visibleCommissionCount < getSortedCommissions().length || hasMoreCommissions) && (
                  <div className="p-4 text-center border-t border-gray-700">
                    <Button 
                      variant="ghost" 
                      className="text-yellow-400 hover:text-yellow-300 hover:bg-yellow-900/20"
                      onClick={async () => {
                        const nextCount = visibleCommissionCount + 5;
                        const currentFilteredLength = getSortedCommissions().length;
                        
                        // Si estamos mostrando todo lo que tenemos filtrado (o casi todo) y hay más en el servidor, cargamos más
                        // O si simplemente llegamos al final de la lista cargada
                        if ((visibleCommissionCount >= currentFilteredLength || visibleCommissionCount >= commissionHistory.length) && hasMoreCommissions) {
                            await loadCommissions(true);
                        }
                        setVisibleCommissionCount(nextCount);
                      }}
                      disabled={loadingCommissions}
                    >
                      {loadingCommissions ? <RefreshCw className="h-4 w-4 animate-spin mr-2" /> : null}
                      Ver 5 más
                    </Button>
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <CommissionDetailsDialog 
        isOpen={showCommissionDetails} 
        onClose={() => setShowCommissionDetails(false)} 
        commission={selectedCommission} 
      />

      {/* SECCIÓN 1.5: HOSPITAL DE EVENTOS (CRÍTICO) */}
      <AdminHospital />



      {/* SECCIÓN 2: EVENTOS EN EL LIMBO (ACCIÓN INMEDIATA) */}
      <Card className="border-orange-900 bg-[#1a1f2e]">
        <CardHeader className="bg-orange-900/20 border-b border-orange-900/30">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <AlertTriangle className="h-5 w-5 text-orange-500" />
              <CardTitle className="text-orange-100">Eventos Pendientes de Liquidación</CardTitle>
            </div>
            <div className="flex space-x-2">
              <Input 
                placeholder="Buscar evento..." 
                className="bg-gray-900 border-gray-700 text-white w-64 h-8 text-xs"
                value={searchPendingEvent}
                onChange={(e) => setSearchPendingEvent(e.target.value)}
              />
              {searchPendingEvent && (
                <Button 
                  size="sm" 
                  variant="ghost" 
                  className="h-8 text-gray-400"
                  onClick={() => setSearchPendingEvent('')}
                >
                  X
                </Button>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {allFilteredPendingEvents.length === 0 ? (
            <div className="p-8 text-center text-gray-500">
              <CheckCircle className="h-12 w-12 mx-auto text-green-500 mb-3" />
              <p className="text-lg font-medium text-gray-300">Todo al día</p>
              <p className="text-sm">No hay eventos finalizados pendientes de liquidación.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-gray-800 text-gray-400 uppercase">
                  <tr>
                    <th className="px-6 py-3">Evento</th>
                    <th className="px-6 py-3">Inicio</th>
                    <th className="px-6 py-3">Estado</th>
                    {/* <th className="px-6 py-3">Análisis IA 🧠</th> */}
                    <th className="px-6 py-3 text-center">Acción Manual (Forzar)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-700">
                  {visiblePendingEvents.map((event) => (
                    <tr key={event.id} className="bg-[#1f2937] hover:bg-gray-800/50">
                      <td 
                        className="px-6 py-4 font-medium text-white cursor-pointer hover:text-orange-400 transition-colors"
                        onClick={() => setSelectedPreviewEvent(event)}
                      >
                        {event.homeTeam} vs {event.awayTeam}
                        <div className="text-xs text-gray-400">{event.league}</div>
                        <div className="text-[10px] text-gray-600 font-mono mt-1">ID: {event.id}</div>
                      </td>
                      <td className="px-6 py-4 text-gray-300">
                        {formatDate(event.kickoffAt)}
                      </td>
                      <td className="px-6 py-4">
                        {event.settlementStatus === 'manual_review_needed' ? (
                          <Badge variant="destructive" className="animate-pulse border-red-500 bg-red-900/50 text-red-200">
                            <AlertTriangle className="h-3 w-3 mr-1" />
                            FALLO API
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="bg-yellow-900/30 text-yellow-500 border-yellow-700">
                            Pendiente
                          </Badge>
                        )}
                      </td>
                      <td className="px-6 py-4">
                        {/* <AiConfidenceBadge 
                          eventId={event.id}
                          data={
                            event.aiAnalysis ? {
                              winner: event.aiAnalysis.finalVerdict,
                              confidence: event.aiAnalysis.confidence,
                              reasoning: event.aiAnalysis.reasoning,
                              lastChecked: event.updatedAt,
                              googleSourcesFound: 0
                            } : event.aiVerification
                          } 
                        /> */}
                      </td>
                      <td className="px-6 py-4">
                        <div className="flex justify-center space-x-2">
                          <Button 
                            size="sm" 
                            className="bg-green-600 hover:bg-green-700 text-white border-0 min-w-[100px]"
                            disabled={processingId === event.id}
                            onClick={() => handleForceSettlement(event.id, 'home')}
                          >
                            {event.homeTeam}
                          </Button>
                          <Button 
                            size="sm" 
                            className="bg-gray-600 hover:bg-gray-700 text-white border-0"
                            disabled={processingId === event.id}
                            onClick={() => handleForceSettlement(event.id, 'draw')}
                          >
                            Empate
                          </Button>
                          <Button 
                            size="sm" 
                            className="bg-blue-600 hover:bg-blue-700 text-white border-0 min-w-[100px]"
                            disabled={processingId === event.id}
                            onClick={() => handleForceSettlement(event.id, 'away')}
                          >
                            {event.awayTeam}
                          </Button>
                          <div className="w-px h-6 bg-gray-700 mx-2"></div>
                          <Button 
                            size="sm" 
                            variant="destructive"
                            className="h-9 px-3 border border-red-500 hover:bg-red-900/80"
                            disabled={processingId === event.id}
                            onClick={() => handleVoidEvent(event.id)}
                            title="ANULAR EVENTO (Reembolso Masivo)"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              
              {/* Botón Cargar Más Eventos */}
              {visiblePendingCount < allFilteredPendingEvents.length && (
                <div className="p-4 text-center border-t border-gray-700">
                  <Button 
                    variant="ghost" 
                    className="text-blue-400 hover:text-blue-300 hover:bg-blue-900/20"
                    onClick={() => setVisiblePendingCount(prev => prev + 5)}
                  >
                    Cargar más ({allFilteredPendingEvents.length - visiblePendingCount} restantes)
                  </Button>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* SECCIÓN 3: TODAS LAS APUESTAS (DETALLE) */}
      <Card className="border-[#2a3142] bg-[#1a1f2e]">
        <CardHeader className="bg-[#1a1f2e] border-b border-[#2a3142]">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <Activity className="h-5 w-5 text-blue-500" />
              <CardTitle className="text-white">Historial de Apuestas</CardTitle>
            </div>
            <div className="flex space-x-2">
              <Input 
                placeholder="Buscar por ID o Email (Busca en todo el historial)..." 
                className="bg-gray-900 border-gray-700 text-white w-80 h-8 text-xs"
                value={searchBetId}
                onChange={(e) => setSearchBetId(e.target.value)}
                onKeyDown={(e) => { if(e.key === 'Enter') loadBets(searchBetId); }}
              />
              <Button 
                size="sm" 
                variant="secondary" 
                className="h-8"
                onClick={() => loadBets(searchBetId)}
              >
                Buscar en Servidor
              </Button>
              {searchBetId && (
                <Button 
                  size="sm" 
                  variant="ghost" 
                  className="h-8 text-gray-400"
                  onClick={() => { setSearchBetId(''); loadBets(); }}
                >
                  X
                </Button>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {loadingBets ? (
            <div className="p-8 text-center text-gray-500">
              <RefreshCw className="h-8 w-8 mx-auto animate-spin mb-2" />
              <p>Cargando apuestas...</p>
            </div>
          ) : recentBets.length === 0 ? (
            <div className="p-8 text-center text-gray-500">
              <p>No hay apuestas registradas.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-gray-800 text-gray-400 uppercase">
                  <tr>
                    <SortableHeader label="ID" sortKey="id" />
                    <SortableHeader label="Evento" sortKey="eventName" />
                    <SortableHeader label="Fecha Apuesta" sortKey="createdAt" />
                    <SortableHeader label="Usuario" sortKey="userEmail" />
                    <SortableHeader label="Selección" sortKey="selection" />
                    <SortableHeader label="Tipo" sortKey="side" />
                    <SortableHeader label="Cuota" sortKey="odds" />
                    <SortableHeader label="Stake" sortKey="stakeMicro" />
                    <SortableHeader label="Estado" sortKey="status" />
                    <SortableHeader label="Resultado" sortKey="eventResult" />
                    <th className="px-4 py-3">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-700">
                  {visibleBets.map((bet) => (
                    <tr key={bet.id} className="bg-[#1f2937] hover:bg-gray-800/50">
                      <td className="px-4 py-3 text-xs text-gray-500 font-mono">{bet.id}</td>
                      <td className="px-4 py-3 font-medium text-white">
                        {bet.eventName}
                        <div className="text-[10px] text-gray-500 font-mono mt-1 select-all cursor-pointer" title="Click para seleccionar ID" onClick={(e) => {
                          const target = e.target as HTMLDivElement;
                          const range = document.createRange();
                          range.selectNodeContents(target);
                          const sel = window.getSelection();
                          sel?.removeAllRanges();
                          sel?.addRange(range);
                        }}>
                          ID: {bet.eventId}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-gray-400 text-xs">
                        {formatDate(bet.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-gray-300">
                        <div className="text-xs">{bet.userNickname}</div>
                        <div className="text-[10px] text-gray-500">{bet.userEmail}</div>
                      </td>
                      <td className="px-4 py-3 text-white font-medium">{getSelectionName(bet)}</td>
                      <td className="px-4 py-3">
                        <Badge variant="outline" className={bet.side.toLowerCase() === 'back' ? 'bg-blue-900/30 text-blue-400 border-blue-800' : 'bg-red-900/30 text-red-400 border-red-800'}>
                          {translateSide(bet.side)}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-yellow-400 font-bold">{bet.odds}</td>
                      <td className="px-4 py-3 text-white">
                        {(bet.stakeMicro / 1000000).toFixed(2)} {bet.mode === 'REAL' ? 'USDT' : 'vUSDT'}
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant="outline" className={
                          bet.status === 'open' ? 'text-blue-400 border-blue-800' :
                          bet.status === 'matched' ? 'text-green-400 border-green-800' :
                          bet.status === 'settled' ? 'text-gray-400 border-gray-600' :
                          'text-red-400 border-red-800'
                        }>
                          {bet.status}
                        </Badge>
                      </td>
                      <td className="px-4 py-3">
                        {bet.status === 'settled' ? (
                          <span className={
                            bet.eventResult === bet.selection ? 'text-green-500 font-bold' : 'text-red-500 font-bold'
                          }>
                            {bet.eventResult === bet.selection ? 'GANADA' : 'PERDIDA'}
                          </span>
                        ) : bet.status === 'cancelled' ? (
                          <span className="text-gray-500">Retornada</span>
                        ) : bet.status === 'open' ? (
                          <span className="text-blue-400">Abierta</span>
                        ) : bet.status === 'matched' ? (
                          <span className="text-yellow-500">En Juego</span>
                        ) : '-'}
                      </td>
                      <td className="px-4 py-3">
                        {bet.status === 'matched' && (
                          <div className="flex flex-col gap-1">
                            <div className="flex gap-1">
                              <Button 
                                size="sm" 
                                className="h-6 text-[10px] bg-green-600 hover:bg-green-700 px-2"
                                onClick={() => handleForceSettlement(bet.eventId, 'home')}
                                title="Forzar Gana Local"
                              >
                                L
                              </Button>
                              <Button 
                                size="sm" 
                                className="h-6 text-[10px] bg-gray-600 hover:bg-gray-700 px-2"
                                onClick={() => handleForceSettlement(bet.eventId, 'draw')}
                                title="Forzar Empate"
                              >
                                E
                              </Button>
                              <Button 
                                size="sm" 
                                className="h-6 text-[10px] bg-blue-600 hover:bg-blue-700 px-2"
                                onClick={() => handleForceSettlement(bet.eventId, 'away')}
                                title="Forzar Gana Visita"
                              >
                                V
                              </Button>
                            </div>
                            <Button 
                              size="sm" 
                              variant="destructive"
                              className="h-6 text-[10px] w-full"
                              onClick={() => handleAdminCancelBet(bet.id)}
                            >
                              Reembolsar
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              
              {/* Botón Cargar Más (Paginación Real) */}
              {visibleBets.length < sortedBets.length ? (
                <div className="p-4 text-center border-t border-gray-700">
                  <Button 
                    variant="ghost" 
                    className="text-blue-400 hover:text-blue-300 hover:bg-blue-900/20"
                    onClick={() => setVisibleCount(prev => prev + 5)}
                  >
                    Mostrar 5 más ({sortedBets.length - visibleBets.length} restantes en memoria)
                  </Button>
                </div>
              ) : hasMoreBets && !searchBetId && (
                <div className="p-4 text-center border-t border-gray-700">
                  <Button 
                    variant="ghost" 
                    className="text-blue-400 hover:text-blue-300 hover:bg-blue-900/20"
                    onClick={() => loadBets()}
                    disabled={loadingBets}
                  >
                    {loadingBets ? <RefreshCw className="h-4 w-4 animate-spin mr-2" /> : null}
                    Cargar más del servidor
                  </Button>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* SECCIÓN 4: HERRAMIENTAS DE DEPURACIÓN (ELIMINADA) */}

      {/* SECCIÓN 1.8: CREACIÓN MANUAL DE EVENTOS (SOLUCIÓN DEFINITIVA) */}
      <Card className="border-green-900 bg-[#1a1f2e]">
        <CardHeader className="bg-green-900/20 border-b border-green-900/30 flex flex-row items-center justify-between">
          <div className="flex items-center space-x-2">
            <CheckCircle className="h-5 w-5 text-green-500" />
            <CardTitle className="text-green-100">Creación de Eventos (Modo Seguro)</CardTitle>
          </div>
          <Button 
            variant="outline" 
            size="sm" 
            onClick={() => setShowCreateForm(!showCreateForm)}
            className="border-green-700 text-green-400 hover:bg-green-900/50"
          >
            {showCreateForm ? 'Cancelar' : 'Nuevo Evento'}
          </Button>
        </CardHeader>
        
        {showCreateForm && (
          <CardContent className="p-6 space-y-4 animate-in fade-in slide-in-from-top-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Columna 1: Datos del Partido */}
              <div className="space-y-4">
                <div>
                  <Label className="text-gray-300">Equipo Local *</Label>
                  <Input 
                    placeholder="Ej: River Plate" 
                    value={newEvent.homeTeam}
                    onChange={(e) => setNewEvent({...newEvent, homeTeam: e.target.value})}
                    className="bg-gray-900 border-gray-700 text-white mt-1"
                  />
                </div>
                <div>
                  <Label className="text-gray-300">Equipo Visitante *</Label>
                  <Input 
                    placeholder="Ej: Boca Juniors" 
                    value={newEvent.awayTeam}
                    onChange={(e) => setNewEvent({...newEvent, awayTeam: e.target.value})}
                    className="bg-gray-900 border-gray-700 text-white mt-1"
                  />
                </div>
                <div>
                  <Label className="text-gray-300">Fecha y Hora de Inicio *</Label>
                  <Input 
                    type="datetime-local"
                    value={newEvent.startTime}
                    onChange={(e) => setNewEvent({...newEvent, startTime: e.target.value})}
                    className="bg-gray-900 border-gray-700 text-white mt-1"
                  />
                </div>
              </div>

              {/* Columna 2: Selector Técnico */}
              <div className="space-y-4 p-4 bg-gray-800/50 rounded-lg border border-gray-700">
                <h4 className="text-sm font-semibold text-blue-400 mb-2">Configuración Técnica (Anti-Errores)</h4>
                
                <SportSelector 
                  value={newEvent.sportKey}
                  onChange={(key, title, group) => {
                    setNewEvent({
                      ...newEvent,
                      sportKey: key,
                      leagueTitle: title,
                      sportGroup: group
                    });
                  }}
                />

                <div className="mt-4 text-xs text-gray-400">
                  <p><strong>Key Técnica:</strong> {newEvent.sportKey || '-'}</p>
                  <p><strong>Liga Visible:</strong> {newEvent.leagueTitle || '-'}</p>
                  <p><strong>Deporte:</strong> {newEvent.sportGroup || '-'}</p>
                </div>
              </div>
            </div>

            <div className="pt-4 flex justify-end">
              <Button 
                onClick={handleCreateManualEvent}
                disabled={creatingEvent}
                className="bg-green-600 hover:bg-green-700 text-white font-bold px-8"
              >
                {creatingEvent ? <RefreshCw className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle className="mr-2 h-4 w-4" />}
                Crear Evento Seguro
              </Button>
            </div>
          </CardContent>
        )}
      </Card>

      {/* Dialog para previsualizar evento como usuario */}
      <Dialog open={!!selectedPreviewEvent} onOpenChange={(open) => !open && setSelectedPreviewEvent(null)}>
        <DialogContent className="bg-[#1a1f2e] border-[#2a3142] text-white max-w-lg">
          <DialogHeader>
            <DialogTitle>Vista Previa del Evento</DialogTitle>
          </DialogHeader>
          {selectedPreviewEvent && (
            <EventResultPreview event={selectedPreviewEvent} />
          )}
        </DialogContent>
      </Dialog>

      {/* DANGER ZONE */}
      <Card className="bg-red-950/20 border-red-900/50 mt-8">
        <CardHeader>
          <CardTitle className="text-red-500 flex items-center gap-2">
            <AlertTriangle className="h-5 w-5" />
            Zona de Peligro
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-between">
            <div>
              <h4 className="text-white font-medium">Reset Completo del Proyecto</h4>
              <p className="text-sm text-gray-400 mt-1">
                Esta acción eliminará TODAS las apuestas, notificaciones, historiales y reseteará los saldos de TODOS los usuarios a 0.
                <br />
                <span className="font-bold text-red-400">Esta acción es irreversible.</span>
              </p>
            </div>
            
            <AlertDialog onOpenChange={(open) => {
              if (!open) setResetStep(0);
            }}>
              <AlertDialogTrigger asChild>
                <Button variant="destructive" disabled={resettingProject}>
                  {resettingProject ? (
                    <>
                      <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                      Reseteando...
                    </>
                  ) : (
                    <>
                      <Trash2 className="mr-2 h-4 w-4" />
                      Resetear Proyecto
                    </>
                  )}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent className="bg-[#1a1f2e] border-[#2a3142] text-white">
                <AlertDialogHeader>
                  <AlertDialogTitle className="text-red-500">
                    {resetStep === 0 && "¿Estás absolutamente seguro?"}
                    {resetStep === 1 && "¿De verdad? No habrá vuelta atrás."}
                    {resetStep === 2 && "ÚLTIMA ADVERTENCIA: ZONA DE PELIGRO"}
                  </AlertDialogTitle>
                  <AlertDialogDescription className="text-gray-400">
                    {resetStep === 0 && "Esta acción eliminará permanentemente todos los datos de apuestas, historiales de transacciones y restablecerá los saldos de todos los usuarios a cero."}
                    {resetStep === 1 && "Estás a punto de borrar TODA la base de datos. Los usuarios perderán su dinero virtual y su historial. ¿Confirmas que quieres continuar?"}
                    {resetStep === 2 && "Si haces clic en 'BORRAR TODO', el sistema se reiniciará por completo. Esta es tu última oportunidad para cancelar."}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel className="bg-gray-800 text-white hover:bg-gray-700 border-gray-700">Cancelar</AlertDialogCancel>
                  
                  {resetStep < 2 ? (
                    <Button 
                      variant="destructive"
                      onClick={(e) => {
                        e.preventDefault();
                        setResetStep(prev => prev + 1);
                      }}
                    >
                      Continuar ({resetStep + 1}/3)
                    </Button>
                  ) : (
                    <AlertDialogAction 
                      onClick={handleResetProject}
                      className="bg-red-600 hover:bg-red-700 text-white border-none font-bold"
                    >
                      SÍ, BORRAR TODO
                    </AlertDialogAction>
                  )}
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </CardContent>
      </Card>

    </div>
  );
};

const MetricCard = ({ title, value, subtitle, icon, loading, alert, onClick }: any) => (
  <Card 
    className={`bg-[#1a1f2e] border-[#2a3142] ${alert ? 'border-red-500 border-2' : ''} ${onClick ? 'cursor-pointer hover:bg-[#252b3b] transition-colors' : ''}`}
    onClick={onClick}
  >
    <CardContent className="p-6">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm font-medium text-gray-400">{title}</p>
          {loading ? (
            <div className="h-8 w-24 bg-gray-700 animate-pulse rounded mt-1"></div>
          ) : (
            <h3 className="text-2xl font-bold mt-1 text-white">{value}</h3>
          )}
          <p className="text-xs text-gray-500 mt-1">{subtitle}</p>
        </div>
        <div className={`p-3 rounded-full ${alert ? 'bg-red-900/30' : 'bg-gray-800'}`}>
          {icon}
        </div>
      </div>
    </CardContent>
  </Card>
);

export default Admin;
