import * as admin from 'firebase-admin';
import { redis } from '../redis/client';
import { logger } from 'firebase-functions';

const db = admin.firestore();

export class BalanceService {
    
    /**
     * Obtiene el saldo actual (Hot Balance) desde Redis.
     * Si no existe en Redis, lo carga desde Firestore (Cold Start).
     */
    static async getBalance(uid: string, mode: 'real' | 'virtual' = 'real'): Promise<number> {
        const key = `user:${uid}:balance:${mode}`;
        
        // 1. Intentar leer de Redis
        const cached = await redis.get(key);
        logger.info(`BalanceService.getBalance: ${key} -> ${cached}`); // DEBUG LOG
        if (cached !== null) {
            return parseInt(cached, 10);
        }

        // 2. Si no está en Redis, cargar de Firestore
        return await this.loadFromFirestore(uid, mode);
    }

    /**
     * Carga el saldo desde Firestore y lo establece en Redis.
     * Soporta campos legacy (balance/virtual_balance) si los Micro no existen.
     */
    private static async loadFromFirestore(uid: string, mode: 'real' | 'virtual'): Promise<number> {
        const userDoc = await db.collection('users').doc(uid).get();
        
        // AUTO-PROVISIONING FOR LOAD TESTING
        if (!userDoc.exists) {
            if (uid.startsWith('load_tester')) {
                logger.warn(`BalanceService: Auto-provisioning test user ${uid}`);
                const newUser = {
                    email: `${uid}@test.com`,
                    role: 'user',
                    balanceMicro: 0,
                    virtualBalanceMicro: 1_000_000_000, // 1000 vUSDT
                    createdAt: admin.firestore.FieldValue.serverTimestamp(),
                    username: uid
                };
                await db.collection('users').doc(uid).set(newUser);
                
                // Return immediately for virtual mode
                if (mode === 'virtual') {
                    const key = `user:${uid}:balance:${mode}`;
                    await redis.set(key, '1000000000');
                    return 1_000_000_000;
                }
                // Continue for real mode (0)
            } else {
                throw new Error(`User ${uid} not found`);
            }
        }

        const data = userDoc.exists ? userDoc.data()! : { virtualBalanceMicro: 1000000000 }; // Fallback if we just created it but read failed (unlikely)
        let balanceMicro = 0;

        if (mode === 'real') {
            if (typeof data.balanceMicro === 'number') {
                balanceMicro = data.balanceMicro;
            } else if (typeof data.balance === 'number') {
                balanceMicro = Math.round(data.balance * 1_000_000);
            } else if (typeof data.main_balance === 'number') {
                balanceMicro = Math.round(data.main_balance * 1_000_000);
            }
        } else {
            if (typeof data.virtualBalanceMicro === 'number') {
                balanceMicro = data.virtualBalanceMicro;
            } else if (typeof data.virtual_balance === 'number') {
                balanceMicro = Math.round(data.virtual_balance * 1_000_000);
            }
        }

        const key = `user:${uid}:balance:${mode}`;
        await redis.set(key, balanceMicro.toString());
        
        logger.info(`BalanceService: Loaded ${mode} balance for ${uid} from Firestore: ${balanceMicro} (Source: Firestore)`);
        return balanceMicro;
    }

    /**
     * Reserva (descuenta) saldo en Redis de forma atómica.
     * Lanza error si el saldo es insuficiente.
     * Marca al usuario como "dirty" para sincronización futura.
     * Persiste el requestId para reconciliación (Sweeper).
     */
    static async reserve(uid: string, amountMicro: number, mode: 'real' | 'virtual' = 'real', requestId?: string, collection: string = 'bets'): Promise<number> {
        // Ensure integer and positive
        amountMicro = Math.floor(amountMicro);
        if (amountMicro <= 0) {
             throw new Error(`Invalid amount for reserve: ${amountMicro}`);
        }

        const key = `user:${uid}:balance:${mode}`;
        
        // Asegurar que el saldo existe en Redis antes de operar
        // (Podríamos optimizar esto con un script Lua para hacerlo en un solo paso)
        const exists = await redis.exists(key);
        if (!exists) {
            await this.loadFromFirestore(uid, mode);
        }

        // Script Lua para verificar y descontar atómicamente
        // KEYS[1] = balanceKey
        // ARGV[1] = amount
        const luaScript = `
            local current = tonumber(redis.call('get', KEYS[1]) or 0)
            local amount = tonumber(ARGV[1])
            
            if current < amount then
                return -1 -- Insufficient funds
            end
            
            return redis.call('decrby', KEYS[1], ARGV[1])
        `;

        try {
            logger.info(`BalanceService.reserve: Executing Lua for ${key} amount ${amountMicro}`); // DEBUG LOG
            const result = await redis.eval(luaScript, 1, key, Math.floor(amountMicro).toString());
            logger.info(`BalanceService.reserve: Lua Result for ${key}: ${result}`); // DEBUG LOG
            
            if (result === -1) {
                throw new Error(`Insufficient ${mode} balance for user ${uid}`);
            }

            // Marcar para sincronización (Lazy Sync)
            // Usamos un Set de Redis para saber qué usuarios han cambiado
            await redis.sadd('sync:users:balance', uid);

            // NEW: Persist Reservation in Redis for Sweeper
            if (requestId) {
                const reservationKey = `reservation:${requestId}`;
                await redis.hset(reservationKey, {
                    uid,
                    amountMicro: amountMicro.toString(),
                    mode,
                    timestamp: Date.now().toString(),
                    status: 'pending',
                    collection // Store collection for Sweeper
                });
                // TTL de seguridad (24h)
                await redis.expire(reservationKey, 86400);
            }

            return result as number; // Nuevo saldo
        } catch (err: any) {
            logger.error('BalanceService.reserve ERROR', { uid, amountMicro, mode, error: err.message });
            throw err;
        }
    }

    /**
     * Añade (reembolsa o paga) saldo en Redis.
     * Soporta idempotencia opcional para evitar dobles pagos.
     */
    static async add(uid: string, amountMicro: number, mode: 'real' | 'virtual' = 'real', idempotencyKey?: string): Promise<number> {
        const key = `user:${uid}:balance:${mode}`;
        
        if (idempotencyKey) {
            const idemKey = `idempotency:balance:${idempotencyKey}`;
            // SET NX: Only set if not exists. Returns 'OK' if set, null if not.
            // ioredis signature: set(key, value, 'EX', seconds, 'NX')
            const processed = await redis.set(idemKey, '1', 'EX', 86400, 'NX'); 
            if (!processed) {
                logger.info(`BalanceService.add: Idempotency hit for ${idempotencyKey}`);
                // Return current balance without incrementing
                const current = await redis.get(key);
                return current ? parseInt(current, 10) : 0;
            }
        }
        
        // Asegurar que existe (para no incrementar sobre vacío si queremos consistencia estricta)
        // Aunque Redis incrementaría desde 0, preferimos cargar el estado real primero.
        const exists = await redis.exists(key);
        if (!exists) {
            await this.loadFromFirestore(uid, mode);
        }

        const newBalance = await redis.incrby(key, amountMicro);
        
        // Marcar para sincronización
        await redis.sadd('sync:users:balance', uid);

        return newBalance;
    }
}
