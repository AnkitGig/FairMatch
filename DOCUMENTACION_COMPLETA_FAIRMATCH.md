# 📚 FAIRMATCH - Documentación Técnica Unificada

Este documento consolida la información técnica, lógica de negocio y manual administrativo del proyecto Fairmatch (Exchange P2P Deportivo).

---

# PARTE 1: Documentación Técnica General

## 1. Introducción al Proyecto
Fairmatch es un **Exchange P2P de Apuestas Deportivas** (similar a Betfair). A diferencia de una casa de apuestas tradicional, aquí los usuarios apuestan unos contra otros.
- **Maker (Back):** Usuario que propone una apuesta a favor de un resultado.
- **Taker (Lay):** Usuario que acepta esa apuesta (jugando en contra).

El sistema gestiona el emparejamiento, la custodia de fondos (escrow) y la liquidación automática basada en resultados deportivos reales.

## 2. Stack Tecnológico

### Frontend
- **Framework:** React (Vite) + TypeScript.
- **UI Library:** Tailwind CSS + Shadcn/UI.
- **State Management:** React Context + Hooks personalizados.
- **Hosting:** Firebase Hosting.

### Backend (Serverless & Híbrido)
- **Runtime:** Node.js 20 (Google Cloud Functions Gen 2).
- **Base de Datos:** Google Cloud Firestore (NoSQL) - Fuente de Verdad.
- **Motor V3:** Redis (Memorystore) para trading de alta frecuencia, orderbook y matching en tiempo real.
- **Arquitectura:** Híbrida V2/V3.
    - **V2 (Legacy/Estándar):** Escritura directa en Firestore.
    - **V3 (Next-Gen):** Escritura prioritaria en Redis + Persistencia asíncrona a Firestore.
- **Autenticación:** Firebase Auth.

### Integraciones Externas
- **Odds API / TheRundown:** Proveedores de cuotas y resultados deportivos.
- **NowPayments:** Pasarela de pagos cripto (USDT).

## 3. Arquitectura de Carpetas

### `/functions` (Backend)
El corazón del sistema.
- `src/bets/`: Lógica de creación (`createBet` para V2, `placeBetRedis` para V3).
- `src/cron/`: Tareas programadas (cierre de mercados, sincronización de odds, resolución automática).
- `src/triggers/`: Reacciones a cambios en DB (ej: actualizar contadores cuando se crea una apuesta).
- `src/admin/`: Endpoints exclusivos para el panel de administración.
- `src/workers/`: **Infraestructura V3**.
    - `ledgerWorker`: Consume streams de Redis para persistir apuestas/matches en Firestore.
    - `balanceSyncer`: Asegura la consistencia eventual entre el balance de Redis y Firestore.

### `/src` (Frontend)
- `components/`: Componentes UI reutilizables.
- `pages/`: Vistas principales (Admin, MyBets, MarketLiquidity).
- `lib/`: Lógica de negocio del cliente (servicios de Firebase, cálculos de cuotas).

## 4. Modelo de Datos (Firestore)

### Colecciones Principales
1.  **`users`**: Perfiles, balances (`balance`, `frozenBalance`), rol (`admin`, `user`).
2.  **`events`**: Partidos deportivos. Contiene metadatos, estado (`pre`, `live`, `completed`) y scores.
3.  **`bets`**: Las órdenes de apuesta.
    - Estado: `open` (esperando), `matched` (aceptada 100%), `partial` (aceptada parcialmente).
4.  **`fills`**: **CRÍTICO**. Representa el contrato cerrado entre dos usuarios.
    - Vincula `makerBetId` con `takerBetId`.
    - Define el monto acordado y las ganancias potenciales.
5.  **`ledger`**: Libro contable de doble entrada. Cada movimiento de dinero genera un registro aquí para auditoría.

## 5. Seguridad y Reglas
- **Firestore Rules:** Estrictas. Los usuarios solo pueden leer/escribir sus propios datos.
- **Backend Validation:** Toda operación financiera ocurre en el backend (Cloud Functions) para evitar manipulación de saldo.
- **Idempotencia:** Uso de `idempotencyKeys` en transacciones críticas para evitar cobros dobles.

