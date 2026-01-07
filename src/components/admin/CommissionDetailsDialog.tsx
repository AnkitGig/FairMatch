import React, { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Loader2, User, Calendar, Trophy, DollarSign, ArrowRight } from 'lucide-react';
import { getAdminBetDetails } from '@/lib/admin-bet-service';
import { BetDetails, MatchHistory } from '@/lib/bet-details-service';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';

interface CommissionDetailsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  commission: any; // Using any for now as the type isn't strictly defined in Admin.tsx
}

export function CommissionDetailsDialog({ isOpen, onClose, commission }: CommissionDetailsDialogProps) {
  const [loading, setLoading] = useState(true);
  const [betDetails, setBetDetails] = useState<BetDetails | null>(null);
  const [matches, setMatches] = useState<MatchHistory[]>([]);

  useEffect(() => {
    if (!isOpen || !commission) return;

    if (!commission.sourceBetId && !commission.fillId) {
      setLoading(false);
      setBetDetails(null);
      return;
    }

    let mounted = true;
    setLoading(true);

    async function fetchData() {
      try {
        // Usamos el servicio de Admin que llama a la Cloud Function
        // Esto evita los errores de permisos de Firestore en el cliente
        const params = commission.sourceBetId 
          ? { betId: commission.sourceBetId } 
          : { fillId: commission.fillId };
          
        const betData = await getAdminBetDetails(params);
        
        if (mounted) {
          if (betData) {
            // La Cloud Function devuelve todo junto (bet + matches)
            // Necesitamos adaptar un poco los datos porque vienen serializados (fechas como strings/numbers)
            
            // Reconstruir Timestamp para createdAt si es necesario para el formato
            const createdAt = betData.createdAt ? 
              (typeof betData.createdAt === 'string' ? new Date(betData.createdAt) : 
               // @ts-ignore - Firestore timestamp handling
               betData.createdAt._seconds ? new Date(betData.createdAt._seconds * 1000) : new Date()) 
              : new Date();

            const adaptedBet: BetDetails = {
              ...betData,
              // @ts-ignore - Adaptación rápida para visualización
              createdAt: { toDate: () => createdAt } 
            };
            
            setBetDetails(adaptedBet);

            // @ts-ignore - La cloud function devuelve matches dentro del objeto
            if (betData.matches) {
               // @ts-ignore
               const adaptedMatches = betData.matches.map(m => ({
                 ...m,
                 // @ts-ignore
                 timestamp: { toDate: () => m.timestamp && m.timestamp._seconds ? new Date(m.timestamp._seconds * 1000) : new Date() }
               }));
               setMatches(adaptedMatches);
            }
          } else {
            setBetDetails(null);
          }
        }
      } catch (error) {
        console.error("Error fetching details:", error);
        if (mounted) setBetDetails(null);
      } finally {
        if (mounted) setLoading(false);
      }
    }

    fetchData();

    return () => { mounted = false; };
  }, [isOpen, commission]);

  if (!commission) return null;

  const formatMoney = (amount: number) => {
    return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'USD' }).format(amount);
  };

  const formatMicro = (micro: number) => {
    return formatMoney(micro / 1000000);
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-sm w-full bg-[#1a1f2e] border-yellow-900 text-white p-3">
        <DialogHeader className="pb-1">
          <DialogTitle className="text-yellow-400 flex items-center gap-2 text-xl">
            <DollarSign className="h-6 w-6" />
            Detalle de Comisión
          </DialogTitle>
          <DialogDescription className="text-gray-400 text-xs">
            ID: {commission.id.substring(0, 8)}...
            <br />
            Apuesta: {betDetails?.id.substring(0, 8) || '...'}...
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex justify-center p-6">
            <Loader2 className="h-8 w-8 animate-spin text-yellow-500" />
          </div>
        ) : betDetails ? (
          <div className="space-y-3">
            {/* Resumen de la Comisión */}
            <div className="grid grid-cols-2 gap-2">
              <Card className="bg-yellow-900/10 border-yellow-900/30">
                <CardContent className="p-3">
                  <p className="text-xs text-yellow-500 uppercase font-bold mb-0.5">Comisión Ganada</p>
                  <p className="text-xl font-bold text-yellow-400">
                    +{formatMoney(commission.amount || (commission.amountMicro ? commission.amountMicro / 1000000 : 0))}
                  </p>
                </CardContent>
              </Card>
              <Card className="bg-gray-800/50 border-gray-700">
                <CardContent className="p-3">
                  <p className="text-xs text-gray-400 uppercase font-bold mb-0.5">Evento</p>
                  <p className="text-sm font-medium text-white leading-tight line-clamp-2" title={betDetails.eventName}>
                    {betDetails.eventName}
                  </p>
                </CardContent>
              </Card>
            </div>

            {/* Resultado y Fecha */}
            <div className="grid grid-cols-2 gap-2">
              <Card className="bg-green-900/10 border-green-900/30">
                <CardContent className="p-3">
                  <p className="text-xs text-green-500 uppercase font-bold mb-0.5">Resultado</p>
                  <div className="flex flex-col gap-0.5">
                    <p className="text-base font-bold text-green-400">
                      {betDetails.result === 'won' ? 'GANADA' : betDetails.result === 'lost' ? 'PERDIDA' : betDetails.status.toUpperCase()}
                    </p>
                    {/* @ts-ignore - eventResult comes from updated cloud function */}
                    {betDetails.eventResult ? (
                      <Badge variant="outline" className="w-fit text-xs border-green-500/50 text-green-400 px-1.5 py-0">
                        {/* @ts-ignore */}
                        {betDetails.eventResult.homeScore} - {betDetails.eventResult.awayScore}
                      </Badge>
                    ) : (
                      <span className="text-[10px] text-gray-500 italic">Sin marcador</span>
                    )}
                  </div>
                </CardContent>
              </Card>
              <Card className="bg-gray-800/50 border-gray-700">
                <CardContent className="p-3">
                  <p className="text-xs text-gray-400 uppercase font-bold mb-0.5">Fecha</p>
                  <p className="text-sm font-medium text-white">
                    {/* @ts-ignore - createdAt adapted */}
                    {format(betDetails.createdAt.toDate(), "dd/MM/yyyy", { locale: es })}
                    <br />
                    {/* @ts-ignore */}
                    {format(betDetails.createdAt.toDate(), "HH:mm", { locale: es })} hs
                  </p>
                </CardContent>
              </Card>
            </div>

            {/* Detalle de la Apuesta y Usuarios */}
            <div className="grid grid-cols-1 gap-3">
              {/* Lado A: Creador de la Apuesta */}
              <Card className="bg-blue-900/10 border-blue-900/30">
                <CardHeader className="pb-1 pt-3 px-4">
                  <CardTitle className="text-sm text-blue-400 flex items-center gap-2">
                    <User className="h-4 w-4" />
                    Creador (Maker)
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 px-4 pb-4 text-sm">
                  <div className="flex justify-between items-start">
                    <span className="text-gray-400">Usuario:</span>
                    <div className="text-right">
                      {/* @ts-ignore */}
                      {betDetails.userAlias && betDetails.userAlias !== 'Unknown' && (
                        // @ts-ignore
                        <div className="text-blue-300 font-bold">{betDetails.userAlias}</div>
                      )}
                      <div className="text-white text-xs">{betDetails.userEmail !== 'Unknown' ? betDetails.userEmail : betDetails.userId}</div>
                    </div>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-400">Apostado:</span>
                    <span className="font-bold text-white">{formatMicro(betDetails.stakeMicro)}</span>
                  </div>
                  <div className="flex justify-between items-start">
                    <span className="text-gray-400">Selección:</span>
                    <div className="text-right">
                      <span className="text-white block font-medium">{betDetails.selectionName} ({betDetails.side === 'back' ? 'A Favor' : 'En Contra'})</span>
                      {/* Mostrar info del taker principal si hay matches */}
                      {matches.length > 0 && (
                         <div className="mt-1 pt-1 border-t border-blue-800/30">
                            <span className="text-[10px] text-gray-500 block uppercase mb-0.5">Contraparte(s):</span>
                            {matches.map(m => (
                                <div key={m.id} className="text-xs text-purple-300 flex flex-col items-end">
                                    {/* @ts-ignore */}
                                    {m.userAlias !== 'Unknown' && <span className="font-bold">{m.userAlias}</span>}
                                    {/* @ts-ignore */}
                                    <span>{m.userEmail !== 'Unknown' ? m.userEmail : m.userId.substring(0,8)+'...'}</span>
                                </div>
                            ))}
                         </div>
                      )}
                    </div>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-400">Cuota:</span>
                    <span className="text-yellow-400 font-bold text-base">x{betDetails.odds}</span>
                  </div>
                  
                  {/* SECCIÓN DE GANANCIA NETA (Calculada desde la comisión para consistencia) */}
                  <div className="flex justify-between border-t border-blue-900/30 pt-2 mt-2 bg-blue-900/20 p-2 rounded">
                    <span className="text-green-400 font-bold">Ganancia Neta (Base):</span>
                    <span className="text-green-400 font-bold text-base">
                      +{formatMoney(
                        // Lógica inversa: Si tenemos la comisión, la ganancia neta fue (Comisión / 0.09) - Comisión
                        // O simplemente usamos profitMicro si está disponible y es positivo, pero la inversa es más segura para este contexto
                        (() => {
                          const commAmount = commission.amount || (commission.amountMicro ? commission.amountMicro / 1000000 : 0);
                          if (commAmount > 0) {
                            const grossWin = commAmount / 0.09;
                            return grossWin - commAmount;
                          }
                          return (betDetails.profitMicro || 0) / 1000000;
                        })()
                      )}
                    </span>
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        ) : (
          <div className="p-6 text-center text-red-400">
            <p className="font-bold mb-2 text-lg">No se pudieron cargar los detalles.</p>
            <p className="text-sm text-gray-400">
              {!commission.sourceBetId && !commission.fillId
                ? "Esta comisión no tiene un ID de apuesta o fill asociado." 
                : "Error al recuperar los datos del servidor."}
            </p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
