import { z } from 'zod';

export const BetSchema = z.object({
    eventId: z.string().min(1, "Event ID is required"),
    selection: z.string().min(1, "Selection is required"), // e.g., "home", "away", "draw"
    side: z.enum(['back', 'lay']),
    stake: z.number().positive("Stake must be positive"),
    odds: z.number().min(1.01, "Odds must be at least 1.01"),
    mode: z.enum(['real', 'virtual']).optional().default('virtual'), // Added Mode Support
    requestId: z.string().optional(), // Added for Idempotency Parity
});

export type BetRequest = z.infer<typeof BetSchema>;
