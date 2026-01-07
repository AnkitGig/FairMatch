
import * as admin from 'firebase-admin';
import { placeBetLogic } from '../src/bets/placeBetRedis';
import { settleEventInternal } from '../src/bets/settlement';
import { redis } from '../src/redis/client';

// Initialize Firebase Admin
if (!admin.apps.length) {
    admin.initializeApp();
}
const db = admin.firestore();

const EVENT_ID = 'sim_event_real_match_002';
const USERS_LIMIT = 5;

async function processLedger() {
    console.log('\n⚙️ Running Ledger Worker (Simulated)...');
    const streamKey = 'matches:global';
    const groupName = 'ledger_group_sim';
    const consumerName = 'worker_sim';

    try {
        await redis.xgroup('CREATE', streamKey, groupName, '0', 'MKSTREAM');
    } catch (e) {}

    const results = await (redis as any).xreadgroup(
        'GROUP', groupName, consumerName,
        'COUNT', 100,
        'STREAMS', streamKey, '>'
    );

    if (!results || results.length === 0) {
        console.log('   No matches found in stream.');
        return;
    }

    const batch = db.batch();
    let count = 0;

    for (const [_, messages] of results) {
        for (const [id, fields] of messages) {
            const matchDataStr = fields[1];
            if (!matchDataStr) continue;
            const match = JSON.parse(matchDataStr);
            
            // Use Redis Stream ID as Document ID (like real worker)
            const fillRef = db.collection('fills').doc(id);
            
            // ENRICH FILL DATA (Required for Settlement)
            // In real worker, this is fetched from bets. Here we simulate it.
            // We know User 1 is Backer (Taker in this case, as he bet first? No, wait.)
            // User 1 Backed first. User 2 Layed second.
            // User 1 is Maker (Limit Order). User 2 is Taker (Market Order).
            // Lua script: makerBetId = oppBetId, takerBetId = betId.
            // If User 2 (Layer) triggered the match, User 2 is Taker.
            // User 1 (Backer) is Maker.
            
            // We need to fetch the bets to be sure, or just fetch them here.
            const makerSnap = await db.collection('bets').doc(match.makerBetId).get();
            const takerSnap = await db.collection('bets').doc(match.takerBetId).get();
            
            batch.set(fillRef, {
                ...match,
                id: id,
                status: 'open', // CRITICAL for settlement query
                mode: makerSnap.data()?.mode || 'real', // CRITICAL for settlement ledger
                makerUserId: makerSnap.data()?.userId,
                takerUserId: takerSnap.data()?.userId,
                createdAt: admin.firestore.FieldValue.serverTimestamp()
            });
            
            await redis.xack(streamKey, groupName, id);
            count++;
        }
    }
    
    if (count > 0) {
        await batch.commit();
        console.log(`   ✅ Persisted ${count} matches to Firestore.`);
    }
}

async function main() {
    console.log('🚀 Starting Simulation: Matching Bets & Settlement');

    // 1. Setup Event
    console.log(`\n📅 Setting up Event: ${EVENT_ID}`);
    await db.collection('events').doc(EVENT_ID).set({
        id: EVENT_ID,
        name: 'Real Madrid vs Barcelona',
        startTime: admin.firestore.Timestamp.fromMillis(Date.now() + 3600000),
        status: 'open',
        marketClosed: false,
        runners: [
            { id: 'home', name: 'Real Madrid' },
            { id: 'away', name: 'Barcelona' }
        ],
        category: 'soccer',
        league: 'La Liga'
    });

    // 2. Get Users
    const usersSnap = await db.collection('users').limit(USERS_LIMIT).get();
    const users = usersSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    
    // Ensure we have at least 2 users
    if (users.length < 2) {
        console.error('Need at least 2 users.');
        process.exit(1);
    }

    const user1 = users[0];
    const user2 = users[1];
    console.log(`User 1: ${user1.id} (Backer)`);
    console.log(`User 2: ${user2.id} (Layer)`);

    // Top up
    await db.collection('users').doc(user1.id).update({ balance: 1000, virtualBalance: 1000 });
    await db.collection('users').doc(user2.id).update({ balance: 1000, virtualBalance: 1000 });

    // 3. Place Matching Bets (Real Money)
    console.log('\n🎲 Placing Matching Bets (Real Money)...');
    
    // Bet 1: Back Home @ 2.0, Stake 50 (User 1)
    console.log('   User 1 places BACK Home @ 2.0 for 50');
    await placeBetLogic(user1.id, {
        eventId: EVENT_ID,
        selection: 'home',
        side: 'back',
        stake: 50,
        odds: 2.0,
        mode: 'real',
        requestId: `sim_match_back_${Date.now()}`
    });

    // Bet 2: Lay Home @ 2.0, Stake 50 (User 2)
    console.log('   User 2 places LAY Home @ 2.0 for 50');
    await placeBetLogic(user2.id, {
        eventId: EVENT_ID,
        selection: 'home',
        side: 'lay',
        stake: 50,
        odds: 2.0,
        mode: 'real',
        requestId: `sim_match_lay_${Date.now()}`
    });

    // 4. Process Ledger (Persist Match)
    await processLedger();

    // 5. Settle Event (Home Wins)
    console.log('\n🏁 Settling Event (Winner: Real Madrid)...');
    await db.collection('events').doc(EVENT_ID).update({
        status: 'completed',
        winner: 'home'
    });

    try {
        const result = await settleEventInternal(EVENT_ID, 'home', false);
        console.log('✅ Settlement Result:', result);
    } catch (e: any) {
        console.error('❌ Settlement Failed:', e.message);
    }

    // 6. Check Admin Commission
    console.log('\n👮 Checking Admin Commission...');
    const adminUser = await db.collection('users').where('email', '==', 'eltubo48@gmail.com').get();
    if (!adminUser.empty) {
        const adminData = adminUser.docs[0].data();
        console.log(`Admin Balance: ${adminData.balance}`);
        // Expected: Previous Balance + Commission
        // User 1 won 50. Commission (e.g. 3% or 5%) on 50 profit.
    }

    console.log('\n✅ Simulation Complete.');
    await redis.quit(); // Close Redis connection to allow process to exit
    process.exit(0);
}

main().catch(async (e) => {
    console.error(e);
    await redis.quit();
    process.exit(1);
});
