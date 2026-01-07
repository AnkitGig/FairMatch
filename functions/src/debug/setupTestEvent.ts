import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';

const db = admin.firestore();

export const setupTestEvent = functions.https.onRequest(async (req, res) => {
    const eventId = 'test_event_v3';
    
    const eventData = {
        id: eventId,
        name: 'Real Madrid vs Barcelona',
        homeTeam: 'Real Madrid',
        awayTeam: 'Barcelona',
        league: 'La Liga',
        kickoffAt: new Date(Date.now() + 86400000).toISOString(), // Tomorrow
        startTime: admin.firestore.Timestamp.fromMillis(Date.now() + 86400000), // ✅ REQUIRED for V3
        status: 'upcoming',
        baseOdds: {
            home: 2.0,
            draw: 3.0,
            away: 4.0
        },
        createdAt: admin.firestore.FieldValue.serverTimestamp()
    };

    try {
        // 1. Create Event
        await db.collection('events').doc(eventId).set(eventData, { merge: true });

        // 2. Create/Fund Test Users
        const users = ['admin_tester', 'admin_tester_2'];
        for (const uid of users) {
            await db.collection('users').doc(uid).set({
                email: `${uid}@test.com`,
                balance: 1000, // Real USDT balance for V3
                virtualBalance: 10000,
                createdAt: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
        }

        res.json({ success: true, message: `Event ${eventId} created. Users funded.` });
    } catch (error) {
        res.status(500).json({ error: (error as Error).message });
    }
});
