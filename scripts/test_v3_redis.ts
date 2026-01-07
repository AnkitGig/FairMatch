import fetch from 'node-fetch';

// URLs from Deployment Output
const SETUP_URL = 'https://setuptestevent-codqmyfvjq-uc.a.run.app';
// Try the standard URL first, if it fails we might need the run.app one
const PLACE_BET_URL = 'https://us-central1-fairmatch-evo.cloudfunctions.net/placeBetRedis'; 

// Bypass Secret for Load Testing (allows testing without valid Firebase Auth Token)
const LOAD_TEST_SECRET = 'fairmatch-load-test-2025';

async function runTest() {
    console.log('🚀 Starting V3 Surgical Verification...');

    // 1. Setup Test Event
    console.log('\n1️⃣  Setting up Test Event (Firestore)...');
    console.log(`   URL: ${SETUP_URL}`);
    try {
        const setupRes = await fetch(SETUP_URL);
        if (!setupRes.ok) {
             throw new Error(`HTTP ${setupRes.status}: ${await setupRes.text()}`);
        }
        const setupData = await setupRes.json();
        console.log('   ✅ Event Setup:', setupData);
    } catch (e) {
        console.error('   ❌ Setup Failed:', e);
        return;
    }

    const eventId = 'test_event_v3';
    const requestId1 = `req_${Date.now()}_1`;
    const requestId2 = `req_${Date.now()}_2`;

    // 2. Place Bet 1: BACK (Maker)
    // Odds: 2.0, Stake: 10
    console.log('\n2️⃣  Placing Bet 1: BACK (Maker) - 10 USDT @ 2.0');
    const bet1 = {
        eventId,
        selection: 'home',
        side: 'back',
        odds: 2.0,
        stake: 10,
        requestId: requestId1,
        mode: 'virtual',
        loadTestSecret: LOAD_TEST_SECRET,
        loadTestUid: 'admin_tester'
    };

    try {
        const res1 = await fetch(PLACE_BET_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ data: bet1 })
        });
        
        if (!res1.ok) {
            const err = await res1.text();
            console.error('   ❌ Bet 1 Failed:', res1.status, err);
        } else {
            const data1 = await res1.json();
            console.log('   ✅ Bet 1 Placed:', JSON.stringify(data1, null, 2));
        }
    } catch (e) {
        console.error('   ❌ Bet 1 Error:', e);
    }

    // 3. Place Bet 2: LAY (Taker - Partial Fill)
    // Odds: 2.0, Stake: 5 (Should match 5 of the 10 available)
    console.log('\n3️⃣  Placing Bet 2: LAY (Taker) - 5 USDT @ 2.0 (Partial Fill)');
    const bet2 = {
        eventId,
        selection: 'home',
        side: 'lay',
        odds: 2.0,
        stake: 5,
        requestId: requestId2,
        mode: 'virtual',
        loadTestSecret: LOAD_TEST_SECRET,
        loadTestUid: 'admin_tester_2'
    };

    try {
        const res2 = await fetch(PLACE_BET_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ data: bet2 })
        });

        if (!res2.ok) {
            const err = await res2.text();
            console.error('   ❌ Bet 2 Failed:', res2.status, err);
        } else {
            const data2 = await res2.json();
            console.log('   ✅ Bet 2 Placed:', JSON.stringify(data2, null, 2));
            
            // Check if it says "matched" or "partial"
            const result = data2.result || data2;
            if (result.status === 'matched' || result.matchedAmount > 0) {
                console.log('   🎉 MATCH CONFIRMED! V3 Engine is working.');
            }
        }
    } catch (e) {
        console.error('   ❌ Bet 2 Error:', e);
    }
}

runTest();
