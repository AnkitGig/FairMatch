import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { logger } from 'firebase-functions';
import { redis } from '../redis/client';
import { MATCH_BET_LUA_V3 } from '../redis/scripts';
import { BalanceService } from '../services/balanceService';

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

import * as crypto from 'crypto';

export async function executeCreateBetRedis(uid: string, normalized: any) {
  const { eventId, selection, side, odds, stake, stakeMicro, mode } = normalized;
  
  const sha1 = crypto.createHash('sha1').update(MATCH_BET_LUA_V3).digest('hex');
  console.log('[DEBUG] Script SHA1:', sha1);
  console.log('[DEBUG] Script Content Preview:', MATCH_BET_LUA_V3.substring(0, 100));

  const betId = normalized.requestId || db.collection('bets').doc().id;
  const timestamp = Date.now().toString();
  
  // Determine amounts
  // If stakeMicro is provided, use it. Otherwise calculate.
  // We prefer Micro for precision.
  const amountMicro = stakeMicro || Math.round(stake * 1000000);
  const amount = stake; // Display amount

  // Liability Calculation
  // Back: Liability = Stake
  // Lay: Liability = Stake * (Odds - 1)
  let liabilityMicro = amountMicro;
  let liability = amount;
  
  if (side === 'lay' || side === 'LAY') {
      liabilityMicro = Math.round(amountMicro * (odds - 1));
      liability = amount * (odds - 1);
  }

  const userRef = db.collection('users').doc(uid);
  const betRef = db.collection('bets').doc(betId);

  // AUTO-CREATE EVENT (If needed)
  if (normalized.eventData) {
      const eventRef = db.collection('events').doc(eventId);
      const eventSnap = await eventRef.get();
      if (!eventSnap.exists) {
          logger.info(`Auto-creating event ${eventId}`);
          await eventRef.set({
              id: eventId,
              name: normalized.eventData.name || 'Unknown Event',
              startTime: normalized.eventData.startTime ? admin.firestore.Timestamp.fromMillis(normalized.eventData.startTime * 1000) : admin.firestore.FieldValue.serverTimestamp(),
              marketClosed: false,
              createdAt: admin.firestore.FieldValue.serverTimestamp()
          });
      }
  }

  // 2. OPTIMISTIC ATOMIC UPDATE (No Transaction Lock)
  // We replace the blocking transaction with an atomic increment.
  // This eliminates "cross-transaction contention" under high load.
  try {
    // Idempotency Check (Lightweight)
    const betSnap = await betRef.get();
    if (betSnap.exists) {
        return { betId, status: betSnap.data()?.status || 'open', idempotency: true };
    }

    // Balance Check & Deduction (Atomic)
    // We assume the user has balance. If they go negative, we can catch it later or use Rules.
    // For strictness without locking, we can read first (non-transactional) then increment.
    
    // const balanceField = mode === 'real' ? 'balanceMicro' : 'virtualBalanceMicro';
    
    // Optional: Pre-flight check (non-blocking)
    // const userSnap = await userRef.get();
    // if ((userSnap.data()?.[balanceField] || 0) < liabilityMicro) throw ...

    // Atomic Deduction (Redis Hot Balance)
    const modeLower = (mode || 'real').toLowerCase();
    await BalanceService.reserve(uid, liabilityMicro, modeLower === 'real' ? 'real' : 'virtual', betId);

    // BATCH WRITE: Ensure Atomicity of Firestore Updates
    const batch = db.batch();

    // 1. Sync Firestore Balance - REMOVED TO AVOID DOUBLE WRITES
    // We rely on 'balanceSyncer' worker to persist Redis balance to Firestore.
    // Writing here creates race conditions and potential double-counting if sync overlaps.
    /*
    const balanceField = modeLower === 'real' ? 'balanceMicro' : 'virtualBalanceMicro';
    batch.update(userRef, {
        [balanceField]: admin.firestore.FieldValue.increment(-liabilityMicro)
    });

    if (modeLower === 'virtual') {
        batch.update(userRef, {
            virtualBalance: admin.firestore.FieldValue.increment(-liabilityMicro / 1000000)
        });
    }
    */

    // 2. Create Ledger Entry
    const ledgerRef = db.collection('ledger').doc();
    batch.set(ledgerRef, {
        id: ledgerRef.id,
        userId: uid,
        type: 'bet_hold',
        amountMicro: -liabilityMicro,
        mode: mode || 'virtual',
        betId: betId,
        eventId,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        description: `Apuesta creada (Redis): ${selection} @ ${odds} (${side})`
    });

    // 3. Create Bet Document
    batch.create(betRef, {
        id: betId,
        userId: uid,
        eventId,
        selection,
        side,
        odds,
        stake: amount,
        stakeMicro: amountMicro,
        liability,
        liabilityMicro,
        mode: mode || 'virtual',
        allowPartial: normalized.allowPartial ?? true,
        status: 'open',
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        remainingStake: amount,
        remainingStakeMicro: amountMicro,
        remainingMicro: amountMicro,
        filledStake: 0,
        filledStakeMicro: 0,
        filledMicro: 0,
        matchedWith: []
    });

    // 4. Mirror to Active Market
    const marketRef = db.collection('activeMarket').doc(betId);
    batch.set(marketRef, {
      betId: betId,
      eventId: eventId,
      selection: selection,
      side: side,
      odds: odds,
      stakeMicro: amountMicro,
      liabilityMicro: liabilityMicro,
      allowPartial: normalized.allowPartial ?? true,
      createdBy: uid,
      mode: mode || 'virtual',
      status: 'available',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    // COMMIT BATCH
    await batch.commit();

  } catch (error: any) {
      // If update fails (e.g. user not found), we throw.
      // ROLLBACK REDIS (Since Firestore failed, user was NOT charged in DB)
      const modeLower = (mode || 'real').toLowerCase();
      await BalanceService.add(uid, liabilityMicro, modeLower === 'real' ? 'real' : 'virtual');

      // NEW: Handle Idempotency (Already Exists)
      if (error.code === 6 || (error.message && error.message.includes('ALREADY_EXISTS'))) {
          logger.warn('Bet Already Exists (Idempotency Hit)', { betId });
          return { betId, status: 'open', idempotency: true };
      }

      throw error;
  }

  // 3. REDIS MATCHING ENGINE
  // Ensure side is normalized to UPPERCASE (BACK/LAY)
  const mySide = side; 
  const oppSide = side === 'BACK' ? 'LAY' : 'BACK';
  
  const myBookKey = `market:${eventId}:${selection}:${mySide}`;
  const oppBookKey = `market:${eventId}:${selection}:${oppSide}`;
  const myAmountsKey = `market_amounts:${eventId}:${selection}:${mySide}`;     
  const oppAmountsKey = `market_amounts:${eventId}:${selection}:${oppSide}`;   
  // FIX: Use global stream so the Ledger Worker can pick it up
  const matchStreamKey = `matches:global`;

  console.log('[DEBUG] Calling MATCH_BET_LUA_V3 with:', {
      myBookKey, oppBookKey, myAmountsKey, oppAmountsKey, matchStreamKey,
      side, odds, amountMicro, betId, uid, timestamp, eventId
  });

  try {
      const resultStr = await redis.eval(
          MATCH_BET_LUA_V3,
          5,
          myBookKey,
          oppBookKey,
          myAmountsKey,
          oppAmountsKey,
          matchStreamKey,
          side,
          odds,
          amountMicro, // WE USE MICRO IN REDIS FOR PRECISION
          betId,
          uid,
          timestamp,
          eventId,
          '50' // Limit iterations
      ) as string;
      console.log(`[DEBUG] executeCreateBetRedis: Redis Lua Done. Result: ${resultStr}`);

      const result = JSON.parse(resultStr);
      
      // Result contains: { matched: number, remaining: number, matches: [] }
      // These are in MICRO units.

      // 4. PROCESS MATCHES INLINE (Atomic Transaction)
      // We use a transaction to prevent race conditions with cancelBetV2
      
      const matchedMicro = result.matched;
      const remainingMicro = result.remaining;
      
      let newStatus = 'open';
      if (remainingMicro === 0) newStatus = 'matched';
      else if (matchedMicro > 0) newStatus = 'open';

      const transactionResult = await db.runTransaction(async (t) => {
          // NEW: Check Taker Status (Race Condition Fix)
          const takerSnap = await t.get(betRef);
          if (!takerSnap.exists) throw new Error('Taker Bet Not Found');
          const takerData = takerSnap.data()!;
          
          if (takerData.status === 'cancelled' || takerData.status === 'voided') {
              logger.warn('Taker Bet Cancelled during Matching - Aborting', { betId });
              return; 
          }

          // Process Matches
          let refundStakeMicro = 0;
          let refundLiabilityMicro = 0;

          if (result.matches && result.matches.length > 0) {
              const makerIds = result.matches.map((m: any) => m.maker);
              // Firestore getAll requires non-empty array
              if (makerIds.length > 0) {
                  const makerRefs = makerIds.map((id: string) => db.collection('bets').doc(id));
                  const makerSnaps = await t.getAll(...makerRefs); // Read inside transaction
                  const makerMap = new Map(makerSnaps.map(s => [s.id, s]));

                  for (const match of result.matches) {
                      const makerSnap = makerMap.get(match.maker);
                      
                      // Check if Maker exists
                      if (!makerSnap || !makerSnap.exists) {
                          logger.error('Maker Bet Not Found', { id: match.maker });
                          refundStakeMicro += match.amount;
                          if (side === 'lay') {
                              refundLiabilityMicro += match.amount * (match.odds - 1);
                          } else {
                              refundLiabilityMicro += match.amount;
                          }
                          continue;
                      }

                      const makerData = makerSnap.data()! as any;
                      
                      // Check if Maker Bet is Cancelled (Race Condition Fix)
                      if (makerData.status === 'cancelled' || makerData.status === 'voided') {
                          logger.warn('Match against Cancelled Bet - Refunding Taker', { makerId: match.maker, takerId: betId });
                          refundStakeMicro += match.amount;
                          if (side === 'lay') {
                              refundLiabilityMicro += match.amount * (match.odds - 1);
                          } else {
                              refundLiabilityMicro += match.amount;
                          }
                          continue;
                      }

                      // Create Fill
                      const fillRef = db.collection('fills').doc();
                      t.set(fillRef, {
                          id: fillRef.id,
                          eventId,
                          betId_maker: match.maker,
                          betId_taker: betId,
                          makerUserId: makerData.userId,
                          takerUserId: uid,
                          makerSide: oppSide,
                          takerSide: mySide,
                          selection,
                          odds: match.odds,
                          matchedStakeMicro: match.amount,
                          mode: mode || 'virtual',
                          status: 'open',
                          createdAt: admin.firestore.FieldValue.serverTimestamp()
                      });

                      // Update Maker Bet
                      const currentRemaining = makerData.remainingMicro !== undefined ? makerData.remainingMicro : 
                                              (makerData.remainingStakeMicro !== undefined ? makerData.remainingStakeMicro : makerData.stakeMicro);
                      const newRemaining = Math.max(0, currentRemaining - match.amount);
                      const newFilled = (makerData.filledStakeMicro || 0) + match.amount;
                      const makerStatus = newRemaining <= 0 ? 'matched' : 'open';

                      t.update(makerSnap.ref, {
                          remainingMicro: newRemaining,
                          remainingStakeMicro: newRemaining,
                          filledStakeMicro: newFilled,
                          status: makerStatus,
                          updatedAt: admin.firestore.FieldValue.serverTimestamp()
                      });
                  }
              }
          }

          // Calculate Final Taker Values
          const finalMatched = matchedMicro - refundStakeMicro;
          const finalRemaining = remainingMicro + refundStakeMicro;
          let finalStatus = 'open';
          if (finalRemaining === 0 && finalMatched > 0) finalStatus = 'matched';
          else if (finalRemaining === 0 && finalMatched === 0) finalStatus = 'cancelled'; // Should not happen here normally
          else finalStatus = 'open';

          // Update My Bet (Taker)
          t.update(betRef, {
              remainingMicro: finalRemaining,
              remainingStakeMicro: finalRemaining,
              remainingStake: finalRemaining / 1000000,
              filledStakeMicro: finalMatched,
              filledStake: finalMatched / 1000000,
              status: finalStatus,
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
          });

          // Refund Balance if needed
          // REMOVED: t.update(userRef, ...);
          // We return the amount to refund in Redis after transaction commits.
          return refundLiabilityMicro;
      });

      // NEW: Refund Redis immediately (Source of Truth for Balance)
      // The transaction returned the refund amount.
      const refundAmount = (transactionResult as number) || 0;
      if (refundAmount > 0) {
          const modeLower = (mode || 'real').toLowerCase() === 'real' ? 'real' : 'virtual';
          await BalanceService.add(uid, refundAmount, modeLower);
      }

      return {
          betId,
          status: newStatus,
          filled: matchedMicro / 1000000,
          remaining: remainingMicro / 1000000
      };

  } catch (redisError: any) {
      logger.error('Redis Matching Error', { error: redisError, betId });
      // CRITICAL: If Redis fails, we have deducted balance but not placed the order in the book.
      // We must REFUND the user and FAIL the request.
      
      await db.runTransaction(async (t) => {
          const balanceField = mode === 'real' ? 'balanceMicro' : 'virtualBalanceMicro';
          t.update(userRef, {
              [balanceField]: admin.firestore.FieldValue.increment(liabilityMicro)
          });
          t.update(betRef, { status: 'voided', error: 'Matching Engine Failure: ' + redisError.message });
      });

      // ALSO REFUND REDIS (Since we are voiding the bet)
      const modeLower = (mode || 'real').toLowerCase();
      await BalanceService.add(uid, liabilityMicro, modeLower === 'real' ? 'real' : 'virtual');

      throw new functions.https.HttpsError('internal', `Matching Engine Error: ${redisError.message}`);
  }
}
