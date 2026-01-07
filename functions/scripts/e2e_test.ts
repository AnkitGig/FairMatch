
import * as admin from 'firebase-admin';
import axios from 'axios';
import { v4 as uuidv4 } from 'uuid';

// Initialize Admin SDK
if (!admin.apps.length) {
    admin.initializeApp({
        credential: admin.credential.applicationDefault(),
        projectId: 'fairmatch-evo'
    });
}

const db = admin.firestore();
// URLs for Cloud Functions (v2)
// Assuming the hash 'codqmyfvjq' is consistent for the project/region
const CREATE_BET_URL = 'https://createbetv2-codqmyfvjq-uc.a.run.app';
const ACCEPT_BET_URL = 'https://acceptbetv2-codqmyfvjq-uc.a.run.app';
const CANCEL_BET_URL = 'https://cancelbetv2-codqmyfvjq-uc.a.run.app';
const SETTLE_BET_URL = 'https://settlebetv2-codqmyfvjq-uc.a.run.app';

const LOAD_TEST_SECRET = 'fairmatch-load-test-2025';

async function createUser(prefix: string) {
    const uid = `${prefix}_${uuidv4().substring(0, 8)}`;
    await db.collection('users').doc(uid).set({
        email: `${uid}@test.com`,
        balance: 10000,
        balanceMicro: 10000000000,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    console.log(`Created user ${uid} with 10,000 balance`);
    return uid;
}

async function createBet(uid: string, eventId: string, selection: string, side: string, odds: number, stake: number) {
    const requestId = uuidv4();
    
    console.log(`Creating bet for ${uid}: ${side} ${selection} @ ${odds} for ${stake}`);
    
    try {
        const res = await axios.post(CREATE_BET_URL, {
            eventId,
            selection,
            side,
            odds,
            stake,
            requestId,
            mode: 'real'
        }, {
            headers: { 
                'x-load-test-secret': LOAD_TEST_SECRET,
                'x-load-test-uid': uid
            }
        });
        console.log(`Bet created: ${res.data.betId}`);
        return res.data.betId;
    } catch (e: any) {
        console.error('Create Bet Error:', e.response?.data || e.message);
        throw e;
    }
}

async function acceptBet(uid: string, betId: string, amount?: number) {
    const requestId = uuidv4();
    
    console.log(`Accepting bet ${betId} by ${uid} (Amount: ${amount || 'Full'})`);
    
    try {
        const res = await axios.post(ACCEPT_BET_URL, {
            data: {
                betId,
                requestId,
                mode: 'real',
                amount,
                loadTestSecret: LOAD_TEST_SECRET, // Passed in body for acceptBetV2
                loadTestUid: uid
            }
        });
        console.log(`Bet accepted:`, res.data.result);
        return res.data.result;
    } catch (e: any) {
        console.error('Accept Bet Error:', e.response?.data || e.message);
        throw e;
    }
}

async function cancelBet(uid: string, betId: string) {
    console.log(`Cancelling bet ${betId} by ${uid}`);
    
    try {
        const res = await axios.post(CANCEL_BET_URL, {
            data: { betId }
        }, {
            headers: { 
                'x-load-test-secret': LOAD_TEST_SECRET,
                'x-load-test-uid': uid
            }
        });
        console.log(`Bet cancelled`);
        return res.data.result;
    } catch (e: any) {
        console.error('Cancel Bet Error:', e.response?.data || e.message);
        throw e;
    }
}

async function settleEvent(uid: string, eventId: string, outcome: string) {
    console.log(`Settling event ${eventId} with outcome ${outcome}`);
    try {
        const res = await axios.post(SETTLE_BET_URL, {
            eventId,
            outcome
        }, {
            headers: { 
                'x-load-test-secret': LOAD_TEST_SECRET,
                'x-load-test-uid': 'load_tester_admin' // Force admin UID for settlement
            }
        });
        console.log(`Event settled:`, res.data);
        return res.data;
    } catch (e: any) {
        console.error('Settle Event Error:', e.response?.data || e.message);
        throw e;
    }
}

async function runTests() {
    console.log('Starting E2E Tests...');
    
    // Setup Users
    const userA = await createUser('userA');
    const userB = await createUser('userB');
    
    // Use a real event ID if possible, or a mock one that exists
    // We need an event that is OPEN.
    // Let's try to find one or create a dummy one.
    // For now, let's assume we can use a dummy event ID, but the backend might check existence.
    // The backend checks `db.collection('events').doc(eventId)`.
    // So we should create a dummy event first.
    
    const eventId = 'test_event_' + uuidv4();
    await db.collection('events').doc(eventId).set({
        id: eventId,
        name: 'Test Event E2E',
        status: 'OPEN', // Important
        marketClosed: false,
        openDate: admin.firestore.Timestamp.fromMillis(Date.now() + 3600000), // 1 hour in future
        markets: {
            h2h: {
                selections: [
                    { id: '1', name: 'Team A', price: 1.5 },
                    { id: '2', name: 'Team B', price: 2.5 }
                ]
            }
        }
    });
    console.log(`Created test event ${eventId}`);

    try {
        // 1. Create and Cancel
        console.log('\n--- TEST 1: Create and Cancel ---');
        const bet1 = await createBet(userA, eventId, 'home', 'BACK', 1.5, 100);
        await cancelBet(userA, bet1);
        
        // 2. Full Match
        console.log('\n--- TEST 2: Full Match ---');
        const bet2 = await createBet(userA, eventId, 'home', 'BACK', 1.5, 100);
        await acceptBet(userB, bet2); // Full fill
        
        // 3. Partial Fill
        console.log('\n--- TEST 3: Partial Fill ---');
        const bet3 = await createBet(userA, eventId, 'home', 'BACK', 1.5, 200);
        await acceptBet(userB, bet3, 100); // Partial fill 100
        
        // Check status of bet3
        console.log('Waiting for consistency...');
        await new Promise(resolve => setTimeout(resolve, 2000));
        const bet3Doc = await db.collection('bets').doc(bet3).get();
        console.log('Bet 3 Status:', bet3Doc.data()?.status, 'Remaining:', bet3Doc.data()?.remainingStake);

        // 4. Settlement
        console.log('\n--- TEST 4: Settlement ---');
        // We settle 'home' as winner.
        // User A (BACK home) should win.
        // User B (LAY home) should lose.
        
        await settleEvent(userA, eventId, 'home');
        
        console.log('Waiting for settlement propagation...');
        await new Promise(resolve => setTimeout(resolve, 3000));

        // Check balances
        const userADoc = await db.collection('users').doc(userA).get();
        const userBDoc = await db.collection('users').doc(userB).get();
        console.log('User A Balance Micro:', userADoc.data()?.balanceMicro);
        console.log('User B Balance Micro:', userBDoc.data()?.balanceMicro);

    } catch (error) {
        console.error('Test Failed:', error);
    }
}

runTests().then(() => process.exit(0)).catch(e => {
    console.error(e);
    process.exit(1);
});