## 6. Ecosistema Dual (Real vs Virtual)
La plataforma opera dos "mundos" financieros paralelos y completamente aislados:
1.  **Modo Real (USDT):** Dinero real. Usa el campo `balanceMicro` en la base de datos. Las transacciones generan movimientos en blockchain (vía NowPayments).
2.  **Modo Virtual (vUSDT):** Dinero ficticio para pruebas y diversión. Usa el campo `virtualBalanceMicro`.
    *   **Regalo de Recarga Automática:** Si el balance virtual de un usuario cae por debajo de **5 vUSDT**, el sistema le otorga automáticamente un regalo de **1000 vUSDT** para que pueda seguir probando la plataforma.

*Nota:* El backend valida estrictamente que una apuesta `virtual` solo pueda ser aceptada por otro usuario con saldo `virtual`. Nunca se mezclan.

## 7. Especificaciones Técnicas de Bajo Nivel (Hardcore Specs)

### 🔴 Motor Redis V3 (La Capa "Ferrari")
Utilizado para el "Orderbook" en tiempo real, control de concurrencia y matching de alta velocidad.
*   **Estructura de Keys:** `orderbook:{eventId}:{marketType}` (ZSET de IDs de apuestas ordenados por cuota).
*   **Motor de Matching (Lua Scripts):** La lógica de emparejamiento se ejecuta directamente dentro de Redis mediante scripts Lua (`MATCH_BET_LUA_V3`). Esto garantiza **atomicidad absoluta** y velocidad de microsegundos.
*   **Persistencia Asíncrona (Streams):**
    1.  **Entrada:** Usuario llama a `placeBetRedis` (HTTP).
    2.  **Proceso:** Script Lua ejecuta lógica de match/place en RAM.
    3.  **Salida:** Resultado se escribe en Stream de Redis `matches:global`.
    4.  **Persistencia:** `ledgerWorker` consume el stream y escribe en Firestore (`bets`, `fills`, `ledger`) de forma asíncrona.
*   **Shadow Mode:** El tráfico V2 (`createBet`) dispara asíncronamente la lógica V3 para probar carga sin afectar la experiencia del usuario.

### 🔢 Ingeniería de Precisión (Micros)
Para evitar errores de punto flotante (ej: `0.1 + 0.2 = 0.300000004`), todos los montos monetarios se almacenan como **Enteros (Micros)**.
*   **Factor:** 1,000,000 (1 millón).
*   **Ejemplo:** $10.50 USDT se guarda como `10500000`.
*   **Conversión:** Solo se divide por 1M al momento de mostrar en el Frontend.

### ⚡ Sharded Counters (Contadores Distribuidos)
Firestore tiene un límite de ~1 escritura/segundo por documento. Para contadores globales (ej: "Total Apostado"), usamos **Sharding**.
*   **Escritura:** `shard_id = random(0, num_shards)`. Se incrementa `_counter_shards_/{shard_id}`.
*   **Lectura:** Se suman todos los fragmentos para obtener el total.

### 📒 Ledger (Contabilidad de Doble Entrada)
Cada movimiento financiero genera un registro inmutable en la colección `ledger`.
*   **Schema:** `{ debit: userId, credit: 'SYSTEM', amount: 1000, type: 'BET_PLACEMENT', refId: 'bet_123' }`.
*   **Integridad:** La suma de todos los débitos y créditos del sistema debe ser siempre 0.
*   **Principio de Conservación de Masa (Zero Sum):** El código está diseñado bajo el principio físico de que el dinero no se crea ni se destruye, solo se transfiere. `Total Ganado = Total Perdido`. Cualquier desviación dispara una alerta crítica en el `consistencySweeper`.

### 🔒 Webhooks y Seguridad (NowPayments)
*   **Validación:** Cada notificación de pago se verifica con firma HMAC-SHA512 (`x-nowpayments-sig`) usando la clave secreta `IPN_SECRET`.
*   **Anti-Replay:** Se verifica que el `payment_id` no haya sido procesado previamente.

## 8. Escalabilidad y Arquitectura de Alto Rendimiento
El sistema está diseñado para escalar a miles de usuarios concurrentes mediante:
- **Arquitectura Serverless (Cloud Functions Gen 2):** Escala automáticamente según la demanda.
- **Redis (Hot Data):** Gestiona la lógica de apuestas en tiempo real, eliminando el cuello de botella de escritura de Firestore (1 ops/seg).
- **Sharding (Contadores Distribuidos):** Divide la carga de contadores globales en múltiples fragmentos para evitar contención.
- **Matemática de Enteros (Micros):** Manejo preciso de fondos evitando errores de punto flotante.

