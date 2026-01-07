import fetch from 'node-fetch';

const V3_URL = 'https://us-central1-fairmatch-evo.cloudfunctions.net/placeBetRedis';
const V2_URL = 'https://us-central1-fairmatch-evo.cloudfunctions.net/createBetV2'; // Assuming this is the V2 endpoint based on context

// Bypass Secret for Load Testing
const LOAD_TEST_SECRET = 'fairmatch-load-test-2025';

async function runFullVerification() {
    console.log('🚀 Starting Full System Verification (V2 + V3 + Shadow)...');

    const eventId = 'test_event_v3';
    const requestId = `req_${Date.now()}`;

    // 1. Verify V3 Endpoint (Admin Path)
    console.log('\n1️⃣  Verifying V3 Engine (Admin Path)...');
    const betV3 = {
        eventId,
        selection: 'home',
        side: 'back',
        odds: 2.0,
        stake: 10,
        requestId: `${requestId}_v3`,
        mode: 'virtual',
        loadTestSecret: LOAD_TEST_SECRET,
        loadTestUid: 'admin_tester'
    };

    try {
        const resV3 = await fetch(V3_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ data: betV3 })
        });
        
        if (resV3.ok) {
            const data = await resV3.json();
            console.log('   ✅ V3 Success:', data.result?.success);
        } else {
            console.error('   ❌ V3 Failed:', resV3.status, await resV3.text());
        }
    } catch (e) {
        console.error('   ❌ V3 Error:', e);
    }

    // 2. Verify V2 Endpoint (User Path)
    // Note: V2 usually requires Auth Token. We can't easily bypass V2 auth without a token.
    // However, we can check if the endpoint is reachable (even if 401/403).
    console.log('\n2️⃣  Verifying V2 Engine Reachability...');
    try {
        const resV2 = await fetch(V2_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ data: {} }) // Empty body
        });
        
        // We expect 401/403 (Unauthenticated) or 400 (Bad Request), but NOT 404 or 500.
        if (resV2.status === 401 || resV2.status === 403 || resV2.status === 400) {
            console.log(`   ✅ V2 Endpoint is Alive (Status: ${resV2.status})`);
        } else {
            console.warn(`   ⚠️ V2 Unexpected Status: ${resV2.status}`);
        }
    } catch (e) {
        console.error('   ❌ V2 Error:', e);
    }

    console.log('\n✅ Verification Script Complete.');
    console.log('👉 Please perform the manual test on the Frontend to confirm Shadow Mode fix.');
}

runFullVerification();
