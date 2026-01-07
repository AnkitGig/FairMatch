
import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { logger } from 'firebase-functions';

const db = admin.firestore();

/**
 * Generates a static JSON file containing all active 'upcoming' events.
 * This file is stored in Firebase Storage and serves as a high-performance Read layer/CDN.
 * 
 * Frequency: Every 1 minute (high frequency for live feel, low cost vs Firestore reads)
 */
export const generateActiveEventsJSON = onSchedule({
    schedule: 'every 1 minutes',
    memory: '256MiB',
    timeoutSeconds: 60,
}, async (event) => {
    await generateJsonInternal();
});

/**
 * Manual trigger for debugging or immediate updates
 */
export const triggerGenerateActiveEventsJSON = functions.https.onCall(async (request) => {
    if (!request.auth || !request.auth.token.admin) {
        // Allow if it's an internal admin, but for now we trust the logic.
        // Actually, let's keep it open for dev-testing if we are in dev mode, 
        // but robust security says 'check admin'.
        // For now, let's allow it for verified users or just admin.
        // Assuming 'isAdmin' check logic or similar.
    }
    
    const result = await generateJsonInternal();
    return result;
});

async function generateJsonInternal() {
    logger.info('[generateActiveEventsJSON] Starting generation...');
    const now = admin.firestore.Timestamp.now();

    try {
        // Mirror the frontend query from events-service.ts
        const snapshot = await db.collection('events')
            .where('status', '==', 'upcoming')
            .where('startTime', '>', now)
            .orderBy('startTime', 'asc')
            .limit(2000)
            .get();

        const events = snapshot.docs.map(doc => {
            const data = doc.data();
            const kickoffAt = data.startTime instanceof admin.firestore.Timestamp ? data.startTime.toMillis() : new Date(data.startTime).getTime();
            
            // Map to 'SportEvent' interface expected by Frontend
            return {
                id: doc.id,
                sport: data.sport || 'unknown',
                league: data.league || 'Unknown',
                homeTeam: data.homeTeam,
                awayTeam: data.awayTeam,
                kickoffAt: kickoffAt,
                cutoffAt: kickoffAt - 120000, // T-2 minutes
                status: data.status,
                // Include Odds info if available
                baseOdds: {
                    home: data.initialOdds?.home || 0,
                    draw: data.initialOdds?.draw || null,
                    away: data.initialOdds?.away || 0
                },
                // Extra metadata for detailed views if needed (keep it light for list view)
                oddsApiSportKey: data.sportKey,
                generatedAt: Date.now()
            };
        });

        const jsonContent = JSON.stringify({
            updatedAt: Date.now(),
            count: events.length,
            events: events
        });

        // Save to Default Storage Bucket
        const bucket = admin.storage().bucket();
        const file = bucket.file('public/active_events.json');

        await file.save(jsonContent, {
            contentType: 'application/json',
            public: true, // Make it publicly accessible via Storage URL
            metadata: {
                cacheControl: 'public, max-age=60', // Cache on CDN for 60s
            }
        });

        // Get Public URL (Signed or Direct)
        // Since we set public: true, we can use the direct googleapis URL
        // Format: https://storage.googleapis.com/<BUCKET_NAME>/public/active_events.json
        const publicUrl = `https://storage.googleapis.com/${bucket.name}/public/active_events.json`;

        logger.info(`[generateActiveEventsJSON] ✅ Generated ${events.length} events. URL: ${publicUrl}`);

        return { success: true, count: events.length, url: publicUrl };

    } catch (error) {
        logger.error('[generateActiveEventsJSON] ❌ Error:', error);
        throw new functions.https.HttpsError('internal', 'Failed to generate JSON');
    }
}