## 9. Reglas de Mercado (Pre-Match & T-2)
Fairmatch opera bajo un modelo estricto de **Apuestas Pre-Partido**. No existe "Live Betting" (apuestas en vivo) para garantizar la equidad y simplificar la liquidación.

### 🛑 Regla T-2 (Cierre de Mercado)
Para evitar ventajas injustas (ej: apostar cuando el partido ya empezó o hay información privilegiada de último minuto), el sistema implementa un cierre forzoso:
*   **Regla:** Todos los mercados se cierran automáticamente **2 minutos antes** de la hora oficial de inicio (`startTime`).
*   **Efecto:**
    1.  No se pueden crear nuevas apuestas (`createBet` rechaza la petición).
    2.  No se pueden aceptar apuestas existentes (`acceptBet` rechaza la petición).
    3.  Las apuestas `open` que no fueron igualadas se cancelan automáticamente y el dinero se devuelve al Maker.

### ⚙️ Implementación Técnica
1.  **Validación en Tiempo Real:**
    *   En `createBet` y `acceptBet`, se verifica: `if (now > event.startTime - 2 minutes) throw Error("Market Closed")`.
2.  **Cron de Limpieza (`marketCloser`):**
    *   **Frecuencia:** Cada 1 minuto.
    *   **Lógica:** Busca eventos cuyo `startTime` esté a menos de 2 minutos.
    *   **Acción:** Marca el evento como `marketClosed: true` y ejecuta `cancelOpenBetsForEvent` para devolver fondos de apuestas no igualadas.

## 10. DevOps y Scripts de Automatización
El proyecto incluye una suite de scripts en PowerShell (`/scripts`) para facilitar el despliegue y mantenimiento:

| Script | Descripción |
| :--- | :--- |
| `0-bootstrap.ps1` | Inicializa un nuevo entorno en GCP/Firebase desde cero (APIs, Auth, DB). |
| `1-deploy.ps1` | Despliega reglas de seguridad, índices y Cloud Functions en orden correcto. |
| `2-seed.js` | Pobla la base de datos con usuarios de prueba y eventos simulados. |
| `3-rollout.md` | Guía paso a paso para un despliegue gradual en producción. |

---

# PARTE 2: Lógica Core y Ciclos de Vi (Arquitectura Híbrida)

El sistema opera actualmente en un **Modo Híbrido**, soportando flujos Legacy (V2) y Next-Gen (V3) simultáneamente.

### Flujo A: Motor V3 (Admin / Alto Rendimiento)
**Función:** `placeBetRedis` (Endpoint HTTP)
1.  **Petición:** Cliente envía payload de apuesta a `placeBetRedis`.
2.  **Ejecución Redis:**
    - Verifica saldo en Redis (`user:{uid}:balance`).
    - Ejecuta Script Lua (`MATCH_BET_LUA_V3`).
    - Actualiza ZSETs del Orderbook.
    - Emite evento a stream `matches:global`.
3.  **Respuesta:** Retorna `200 OK` con `betId` inmediatamente (latencia sub-milisegundo).
4.  **Persistencia Asíncrona:**
    - `ledgerWorker` toma el evento.
    - Crea documentos en Firestore (`bets/{id}`, `fills/{id}`).
    - Actualiza Ledger en Firestore.

### Flujo B: Motor V2 (Usuarios Estándar)
**Función:** `createBet` (Callable)
1.  **Validación:** Verifica saldo en Firestore.
2.  **Persistencia:** Escribe directamente en Firestore (`bets/{id}`).
3.  **Shadow Mode (Testing):**
    - Dispara una llamada "fire-and-forget" a `placeBetRedis` (V3).
    - Esto permite probar la carga y lógica de V3 con tráfico real de producción, sin afectar el resultado del usuario V2.

