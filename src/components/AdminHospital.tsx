import React, { useState, useEffect } from 'react';
import { db, auth, app } from '@/lib/firebase';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { ClipboardList, RefreshCw, Search } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';

export const AdminHospital = () => {
  const [history, setHistory] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [visibleCount, setVisibleCount] = useState(5);
  const [searchQuery, setSearchQuery] = useState('');
  const { toast } = useToast();

  const loadHistory = async (query = '') => {
    if (!auth.currentUser) return;
    setLoading(true);
    try {
      const token = await auth.currentUser.getIdToken(true);
      const functionsInstance = getFunctions(app, 'us-central1');
      const getHistory = httpsCallable(functionsInstance, 'getManualSettlementHistory');
      
      const result = await getHistory({ token, limit: 20, searchQuery: query });
      const data = result.data as any;
      setHistory(data.actions || []);
      setVisibleCount(5); // Reset pagination on new search
    } catch (error: any) {
      console.error("Error loading manual settlement history:", error);
      toast({
        variant: "destructive",
        title: "Error cargando historial",
        description: error.message
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadHistory();
  }, []);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    loadHistory(searchQuery);
  };

  if (history.length === 0 && !searchQuery && !loading) return null;

  return (
    <Card className="border-blue-900 bg-[#1a1f2e] mb-8">
      <CardHeader className="bg-blue-900/20 border-b border-blue-900/30">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center space-x-2">
              <ClipboardList className="h-5 w-5 text-blue-500" />
              <CardTitle className="text-blue-100">Eventos Liquidados Manualmente ({history.length})</CardTitle>
            </div>
            <p className="text-xs text-blue-300 mt-1">
              Historial de eventos que requirieron intervención manual.
            </p>
          </div>
          
          <div className="flex items-center space-x-2 w-full md:w-auto">
            <form onSubmit={handleSearch} className="flex w-full md:w-64 items-center space-x-2">
              <div className="relative w-full">
                <Search className="absolute left-2 top-2.5 h-4 w-4 text-gray-500" />
                <Input
                  placeholder="Buscar por ID Apuesta, Evento o Equipo..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-8 bg-gray-900 border-gray-700 text-white h-9 text-xs"
                />
              </div>
              <Button type="submit" size="sm" variant="secondary" className="h-9">
                Buscar
              </Button>
            </form>
            <Button 
              variant="ghost" 
              size="sm" 
              onClick={() => { setSearchQuery(''); loadHistory(''); }}
              disabled={loading}
              className="text-blue-400 hover:bg-blue-900/50 h-9 w-9 p-0"
              title="Recargar / Limpiar"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-gray-800 text-gray-400 uppercase">
              <tr>
                <th className="px-6 py-3">Evento</th>
                <th className="px-6 py-3">Resultado Asignado</th>
                <th className="px-6 py-3">Fecha Liquidación</th>
                <th className="px-6 py-3">Admin ID</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-700">
              {history.slice(0, visibleCount).map((action) => (
                <tr key={action.id} className="bg-[#1a1f2e] hover:bg-gray-800/50">
                  <td className="px-6 py-4 font-medium text-white">
                    {action.eventName}
                    <div className="text-[10px] text-gray-600 font-mono mt-1">ID: {action.eventId}</div>
                  </td>
                  <td className="px-6 py-4">
                    <Badge variant="outline" className={`
                      ${action.outcome === 'home' ? 'bg-green-900/30 text-green-400 border-green-800' : ''}
                      ${action.outcome === 'away' ? 'bg-blue-900/30 text-blue-400 border-blue-800' : ''}
                      ${action.outcome === 'draw' ? 'bg-gray-900/30 text-gray-400 border-gray-600' : ''}
                    `}>
                      {action.outcome === 'home' ? 'Gana Local' : 
                       action.outcome === 'away' ? 'Gana Visita' : 'Empate'}
                    </Badge>
                  </td>
                  <td className="px-6 py-4 text-gray-300">
                    {(() => {
                      if (!action.timestamp) return '-';
                      try {
                        const date = new Date(action.timestamp);
                        if (isNaN(date.getTime())) return 'Fecha inválida';
                        return format(date, 'dd MMM HH:mm', { locale: es });
                      } catch (e) {
                        return 'Error fecha';
                      }
                    })()}
                  </td>
                  <td className="px-6 py-4 text-xs text-gray-500 font-mono">
                    {action.adminId ? `${action.adminId.substring(0, 8)}...` : 'Unknown'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {visibleCount < history.length && (
            <div className="p-4 text-center border-t border-gray-700">
              <Button 
                variant="ghost" 
                className="text-blue-400 hover:text-blue-300 hover:bg-blue-900/20"
                onClick={() => setVisibleCount(prev => prev + 5)}
              >
                Ver 5 más ({history.length - visibleCount} restantes)
              </Button>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
};
