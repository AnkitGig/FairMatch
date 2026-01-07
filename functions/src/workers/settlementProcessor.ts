import { onSchedule } from 'firebase-functions/v2/scheduler';
import * as admin from 'firebase-admin';
import { redis } from '../redis/client';
import { SYSTEM_CONFIG } from '../config/system';
import { BalanceService } from '../services/balanceService';

if (!admin.apps.length) {
    admin.initializeApp();
}
const db = admin.firestore();

const COMMISSION_RATE = SYSTEM_CONFIG.FEES.COMMISSION_RATE;
const TREASURY_USER_ID = SYSTEM_CONFIG.FEES.TREASURY_USER_ID;

export const settlementProcessor = onSchedule({
    schedule: 'every 1 minutes', // Keep alive
    timeoutSeconds: 60,
    memory: '512MiB',
    minInstances: 0,
    maxInstances: 1, // Keep workers serial for safety
}, async (event) => {
    const streamKey = 'queue:settlement';
    const groupName = 'settlement_group';
    const consumerName = 'worker_' + (process.env.K_REVISION || 'local');

    try {
        await redis.xgroup('CREATE', streamKey, groupName, '0', 'MKSTREAM');
    } catch (e) {
        // Group exists
    }

    const endTime = Date.now() + 55000;

    while (Date.now() < endTime) {
        const results = await (redis as any).xreadgroup(
            'GROUP', groupName, consumerName,
            'COUNT', 50,
            'STREAMS', streamKey, '>'
        );

        if (!results || results.length === 0) {
            await new Promise(resolve => setTimeout(resolve, 200));
            continue;
        }

        for (const [_, messages] of results) {
            if (messages.length === 0) continue;

            const batch = db.batch();
            const messageIds: string[] = [];
            let opCount = 0;

            for (const [id, fields] of messages) {
                const payloadStr = fields[1];
                if (!payloadStr) continue;

                try {
                    const task = JSON.parse(payloadStr);
                    // Task: { fillId, makerId, takerId, amount, odds, winner, ... }
                    
                    const { fillId, winner } = task;
                    
                    // 1. Read Fill Data
                    const fillRef = db.collection('fills').doc(fillId);
                    const fillSnap = await fillRef.get();
                    
                    if (!fillSnap.exists) {
                        console.error(`Fill ${fillId} not found`);
                        messageIds.push(id);
                        continue;
                    }
                    
                    const fill = fillSnap.data()!;
                    if (fill.status === 'settled') {
                         messageIds.push(id);
                         continue;
                    }

                    // 2. Determine Payouts
                    // We need to know the selection of the Maker and Taker.
                    // Since we don't have it in Fill usually, we might need to read Bets.
                    // Optimization: If Fill has 'makerSelection' etc, use it.
                    
                    // Let's assume we need to read bets for 100% correctness.
                    const makerBetRef = db.collection('bets').doc(fill.makerBetId);
                    const takerBetRef = db.collection('bets').doc(fill.takerBetId);
                    
                    const [makerBetSnap, takerBetSnap] = await Promise.all([
                        makerBetRef.get(),
                        takerBetRef.get()
                    ]);
                    
                    const makerBet = makerBetSnap.data();
                    const takerBet = takerBetSnap.data();
                    
                    if (!makerBet || !takerBet) {
                        console.error('Bets not found for fill', fillId);
                        messageIds.push(id);
                        continue;
                    }
                    
                    // Logic:
                    // If Maker Selection == Winner -> Maker Wins
                    // If Taker Selection == Winner -> Taker Wins
                    // (Assuming Back/Lay logic is handled by who holds the positive selection)
                    
                    // Wait, in Exchange:
                    // Backer wins if Selection == Winner.
                    // Layer wins if Selection != Winner.
                    
                    const payouts = [];
                    
                    // Maker Payout
                    const makerWon = (makerBet.side === 'back' && makerBet.selection === winner) ||
                                     (makerBet.side === 'lay' && makerBet.selection !== winner);
                                     
                    if (makerWon) {
                        // Calculate Pot and Profit
                        const totalPot = fill.amount * fill.odds;
                        let stakeRisked = 0;
                        
                        if (makerBet.side === 'back') {
                            stakeRisked = fill.amount;
                        } else {
                            stakeRisked = Math.round(fill.amount * (fill.odds - 1));
                        }
                        
                        const grossProfit = totalPot - stakeRisked;
                        const commission = Math.round(grossProfit * COMMISSION_RATE);
                        const netPayout = totalPot - commission;
                        
                        payouts.push({ userId: makerBet.userId, amountMicro: netPayout, commissionMicro: commission, mode: makerBet.mode });
                    }
                    
                    // Taker Payout
                    const takerWon = (takerBet.side === 'back' && takerBet.selection === winner) ||
                                     (takerBet.side === 'lay' && takerBet.selection !== winner);
                                     
                    if (takerWon) {
                        const totalPot = fill.amount * fill.odds;
                        let stakeRisked = 0;
                        
                        if (takerBet.side === 'back') {
                            stakeRisked = fill.amount;
                        } else {
                            stakeRisked = Math.round(fill.amount * (fill.odds - 1));
                        }
                        
                        const grossProfit = totalPot - stakeRisked;
                        const commission = Math.round(grossProfit * COMMISSION_RATE);
                        const netPayout = totalPot - commission;
                        
                        payouts.push({ userId: takerBet.userId, amountMicro: netPayout, commissionMicro: commission, mode: takerBet.mode });
                    }
                    
                    // 3. Execute Payouts
                    for (const payout of payouts) {
                        // HOT BALANCE: Update Redis instead of Firestore
                        await BalanceService.add(payout.userId, payout.amountMicro, payout.mode === 'real' ? 'real' : 'virtual');

                        /*
                        const userRef = db.collection('users').doc(payout.userId);
                        const balanceField = (payout.mode === 'real') ? 'balanceMicro' : 'virtualBalanceMicro';
                        
                        batch.update(userRef, {
                            [balanceField]: admin.firestore.FieldValue.increment(payout.amountMicro)
                        });
                        */
                        
                        // Treasury Update
                        if (payout.commissionMicro > 0 && TREASURY_USER_ID) {
                             // Also update Treasury in Redis
                             await BalanceService.add(TREASURY_USER_ID, payout.commissionMicro, payout.mode === 'real' ? 'real' : 'virtual');

                             /*
                             const treasuryRef = db.collection('users').doc(TREASURY_USER_ID);
                             const treasuryField = (payout.mode === 'real') ? 'balanceMicro' : 'virtualBalanceMicro';
                             batch.update(treasuryRef, {
                                 [treasuryField]: admin.firestore.FieldValue.increment(payout.commissionMicro)
                             });
                             */
                        }
                    }
                    
                    // Mark fill as settled
                    batch.update(fillRef, { status: 'settled', settledAt: admin.firestore.FieldValue.serverTimestamp() });
                    
                    opCount++;

                    messageIds.push(id);

                } catch (err) {
                    console.error('Error processing settlement task:', err);
                    // Move to Dead Letter Queue? For now, just ack to avoid loop.
                    messageIds.push(id); 
                }
            }

            if (opCount > 0) {
                await batch.commit();
            }

            if (messageIds.length > 0) {
                await redis.xack(streamKey, groupName, ...messageIds);
            }
        }
    }
});
