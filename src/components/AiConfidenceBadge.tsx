import React, { useState } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { getAuth } from 'firebase/auth';

// Definimos la estructura de los datos que guardó la Patrulla
export interface AiVerificationData {
  winner: 'home' | 'away' | 'draw' | 'uncertain';
  confidence: number;
  reasoning: string;
  lastChecked: any; // Firestore Timestamp
  googleSourcesFound: number;
}

export const AiConfidenceBadge = ({ data, eventId }: { data?: AiVerificationData, eventId?: string }) => {
  const { t } = useLanguage();
  const [loading, setLoading] = useState(false);

  const handleManualCheck = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!eventId || loading) return;

    setLoading(true);
    try {
      const auth = getAuth();
      const user = auth.currentUser;
      
      if (!user) {
        console.error("User not logged in");
        setLoading(false);
        return;
      }

      const token = await user.getIdToken();
      const functions = getFunctions();
      const triggerAiCheck = httpsCallable(functions, 'triggerAiCheck');
      
      // Pasamos el token explícitamente para satisfacer la autenticación robusta del backend
      await triggerAiCheck({ token });
      console.log('AI Check triggered manually');
    } catch (error) {
      console.error("Error triggering AI check:", error);
    } finally {
      setLoading(false);
    }
  };

  // Helper para tiempo relativo
  const getTimeAgo = (timestamp: any) => {
    if (!timestamp) return '';
    // Manejar tanto Timestamp de Firestore como Date de JS
    const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
    const diff = Math.floor((new Date().getTime() - date.getTime()) / 60000);
    
    if (isNaN(diff)) return '';
    if (diff < 1) return t('ai.justNow');
    if (diff < 60) return `${diff} ${t('ai.min')}`;
    const hours = Math.floor(diff / 60);
    return `${hours}${t('ai.h')} ${diff % 60}${t('ai.m')}`;
  };

  // 1. Si no hay datos aún (la patrulla no ha pasado)
  if (!data) {
    return (
      <button 
        onClick={handleManualCheck}
        disabled={loading}
        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-800 border border-gray-200 hover:bg-gray-200 transition-colors ${loading ? 'opacity-50 cursor-wait' : 'cursor-pointer'}`}
      >
        {loading ? '🔄 Checking...' : `⏳ ${t('ai.waiting')}`}
      </button>
    );
  }

  // 2. Lógica de Colores (Semáforo)
  let colorClass = "bg-gray-100 text-gray-800 border-gray-200"; // Default
  
  if (data.confidence >= 0.9) {
    colorClass = "bg-green-100 text-green-800 border-green-200";
  } else if (data.confidence >= 0.7) {
    colorClass = "bg-yellow-100 text-yellow-800 border-yellow-200";
  } else {
    colorClass = "bg-red-100 text-red-800 border-red-200";
  }

  // 3. Formatear porcentaje
  const percent = (data.confidence * 100).toFixed(0) + "%";
  
  // 4. Traducir ganador
  const winnerText = data.winner === 'home' ? t('ai.home') 
                   : data.winner === 'away' ? t('ai.away') 
                   : data.winner === 'draw' ? t('ai.draw') 
                   : t('ai.uncertain');

  return (
    <div className="flex flex-col items-start gap-1">
      {/* BADGE PRINCIPAL */}
      <button 
        onClick={handleManualCheck}
        disabled={loading}
        className={`group relative inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border ${colorClass} hover:opacity-80 transition-opacity ${loading ? 'opacity-50 cursor-wait' : 'cursor-pointer'}`}
      >
        <span className={`mr-1 ${loading ? 'animate-spin' : ''}`}>{loading ? '🔄' : '🤖'}</span>
        {loading ? 'Checking...' : `${winnerText} (${percent})`}
        
        {/* TOOLTIP (Aparece al pasar el mouse) */}
        {!loading && (
          <div className="absolute bottom-full left-0 mb-2 hidden group-hover:block w-64 p-3 bg-gray-900 text-white text-xs rounded-md shadow-xl z-50 border border-gray-700 text-left">
            <p className="font-bold mb-1 text-gray-300">{t('ai.reasoning')}</p>
            <p className="mb-2 leading-relaxed">{data.reasoning}</p>
            <div className="mt-2 pt-2 border-t border-gray-700 text-gray-400 flex justify-between text-[10px]">
              <span>{t('ai.sources')} {data.googleSourcesFound}</span>
              <span>{t('ai.ago')} {getTimeAgo(data.lastChecked)}</span>
            </div>
            {/* Flechita del tooltip */}
            <div className="absolute top-full left-4 -mt-1 border-4 border-transparent border-t-gray-900"></div>
          </div>
        )}
      </button>
    </div>
  );
};
