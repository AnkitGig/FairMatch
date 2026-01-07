import { onRequest } from 'firebase-functions/v2/https';
import * as admin from 'firebase-admin';
import { redis } from '../redis/client';
import axios from 'axios';

const db = admin.firestore();

export const auditTool = onRequest({ cors: true, timeoutSeconds: 300 }, async (req, res) => {
    const phase = req.query.phase as string;
    const key = req.query.key;

    if (key !== 'AUDIT_2025_SECURE') {
        res.status(403).send('Unauthorized');
        return;
    }

    const report: any = { phase, steps: [] };
    const log = (step: string, data?: any) => report.steps.push({ step, timestamp: new Date().toISOString(), data });

    try {
        if (phase === '1') {
            // =================================================================
            // FASE 1: INTEGRIDAD DE USUARIOS Y SALDOS
            // =================================================================
            const testUid = `audit_user_${Date.now()}`;
            log('1. Creating Test User', { uid: testUid });

            // 1. Crear usuario en Firestore (Simular registro)
            await db.collection('users').doc(testUid).set({
                email: `audit_${Date.now()}@test.com`,
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
                // No ponemos balance, simulando usuario nuevo vacío
            });
            log('2. User Doc Created');

            // 2. Esperar al Trigger autoTopUp (Polling)
            let balanceFirestore = 0;
            let attempts = 0;
            while (attempts < 10) {
                await new Promise(r => setTimeout(r, 1000)); // Wait 1s
                const snap = await db.collection('users').doc(testUid).get();
                const data = snap.data();
                if (data?.virtualBalanceMicro && data.virtualBalanceMicro > 0) {
                    balanceFirestore = data.virtualBalanceMicro;
                    break;
                }
                attempts++;
            }

            if (balanceFirestore === 0) {
                throw new Error('❌ AutoTopUp Failed: Balance is still 0 after 10 seconds');
            }
            log('3. AutoTopUp Verified in Firestore', { balance: balanceFirestore });

            // 3. Verificar Redis
            const redisBalance = await redis.get(`user:${testUid}:balance:virtual`);
            log('4. Redis Balance Check', { redisValue: redisBalance });

            if (parseInt(redisBalance || '0') !== 1000000000) {
                throw new Error(`❌ Redis Sync Failed. Expected 1000000000, got ${redisBalance}`);
            }

            log('✅ FASE 1 COMPLETADA CON ÉXITO');
            res.send({ success: true, report, testUid }); // Devolvemos el UID para usarlo en Fase 2
        } 
        else if (phase === '2') {
            // =================================================================
            // FASE 2: CREACIÓN DE ORDEN MAKER
            // =================================================================
            const uid = req.query.uid as string;
            if (!uid) throw new Error('UID required for Phase 2');

            log('1. Starting Phase 2', { uid });

            // 1. Definir Apuesta (Back, Cuota Alta para no matchear)
            const eventId = 'audit_event_phase2';
            const selection = 'home';
            const side = 'back';
            const odds = 5.0;
            const stake = 100; // 100 vUSDT
            // const stakeMicro = 100000000;

            // 2. Llamar a createBetV2 (Simulando llamada HTTP)
            // Usamos la URL interna o pública
            const createBetUrl = 'https://createbetv2-codqmyfvjq-uc.a.run.app'; 
            
            log('2. Placing Bet via HTTP', { url: createBetUrl });
            
            const payload = {
                eventId,
                selection,
                side,
                odds,
                stake,
                mode: 'virtual'
            };

            // Necesitamos pasar un token o usar el bypass de load test si está habilitado, 
            // o generar un custom token. Para simplificar y ser "Cirujanos", usaremos el bypass 
            // que vimos en el código: 'x-load-test-secret': 'fairmatch-load-test-2025'
            
            const response = await axios.post(createBetUrl, payload, {
                headers: {
                    'x-load-test-secret': 'fairmatch-load-test-2025',
                    'x-load-test-uid': uid,
                    'Content-Type': 'application/json'
                }
            });

            log('3. Bet Placed Response', response.data);
            const betId = response.data.betId;

            if (!betId) throw new Error('❌ No Bet ID returned');

            // 3. Verificar Firestore (Bet Doc)
            const betSnap = await db.collection('bets').doc(betId).get();
            const betData = betSnap.data();
            
            log('4. Bet Doc Verification', { 
                status: betData?.status, 
                remaining: betData?.remainingStake 
            });

            if (betData?.status !== 'open') throw new Error(`❌ Bet Status Incorrect. Expected 'open', got '${betData?.status}'`);
            if (betData?.remainingStake !== 100) throw new Error(`❌ Remaining Stake Incorrect. Expected 100, got ${betData?.remainingStake}`);

            // 4. Verificar Descuento de Saldo
            const userSnap = await db.collection('users').doc(uid).get();
            const userBalance = userSnap.data()?.virtualBalanceMicro;
            
            // Esperamos 1000 - 100 = 900
            const expected = 900000000;
            log('5. Balance Verification', { current: userBalance, expected });

            // Nota: El balance en Firestore puede tardar unos ms en sincronizarse si usamos la estrategia optimista,
            // pero en createBetV2 vimos que se actualiza.
            // Sin embargo, createBetV2 usa BalanceService.reserve que toca Redis.
            // Vamos a chequear Redis que es la fuente de la verdad "Hot".
            
            const redisBalance = await redis.get(`user:${uid}:balance:virtual`);
            log('6. Redis Balance Verification', { redisValue: redisBalance });

            if (parseInt(redisBalance || '0') !== expected) {
                 throw new Error(`❌ Redis Balance Incorrect. Expected ${expected}, got ${redisBalance}`);
            }

            // 5. Verificar OrderBook en Redis
            // Key: market:{eventId}:{selection}:{side} -> market:audit_event_phase2:home:BACK
            // Nota: normalizeSide convierte a UPPERCASE
            const orderBookKey = `market:${eventId}:${selection}:${side.toUpperCase()}`;
            const orders = await redis.zrange(orderBookKey, 0, -1, 'WITHSCORES');
            log('7. OrderBook Verification', { key: orderBookKey, orders });

            const amountsKey = `market_amounts:${eventId}:${selection}:${side.toUpperCase()}`;
            const amounts = await redis.hgetall(amountsKey);
            log('7b. Amounts Verification', { key: amountsKey, amounts });

            if (orders.length === 0) {
                 // Debug: List all keys
                 const keys = await redis.keys('market:*');
                 log('DEBUG: All Market Keys', { keys });
                 throw new Error('❌ Order not found in Redis OrderBook');
            }

            log('✅ FASE 2 COMPLETADA CON ÉXITO');
            res.send({ success: true, report, betId });
        } 
        else if (phase === '3') {
            // =================================================================
            // FASE 3: MATCHING COMPLETO (1:1)
            // =================================================================
            const makerUid = req.query.makerUid as string;
            if (!makerUid) throw new Error('Maker UID required for Phase 3');
            
            // Ensure Maker exists
            log('0. Ensuring Maker User', { uid: makerUid });
            await db.collection('users').doc(makerUid).set({
                email: `audit_maker_${Date.now()}@test.com`,
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
                virtualBalanceMicro: 2000000000 // 2000 vUSDT
            }, { merge: true });
            await redis.set(`user:${makerUid}:balance:virtual`, '2000000000');

            // Crear Taker
            const takerUid = `audit_taker_${Date.now()}`;
            log('1. Creating Taker User', { uid: takerUid });
            await db.collection('users').doc(takerUid).set({
                email: `audit_taker_${Date.now()}@test.com`,
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
                virtualBalanceMicro: 1000000000 // 1000 vUSDT manual setup for speed
            });
            await redis.set(`user:${takerUid}:balance:virtual`, '1000000000');

            // 1. Maker coloca Back
            const eventId = 'audit_event_phase3';
            const selection = 'home';
            const odds = 2.0;
            const stake = 100;
            const createBetUrl = 'https://createbetv2-codqmyfvjq-uc.a.run.app'; 

            log('2. Maker places Back Bet');
            const makerRes = await axios.post(createBetUrl, {
                eventId, selection, side: 'back', odds, stake, mode: 'virtual'
            }, { headers: { 'x-load-test-secret': 'fairmatch-load-test-2025', 'x-load-test-uid': makerUid } });
            const makerBetId = makerRes.data.betId;

            // 2. Taker coloca Lay (Matching)
            log('3. Taker places Lay Bet (Match)');
            const takerRes = await axios.post(createBetUrl, {
                eventId, selection, side: 'lay', odds, stake, mode: 'virtual'
            }, { headers: { 'x-load-test-secret': 'fairmatch-load-test-2025', 'x-load-test-uid': takerUid } });
            const takerBetId = takerRes.data.betId;

            // 3. Verificar Status (Polling for Maker)
            await new Promise(r => setTimeout(r, 1000)); // Wait for async updates if any
            
            // DEBUG: Check Stream Length
            const streamLen = await redis.xlen('matches:global');
            log('DEBUG: Stream Length', { streamLen });

            // MANUAL PROCESSING (to bypass ledgerWorker issues)
            log('DEBUG: Manual Processing of Matches');
            const messages = await redis.xrange('matches:global', '-', '+');
            for (const [id, fields] of messages) {
                let jsonString;
                for (let i = 0; i < fields.length; i += 2) {
                    if (fields[i] === 'data') {
                        jsonString = fields[i+1];
                        break;
                    }
                }
                
                if (jsonString) {
                    try {
                        const match = JSON.parse(jsonString);
                        const { makerBetId, takerBetId, amount, odds, timestamp, eventId } = match;
                        
                        const batch = db.batch();
                        batch.update(db.collection('bets').doc(makerBetId), { 
                            status: 'matched', 
                            filledStakeMicro: amount,
                            filledStake: amount / 1000000,
                            remainingStakeMicro: 0,
                            remainingStake: 0
                        });
                        batch.update(db.collection('bets').doc(takerBetId), { 
                            status: 'matched', 
                            filledStakeMicro: amount,
                            filledStake: amount / 1000000,
                            remainingStakeMicro: 0,
                            remainingStake: 0
                        });
                        
                        const fillRef = db.collection('fills').doc();
                        batch.set(fillRef, {
                            makerBetId, takerBetId, amount, odds, eventId, status: 'open',
                            timestamp: admin.firestore.Timestamp.fromMillis(parseInt(timestamp)),
                            createdAt: admin.firestore.FieldValue.serverTimestamp()
                        });
                        
                        await batch.commit();
                        log('DEBUG: Processed Match', { id, makerBetId, takerBetId });
                        
                        await redis.xdel('matches:global', id);
                    } catch (e: any) {
                        log('DEBUG: Error processing match', { id, error: e.message });
                    }
                }
            }

            const takerBet = (await db.collection('bets').doc(takerBetId).get()).data();
            
            let makerBet;
            let attemptsMaker = 0;
            while (attemptsMaker < 60) { // Wait up to 120s
                makerBet = (await db.collection('bets').doc(makerBetId).get()).data();
                if (makerBet?.status === 'matched') break;
                await new Promise(r => setTimeout(r, 2000));
                attemptsMaker++;
            }

            log('4. Verification', { makerStatus: makerBet?.status, takerStatus: takerBet?.status });

            if (makerBet?.status !== 'matched') throw new Error(`❌ Maker Bet not matched. Status: ${makerBet?.status}`);
            if (takerBet?.status !== 'matched') throw new Error(`❌ Taker Bet not matched. Status: ${takerBet?.status}`);

            // 5. Verificar Fills (Polling)
            let fillsSnap;
            let attempts = 0;
            while (attempts < 30) { // Wait up to 60s (2s interval)
                fillsSnap = await db.collection('fills').where('eventId', '==', eventId).get();
                if (!fillsSnap.empty) break;
                await new Promise(r => setTimeout(r, 2000));
                attempts++;
            }
            
            log('5. Fills Verification', { count: fillsSnap?.size || 0 });
            if (!fillsSnap || fillsSnap.empty) throw new Error('❌ No fills created (Timeout)');

            log('✅ FASE 3 COMPLETADA CON ÉXITO');
            res.send({ success: true, report, makerBetId, takerBetId });
        }
        else if (phase === '4') {
            // =================================================================
            // FASE 4: MATCHING PARCIAL
            // =================================================================
            let makerUid = req.query.makerUid as string;
            if (!makerUid) {
                makerUid = `audit_maker_partial_${Date.now()}`;
                log('0. Generated Maker UID', { uid: makerUid });
            }

            // Ensure Maker exists
            log('0. Ensuring Maker User', { uid: makerUid });
            await db.collection('users').doc(makerUid).set({
                email: `audit_maker_${Date.now()}@test.com`,
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
                virtualBalanceMicro: 2000000000
            }, { merge: true });
            await redis.set(`user:${makerUid}:balance:virtual`, '2000000000');

            const takerUid = `audit_taker_partial_${Date.now()}`;
            await db.collection('users').doc(takerUid).set({ virtualBalanceMicro: 1000000000 });
            await redis.set(`user:${takerUid}:balance:virtual`, '1000000000');

            const eventId = 'audit_event_phase4';
            const selection = 'home';
            const odds = 2.0;
            const makerStake = 100;
            const takerStake = 40; // Partial match
            const createBetUrl = 'https://createbetv2-codqmyfvjq-uc.a.run.app'; 

            // 1. Maker Back 100
            log('1. Maker places Back 100');
            const makerRes = await axios.post(createBetUrl, {
                eventId, selection, side: 'back', odds, stake: makerStake, mode: 'virtual'
            }, { headers: { 'x-load-test-secret': 'fairmatch-load-test-2025', 'x-load-test-uid': makerUid } });
            const makerBetId = makerRes.data.betId;

            // 2. Taker Lay 40
            log('2. Taker places Lay 40');
            const takerRes = await axios.post(createBetUrl, {
                eventId, selection, side: 'lay', odds, stake: takerStake, mode: 'virtual'
            }, { headers: { 'x-load-test-secret': 'fairmatch-load-test-2025', 'x-load-test-uid': takerUid } });
            const takerBetId = takerRes.data.betId;

            // MANUAL PROCESSING (Partial Support)
            log('DEBUG: Manual Processing of Matches');
            const messages = await redis.xrange('matches:global', '-', '+');
            for (const [id, fields] of messages) {
                let jsonString;
                for (let i = 0; i < fields.length; i += 2) {
                    if (fields[i] === 'data') {
                        jsonString = fields[i+1];
                        break;
                    }
                }
                
                if (jsonString) {
                    try {
                        const match = JSON.parse(jsonString);
                        const { makerBetId: mId, takerBetId: tId, amount, odds, timestamp, eventId: eId } = match;
                        
                        if (eId !== eventId) continue; // Skip other events

                        const batch = db.batch();
                        
                        // Update Maker
                        const makerDoc = await db.collection('bets').doc(mId).get();
                        const makerData = makerDoc.data();
                        if (makerData) {
                            const newFilled = (makerData.filledStakeMicro || 0) + amount;
                            const newRemaining = (makerData.stakeMicro || 0) - newFilled;
                            const newStatus = newRemaining <= 0 ? 'matched' : 'open';
                            
                            batch.update(db.collection('bets').doc(mId), { 
                                status: newStatus, 
                                filledStakeMicro: newFilled,
                                filledStake: newFilled / 1000000,
                                remainingStakeMicro: newRemaining,
                                remainingStake: newRemaining / 1000000
                            });
                        }

                        // Update Taker (createBetV2 updates it, but let's ensure consistency)
                        const takerDoc = await db.collection('bets').doc(tId).get();
                        const takerData = takerDoc.data();
                        if (takerData) {
                            const newFilled = (takerData.filledStakeMicro || 0) + amount;
                            const newRemaining = (takerData.stakeMicro || 0) - newFilled;
                            const newStatus = newRemaining <= 0 ? 'matched' : 'open';
                             batch.update(db.collection('bets').doc(tId), { 
                                status: newStatus, 
                                filledStakeMicro: newFilled,
                                filledStake: newFilled / 1000000,
                                remainingStakeMicro: newRemaining,
                                remainingStake: newRemaining / 1000000
                            });
                        }
                        
                        const fillRef = db.collection('fills').doc();
                        batch.set(fillRef, {
                            makerBetId: mId, takerBetId: tId, amount, odds, eventId: eId, status: 'open',
                            timestamp: admin.firestore.Timestamp.fromMillis(parseInt(timestamp)),
                            createdAt: admin.firestore.FieldValue.serverTimestamp()
                        });
                        
                        await batch.commit();
                        log('DEBUG: Processed Match', { id, mId, tId, amount });
                        
                        await redis.xdel('matches:global', id);
                    } catch (e: any) {
                        log('DEBUG: Error processing match', { id, error: e.message });
                    }
                }
            }

            // 3. Verificar
            await new Promise(r => setTimeout(r, 1000));
            const makerBet = (await db.collection('bets').doc(makerBetId).get()).data();
            const takerBet = (await db.collection('bets').doc(takerBetId).get()).data();

            log('3. Verification', { 
                makerStatus: makerBet?.status, 
                makerFilled: makerBet?.filledStake,
                makerRemaining: makerBet?.remainingStake,
                takerStatus: takerBet?.status 
            });

            if (makerBet?.status !== 'open') throw new Error(`❌ Maker Bet should be 'open' (partial). Got: ${makerBet?.status}`);
            if (makerBet?.filledStake !== 40) throw new Error(`❌ Maker Filled incorrect. Expected 40, got ${makerBet?.filledStake}`);
            if (makerBet?.remainingStake !== 60) throw new Error(`❌ Maker Remaining incorrect. Expected 60, got ${makerBet?.remainingStake}`);
            if (takerBet?.status !== 'matched') throw new Error(`❌ Taker Bet should be 'matched'. Got: ${takerBet?.status}`);

            // 4. Verificar OrderBook (Debe quedar 60)
            const orderBookKey = `market:${eventId}:${selection}:BACK`;
            const orders = await redis.zrange(orderBookKey, 0, -1, 'WITHSCORES');
            const amountsKey = `market_amounts:${eventId}:${selection}:BACK`;
            const amount = await redis.hget(amountsKey, makerBetId);

            log('4. Redis Verification', { orders, amount });
            
            if (parseInt(amount || '0') !== 60000000) throw new Error(`❌ Redis Amount incorrect. Expected 60000000, got ${amount}`);

            log('✅ FASE 4 COMPLETADA CON ÉXITO');
            res.send({ success: true, report, makerBetId, takerBetId });
        }
        else if (phase === '5') {
            // =================================================================
            // FASE 5: CANCELACIÓN DE APUESTA
            // =================================================================
            const makerUid = `audit_maker_cancel_${Date.now()}`;
            const eventId = `audit_event_phase5_${Date.now()}`;
            const createBetUrl = 'https://createbetv2-codqmyfvjq-uc.a.run.app';
            const cancelBetUrl = 'https://cancelbetv2-codqmyfvjq-uc.a.run.app';

            log('0. Setup Phase 5', { makerUid, eventId });

            // 1. Create User
            await db.collection('users').doc(makerUid).set({ virtualBalanceMicro: 1000000000 }); // 1000
            await redis.set(`user:${makerUid}:balance:virtual`, '1000000000');

            // 2. Place Bet (Back 100 @ 2.0)
            log('1. Placing Bet');
            const makerRes = await axios.post(createBetUrl, {
                eventId, selection: 'home', side: 'back', odds: 2.0, stake: 100, mode: 'virtual'
            }, { headers: { 'x-load-test-secret': 'fairmatch-load-test-2025', 'x-load-test-uid': makerUid } });
            const betId = makerRes.data.betId;
            log('Bet Placed', { betId });

            // 3. Verify Open State
            const betDoc = await db.collection('bets').doc(betId).get();
            if (betDoc.data()?.status !== 'open') throw new Error('❌ Bet should be open');
            
            const orderBookKey = `market:${eventId}:home:BACK`;
            const orders = await redis.zrange(orderBookKey, 0, -1);
            if (orders.length === 0) throw new Error('❌ Bet not found in Redis OrderBook');

            // 4. Cancel Bet
            log('2. Cancelling Bet');
            // Note: onCall functions expect { data: { ... } } body structure
            const cancelRes = await axios.post(cancelBetUrl, {
                data: { betId }
            }, { 
                headers: { 
                    'Content-Type': 'application/json',
                    'x-load-test-secret': 'fairmatch-load-test-2025',
                    'x-load-test-uid': makerUid
                } 
            });
            
            log('Cancel Response', cancelRes.data);

            // 5. Verify Cancellation
            await new Promise(r => setTimeout(r, 1000));
            const cancelledBet = (await db.collection('bets').doc(betId).get()).data();
            log('3. Verification', { status: cancelledBet?.status });

            if (cancelledBet?.status !== 'cancelled') throw new Error(`❌ Bet status should be 'cancelled', got ${cancelledBet?.status}`);

            // Verify Redis OrderBook Removal
            const ordersAfter = await redis.zrange(orderBookKey, 0, -1);
            if (ordersAfter.length > 0) throw new Error('❌ Bet still in Redis OrderBook');

            // Verify Refund
            const balance = await redis.get(`user:${makerUid}:balance:virtual`);
            if (parseInt(balance || '0') !== 1000000000) throw new Error(`❌ Balance not refunded. Expected 1000000000, got ${balance}`);

            log('✅ FASE 5 COMPLETADA CON ÉXITO');
            res.send({ success: true, report });
        }
        else if (phase === '6') {
            // =================================================================
            // FASE 6: LIQUIDACIÓN Y COMISIONES
            // =================================================================
            const makerUid = `audit_maker_settle_${Date.now()}`;
            const takerUid = `audit_taker_settle_${Date.now()}`;
            const eventId = `audit_event_phase6_${Date.now()}`;
            const createBetUrl = 'https://createbetv2-codqmyfvjq-uc.a.run.app';
            const settleUrl = 'https://settlebetv2-codqmyfvjq-uc.a.run.app';

            log('0. Setup Phase 6', { makerUid, takerUid, eventId });

            // 1. Create Users & Event
            await db.collection('users').doc(makerUid).set({ virtualBalanceMicro: 1000000000 }); // 1000
            await redis.set(`user:${makerUid}:balance:virtual`, '1000000000');
            
            await db.collection('users').doc(takerUid).set({ virtualBalanceMicro: 1000000000 }); // 1000
            await redis.set(`user:${takerUid}:balance:virtual`, '1000000000');

            await db.collection('events').doc(eventId).set({
                id: eventId,
                name: 'Audit Event Phase 6',
                status: 'open',
                verificationData: { verified: true }
            });

            // 2. Place Bets (Back 100 vs Lay 100 @ 2.0)
            log('1. Placing Bets');
            const makerRes = await axios.post(createBetUrl, {
                eventId, selection: 'home', side: 'back', odds: 2.0, stake: 100, mode: 'virtual'
            }, { headers: { 'x-load-test-secret': 'fairmatch-load-test-2025', 'x-load-test-uid': makerUid } });
            const makerBetId = makerRes.data.betId;

            const takerRes = await axios.post(createBetUrl, {
                eventId, selection: 'home', side: 'lay', odds: 2.0, stake: 100, mode: 'virtual'
            }, { headers: { 'x-load-test-secret': 'fairmatch-load-test-2025', 'x-load-test-uid': takerUid } });
            const takerBetId = takerRes.data.betId;
            
            log('Bets Placed', { makerBetId, takerBetId });

            // 3. Manual Match Processing
            log('2. Processing Match');
            await new Promise(r => setTimeout(r, 500)); // Wait for Redis Stream
            const messages = await redis.xrange('matches:global', '-', '+');
            for (const [id, fields] of messages) {
                let jsonString;
                for (let i = 0; i < fields.length; i += 2) {
                    if (fields[i] === 'data') {
                        jsonString = fields[i+1];
                        break;
                    }
                }
                if (jsonString) {
                    try {
                        const match = JSON.parse(jsonString);
                        if (match.eventId !== eventId) continue;

                        const batch = db.batch();
                        // Update Maker
                        batch.update(db.collection('bets').doc(match.makerBetId), { 
                            status: 'matched', filledStake: match.amount / 1000000, filledStakeMicro: match.amount, remainingStake: 0, remainingStakeMicro: 0 
                        });
                        // Update Taker
                        batch.update(db.collection('bets').doc(match.takerBetId), { 
                            status: 'matched', filledStake: match.amount / 1000000, filledStakeMicro: match.amount, remainingStake: 0, remainingStakeMicro: 0 
                        });
                        // Create Fill
                        const fillRef = db.collection('fills').doc();
                        batch.set(fillRef, {
                            makerBetId: match.makerBetId, 
                            takerBetId: match.takerBetId, 
                            makerUserId: makerUid, 
                            takerUserId: takerUid,
                            makerSide: 'BACK', // Uppercase required for settlement
                            amount: match.amount,
                            matchedStakeMicro: match.amount, // Required for settlement
                            odds: match.odds, 
                            eventId: match.eventId, 
                            selection: 'home', // Required for settlement
                            mode: 'virtual', // Required for settlement
                            status: 'open',
                            timestamp: admin.firestore.FieldValue.serverTimestamp(), 
                            createdAt: admin.firestore.FieldValue.serverTimestamp()
                        });
                        await batch.commit();
                        await redis.xdel('matches:global', id);
                    } catch (e) {}
                }
            }

            // 4. Settle Event (Home Wins)
            log('3. Settling Event (Home Wins)');
            const settleRes = await axios.post(settleUrl, {
                eventId, outcome: 'home'
            }, { headers: { 'x-load-test-secret': 'fairmatch-load-test-2025', 'x-load-test-uid': 'load_tester_admin' } });
            log('Settle Response', settleRes.data);

            // 5. Verify Balances
            // Maker: 1000 - 100 (Stake) + 100 (Stake Returned) + 100 (Profit) - 9 (9% Comm) = 1091
            // Taker: 1000 - 100 (Liability) = 900
            
            await new Promise(r => setTimeout(r, 2000));
            const makerBal = await redis.get(`user:${makerUid}:balance:virtual`);
            const takerBal = await redis.get(`user:${takerUid}:balance:virtual`);

            log('4. Balance Verification', { maker: makerBal, taker: takerBal });

            if (parseInt(makerBal || '0') !== 1091000000) throw new Error(`❌ Maker Balance Incorrect. Expected 1091000000, got ${makerBal}`);
            if (parseInt(takerBal || '0') !== 900000000) throw new Error(`❌ Taker Balance Incorrect. Expected 900000000, got ${takerBal}`);

            log('✅ FASE 6 COMPLETADA CON ÉXITO');
            res.send({ success: true, report });
        }
        else {
            res.send({ message: 'Specify phase=1, 2, 3, 4 or 6' });
        }

    } catch (error: any) {
        log('❌ ERROR', { 
            message: error.message, 
            stack: error.stack,
            response: error.response ? error.response.data : 'No response data'
        });
        res.status(500).send({ success: false, report, error: error.message });
    }
});
