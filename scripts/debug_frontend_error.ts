import fetch from 'node-fetch';

const URL = 'https://us-central1-fairmatch-evo.cloudfunctions.net/placeBetRedis';
const LOAD_TEST_SECRET = 'fairmatch-load-test-2025';

async function runTest() {
    console.log('🧪 Testing Body Structure Hypothesis...');

    const bet = {
        eventId: 'test_event_v3',
        selection: 'home',
        side: 'back',
        odds: 2.0,
        stake: 10,
        requestId: `req_${Date.now()}`,
        mode: 'virtual',
        loadTestSecret: LOAD_TEST_SECRET,
        loadTestUid: 'admin_tester'
    };

    // TEST 1: BROKEN (Like current Frontend) - No { data: ... } wrapper
    console.log('\n1️⃣  Test 1: Raw Body (Simulating Current Frontend)...');
    try {
        const res1 = await fetch(URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(bet) // ❌ MISSING { data: ... }
        });
        console.log(`   Status: ${res1.status} ${res1.statusText}`);
        const text1 = await res1.text();
        console.log(`   Response: ${text1.substring(0, 100)}...`);
    } catch (e) {
        console.error('   Error:', e);
    }

    // TEST 2: FIXED - With { data: ... } wrapper
    console.log('\n2️⃣  Test 2: Wrapped Body (Proposed Fix)...');
    try {
        const res2 = await fetch(URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ data: bet }) // ✅ CORRECT
        });
        console.log(`   Status: ${res2.status} ${res2.statusText}`);
        const text2 = await res2.text();
        console.log(`   Response: ${text2.substring(0, 100)}...`);
    } catch (e) {
        console.error('   Error:', e);
    }
}

runTest();
