import React, { useEffect, useState } from 'react';
import { collection, getDocs, query, orderBy } from 'firebase/firestore';
import { db } from '../../lib/firebase'; // Asegúrate de que apunte a tu config

interface Sport {
  key: string;       // El dato TÉCNICO: 'soccer_argentina_primera_division'
  title: string;     // El dato VISIBLE: 'Liga Profesional Argentina'
  group: string;     // La CATEGORÍA: 'Soccer'
}

interface Props {
  value: string;     // El valor seleccionado (la key)
  onChange: (key: string, title: string, group: string) => void; 
}

export const SportSelector = ({ value, onChange }: Props) => {
  const [sports, setSports] = useState<Sport[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const loadCatalog = async () => {
      try {
        // Consultamos la colección maestra OFICIAL
        const q = query(
          collection(db, 'metadata_sports'),
          orderBy('group', 'asc'), // Agrupar por deporte (Fútbol, Basket...)
          orderBy('title', 'asc')  // Ordenar alfabéticamente
        );
        
        const snapshot = await getDocs(q);
        const data = snapshot.docs.map(doc => doc.data() as Sport);
        setSports(data);
      } catch (error) {
        console.error("Error cargando catálogo:", error);
      } finally {
        setLoading(false);
      }
    };

    loadCatalog();
  }, []);

  if (loading) return <div className="text-sm text-gray-500">Cargando ligas oficiales...</div>;

  // Extraemos los grupos únicos (Soccer, Basketball, etc.)
  const groups = Array.from(new Set(sports.map(s => s.group)));

  return (
    <div className="w-full">
      <label className="block text-sm font-medium text-gray-700 mb-1">
        Liga / Torneo Oficial *
      </label>
      <select
        value={value}
        onChange={(e) => {
          const selectedKey = e.target.value;
          // Buscamos el objeto completo para tener el título bonito también
          const sportObj = sports.find(s => s.key === selectedKey);
          
          if (sportObj) {
            // AQUÍ OCURRE LA MAGIA:
            // Devolvemos al padre los 3 datos: La Llave (para la API), el Título (para ver) y el Grupo.
            onChange(sportObj.key, sportObj.title, sportObj.group);
          }
        }}
        className="block w-full rounded-md border-gray-300 shadow-sm focus:border-indigo-500 focus:ring-indigo-500 sm:text-sm p-2 border"
      >
        <option value="">-- Selecciona una competición --</option>
        
        {groups.map(group => (
          <optgroup key={group} label={translateGroup(group)}> 
            {sports
              .filter(s => s.group === group)
              .map(sport => (
                <option key={sport.key} value={sport.key}>
                  {sport.title} {/* El usuario ve esto: "Premier League" */}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
      <p className="mt-1 text-xs text-gray-500">
        💡 Selecciona de la lista oficial para garantizar la liquidación automática.
      </p>
    </div>
  );
};

// Pequeña función para traducir los grupos si quieres que se vea en español
function translateGroup(group: string) {
  if (group === 'Soccer') return '⚽ Fútbol';
  if (group === 'Basketball') return '🏀 Baloncesto';
  if (group === 'American Football') return '🏈 Fútbol Americano';
  if (group === 'Baseball') return '⚾ Béisbol';
  if (group === 'Ice Hockey') return '🏒 Hockey';
  if (group.includes('MMA')) return '🥊 Artes Marciales (UFC)';
  return group;
}