### Fase 2: Emparejamiento (Taker)
**Función:** `acceptBet` (V2) o `placeBetRedis` (V3)
- **V3:** El matching ocurre automáticamente dentro del script Lua si existe una orden cruzada.
- **V2:** El Taker selecciona una apuesta específica. El sistema verifica disponibilidad y crea un `fillr.
3.  **Generación del Fill:** Se crea un documento en la colección `fills`. Este es el "contrato" inmutable.
4.  **Manejo de Parciales:**
    - Si el Taker cubre *menos* del total: La apuesta original pasa a estado `partial` y se actualiza `remainingStake`.
    - Si cubre *todo*: La apuesta pasa a `matched`.

### Fase 3: Resolución (Oracle)
**Cron:** `updateLiveScores` y `syncEvents`
1.  El sistema consulta APIs externas (TheRundown/OddsAPI) cada X minutos.
2.  Si un evento termina, se actualiza su estado a `completed` y se guarda el `winner` (ej: "home", "away", "draw").

### Fase 4: Liquidación (Settlement)
**Worker:** `settlementWorkerV3` (en `functions/src/workers/`)
1.  Detecta eventos completados.
2.  Busca todos los `fills` asociados a ese evento.
3.  **Lógica de Ganador:**
    - Si Maker ganó: Recibe su apuesta + ganancia (del Taker).
    - Si Taker ganó: Recibe su apuesta + ganancia (del Maker).
4.  **Comisión (9%):** Se descuenta el **9%** sobre las **ganancias netas** (Profit) del ganador. No se cobra comisión sobre el monto apostado (Stake), solo sobre la utilidad.
    *   *Ejemplo:* Si ganas $100 de profit, recibes $91 y la plataforma retiene $9.
    *   *Destino:* Los fondos de comisión se mueven a una cuenta de tesorería (`TREASURY_USER_ID`) y se registran en el Ledger como `FEE_COLLECTION`.
5.  **Ledger:** Se escriben las transacciones de pago y comisión.
6.  **Descongelación:** Se liberan los fondos retenidos.

## 2. Funciones Críticas y Cron Jobs

### 🕒 Cron Jobs (Automatización)
Ubicación: `functions/src/cron/`

| Nombre | Frecuencia | Función |
| :--- | :--- | :--- |
| `marketCloser` | Cada 1 min | Cierra apuestas en eventos que ya empezaron (evita apuestas tardías). |
| `syncEvents` | Cada 15-60 min | Trae nuevos eventos y actualiza cuotas referenciales. |
| `updateLiveScores` | Cada 1-5 min | Actualiza marcadores en vivo y detecta finalización de partidos. |
| `consistencySweeper` | Diario | "Basurero" que busca inconsistencias matemáticas en balances. |
| `stuckEventSettler` | Cada hora | Intenta resolver eventos que quedaron "trabados" en estado de liquidación. |

### 🛡️ Sistema de Integridad (Audit)
Ubicación: `functions/src/admin/auditTool.ts`
El sistema cuenta con un auditor interno que puede ser invocado manualmente o por cron.
- **Verificación de Balance:** `Wallet Balance` vs `Sumatoria de Ledger`. Deben ser idénticos.
- **Verificación de Apuestas:** `Total Apostado` vs `Total en Fills` + `Total Abierto`.

## 3. Lógica de "Partial Fills" (Emparejamiento Parcial)
El sistema permite que una apuesta grande (ej: $1000) sea cubierta por múltiples usuarios pequeños (ej: 10 usuarios de $100).

**Algoritmo de "Bet Splitting" (División de Apuestas):**
Cuando un Taker cubre solo una parte de la apuesta Maker (ej: Maker ofrece $1000, Taker toma $100):
1.  **Reducción:** La apuesta original ("Padre") reduce su `remainingStake` (de $1000 a $900) y se mantiene en estado `open` en el mercado.
2.  **Clonación (Child Bet):** Se crea una **nueva apuesta** ("Hija") por el monto exacto emparejado ($100).
    *   Esta nueva apuesta nace inmediatamente con estado `matched`.
    *   Contiene metadatos de trazabilidad: `isSplit: true`, `parentId: {originalBetId}`.
3.  **Fill:** El contrato `fill` apunta a la apuesta "Hija".
4.  **Resultado:** El mercado sigue mostrando la apuesta original (ahora más pequeña) y el historial muestra la apuesta cerrada.
5.  **Visualización de Mercado:** El Frontend consulta la colección `bets` filtrando por `status: 'open'`. Gracias al splitting, siempre se muestra el remanente real disponible.

## 4. Manejo de Errores y "Hospital"
Si una liquidación falla (ej: error de red a mitad de proceso), la apuesta se envía a una colección especial o estado de "error".
- **Admin Hospital:** Herramienta en el panel para ver estas apuestas "enfermas" y reintentar su liquidación o cancelarlas manualmente devolviendo los fondos (Refund).

## 5. Sistemas Avanzados de Verificación y Pagos

### 🧠 Verificación de Resultados (Oracle System)
El sistema de liquidación automática (`UltimateResultVerifier`) depende **exclusivamente** de fuentes oficiales de datos deportivos para garantizar la máxima precisión y evitar errores de interpretación.

#### Detalles Técnicos de Integración (Odds API)
El sistema consume la API de `the-odds-api.com` mediante dos procesos cronometrados:

1.  **Sincronización de Eventos (`syncEventsFromOddsApi`)**
    *   **Frecuencia:** Cada **6 horas**.
    *   **Objetivo:** Descubrir nuevos partidos y actualizar cuotas iniciales.
    *   **Endpoints:**
        *   `GET /v4/sports`: Obtiene la lista de deportes activos.
        *   `GET /v4/sports/{sport_key}/odds`: Obtiene eventos y cuotas (`regions=eu,us`, `markets=h2h`).

2.  **Actualización de Marcadores (`updateLiveScores`)**
    *   **Frecuencia:** Cada **6 minutos**.
    *   **Objetivo:** Detectar finalización de partidos y obtener el score final.
    *   **Lógica:** Consulta eventos marcados como `live` o que debieron haber comenzado hace menos de 24h.
    *   **Endpoint:**
        *   `GET /v4/sports/{sport_key}/scores`: Obtiene marcadores y estado de finalización (`daysFrom=3`).

#### Jerarquía de Fuentes
1.  **Fuente Primaria (Odds API):** Es la única fuente autorizada para la liquidación automática. Si Odds API marca un evento como `completed` y proporciona los marcadores finales, el sistema procesa los pagos inmediatamente.
2.  **Respaldo (TheRundown):** Solo en casos excepcionales donde Odds API no actualice un evento tras 4 horas de finalizado, el sistema consulta a TheRundown API como mecanismo de desbloqueo.
3.  **Sin Intervención de IA:** Los módulos de Inteligencia Artificial (`AIConsistencyChecker`) y búsqueda web (`GoogleResultChecker`) están **completamente desactivados** en el flujo de producción. La liquidación es 100% determinista basada en APIs deportivas.
    *   *Roadmap:* Se proyecta integrar esta funcionalidad en el futuro exclusivamente como **herramienta de asistencia para el Admin**, brindando un resumen de contexto generado por IA antes de ejecutar una liquidación manual (Set Result), sin otorgarle permisos de escritura automática.

### 🛡️ Balance Guardian (Guardián de Consistencia)
Un trigger de seguridad (`balanceGuardian`) vigila la base de datos Firestore las 24h.
- **Función:** Si detecta que un saldo fue modificado manualmente en la base de datos (ej: por un admin en la consola de Firebase), **inmediatamente** fuerza una sincronización hacia Redis.
- **Objetivo:** Previene el problema de "Split Brain" donde la caché rápida (Redis) y la base de datos persistente (Firestore) tienen datos diferentes.

### 💸 Pasarela Crypto (NowPayments)
Integración completa para depósitos y retiros en USDT.
- **Depósitos:** Generación de address única por usuario -> Webhook de confirmación -> Acreditación automática de saldo.
- **Retiros:** Solicitud del usuario -> Aprobación de Admin -> Ejecución de pago en blockchain.

---

# PARTE 3: Manual del Panel de Administración

Este apartado explica las capacidades del Panel de Administración (`/admin`), diseñado para el control total operativo y financiero de la plataforma.

## 1. Acceso y Seguridad
- **Ruta:** `/admin`
- **Requisito:** El usuario debe tener el claim `admin: true` en su token de Firebase Auth.
- **Protección:** Todas las acciones administrativas están protegidas en el backend. Intentar llamar a una API de admin sin permisos resultará en un error 403.

## 2. Dashboard Principal (Vista General)
El "Cockpit" del negocio. Muestra métricas en tiempo real calculadas desde Firestore y el Ledger.

### Métricas Clave
- **GGR (Gross Gaming Revenue):** Total apostado - Total pagado.
- **NGR (Net Gaming Revenue):** GGR - Bonos/Costos (Ganancia real neta).
- **Comisiones Totales:** Ingresos acumulados por fees de la plataforma.
- **Usuarios Activos:** Usuarios con al menos una apuesta en las últimas 24h.
- **Exposición Actual:** Dinero total "en juego" (riesgo sistémico).

## 3. Gestión de Usuarios (`/admin/users`)
Control total sobre la base de usuarios.

### Funciones:
- **Buscar Usuario:** Por Email o UID.
- **Ver Perfil Financiero:**
    - `Available Balance`: Saldo libre.
    - `Frozen Balance`: Saldo retenido en apuestas activas.
    - `Total Exposure`: Riesgo total.
- **Acciones:**
    - **Ban/Unban:** Bloquear acceso al sistema.
    - **Manual Top-up (Crédito):** Inyectar saldo manualmente (para pruebas o correcciones). Genera una entrada en el Ledger tipo `ADMIN_ADJUSTMENT`.
    - **Manual Debit (Débito):** Retirar saldo (ej: corrección de error, retiro manual).

## 4. Gestión de Mercado (`/admin/market`)
Control sobre los eventos deportivos.

### Funciones:
- **Force Close:** Cerrar manualmente las apuestas de un evento (ej: si el partido se suspendió o hubo un error en la hora de inicio).
- **Void Event:** Anular un evento completo.
    - **Efecto:** Todas las apuestas (`open`, `matched`) se cancelan.
    - **Refund:** El dinero regresa automáticamente a los balances de todos los usuarios involucrados.
- **Set Result:** Forzar el resultado de un partido manualmente si la API falla o da un dato erróneo.
- **Cleanup Zombie Events:** Herramienta de mantenimiento para eliminar eventos antiguos que quedaron en estados inconsistentes sin apuestas activas.

## 5. Herramientas de Riesgo y Auditoría (`/admin/risk`)

### 🏥 El "Hospital" de Apuestas
Aquí aparecen las apuestas que fallaron durante un proceso automático (ej: error de liquidación).
- **Acciones:**
    - `Retry`: Reintentar la lógica de liquidación.
    - `Force Refund`: Devolver el dinero a las partes y cancelar el contrato.

### 🕵️ Auditoría Nuclear
Herramienta potente que escanea toda la base de datos.
- **Botón "Run Full Audit":** Ejecuta el script `auditTool`.
- **Reporte:** Genera un informe detallando:
    - Usuarios con balance negativo (Alerta Roja).
    - Discrepancias entre Ledger y Balance real.
    - Apuestas "Zombies" (sin resolver después de mucho tiempo).

## 6. Tesorería (`/admin/treasury`)
Gestión de las ganancias de la casa.
- **Wallet de Comisiones:** Muestra cuánto dinero ha acumulado la plataforma en comisiones.
- **Withdraw Fees:** Función para mover dinero de la wallet de comisiones a una wallet externa (simulado o vía API de pagos).

## 7. Configuración del Sistema
- **Toggle Maintenance Mode:** Pone toda la app en modo mantenimiento (nadie puede apostar).
- **Fee Configuration:** Ajustar el % de comisión global (ej: cambiar de 5% a 3%).
- **Toggle AI Verification:** Activa/Desactiva la verificación de resultados mediante Inteligencia Artificial (Gemini/GPT) para doble confirmación antes de liquidar.
- **Reset Project (Danger Zone):** Herramienta de desarrollo para "resetear" el proyecto. Borra todas las apuestas y reinicia saldos (útil para demos o staging).

## 8. Roadmap: Sistema de Alertas Inteligentes (Futuro)
Para mejorar la capacidad de respuesta ante fallos de autoliquidación, se implementará un sistema de notificaciones proactivas:
1.  **Alertas Multicanal:** Envío de avisos vía **Email y WhatsApp** al administrador cada vez que un evento entre en estado `MANUAL_CHECK` (no pudo ser liquidado automáticamente).
2.  **Flujo de Trabajo:**
    *   El admin recibe la alerta: *"Atención: El evento Boca vs River requiere revisión manual"*.
    *   Ingresa al panel y visualiza el evento en conflicto.
    *   **Asistencia IA:** En la misma pantalla, se mostrará el reporte generado por los agentes de IA (ver sección 5.3) con el resultado probable encontrado en la web, facilitando la decisión de `Set Result`.

## Guía para el Programador Evaluador
Si estás evaluando este proyecto, te recomendamos seguir este flujo en el Admin Panel:
1.  Crea un usuario nuevo y dale rol de Admin (vía script o base de datos).
2.  Entra a `/admin`.
3.  Ve a **Users**, búscate a ti mismo y hazte un **Top-up** de $1000.
4.  Ve a la app normal, crea una apuesta.
5.  Vuelve al Admin, sección **Risk/Audit**, y verás cómo cambian tus métricas de exposición.
6.  Prueba **Void Event** en el evento donde apostaste y verifica que tu saldo vuelva.
