import * as admin from 'firebase-admin';

// ==========================================
// DOMAIN TYPES - CENTRALIZED DEFINITIONS
// ==========================================

export type Selection = 'home' | 'draw' | 'away';
export type Side = 'BACK' | 'LAY';
export type BetMode = 'REAL' | 'VIRTUAL';
export type BetStatus = 'open' | 'matched' | 'partially_matched' | 'settled' | 'cancelled';
export type EventStatus = 'SCHEDULED' | 'IN_PLAY' | 'COMPLETED' | 'CANCELLED';

export interface User {
  uid: string;
  email: string;
  displayName?: string;
  photoURL?: string;
  
  // Balances
  balanceMicro: number;        // Real USDT (x1,000,000)
  virtualBalanceMicro: number; // Virtual Money
  
  // Metadata
  createdAt: admin.firestore.Timestamp | admin.firestore.FieldValue;
  updatedAt: admin.firestore.Timestamp | admin.firestore.FieldValue;
  lastLoginAt?: admin.firestore.Timestamp | admin.firestore.FieldValue;
  
  // Roles/Permissions
  isAdmin?: boolean;
  isTreasury?: boolean;
}

export interface Bet {
  id: string;
  userId: string;
  eventId: string;
  
  // Core Bet Data
  selection: Selection;
  side: Side;
  odds: number;
  stakeMicro: number;      // Original Stake
  remainingMicro: number;  // Unmatched Stake
  liabilityMicro?: number; // Calculated Liability (for LAY)
  
  // Configuration
  mode: BetMode;
  allowPartial: boolean;
  
  // State
  status: BetStatus;
  
  // Timestamps
  createdAt: admin.firestore.Timestamp | admin.firestore.FieldValue;
  updatedAt: admin.firestore.Timestamp | admin.firestore.FieldValue;
  matchedAt?: admin.firestore.Timestamp | admin.firestore.FieldValue;
  cancelledAt?: admin.firestore.Timestamp | admin.firestore.FieldValue;
  settledAt?: admin.firestore.Timestamp | admin.firestore.FieldValue;
  kickoffAt?: number; // Unix timestamp in seconds
  
  // Settlement Info
  eventResult?: Selection;
  result?: 'won' | 'lost' | 'void';
  profitMicro?: number;
  payoutMicro?: number;
  cancellationReason?: string;
  
  // Legacy / Compat
  fillId?: string; // For 1:1 matches
}

export interface Fill {
  id: string;
  eventId: string;
  
  // Relationships
  betId_maker: string;
  betId_taker: string;
  makerUserId: string;
  takerUserId: string;
  
  // Match Details
  makerSide: Side;
  takerSide: Side;
  selection: Selection;
  odds: number;
  matchedStakeMicro: number;
  
  // Context
  mode: BetMode;
  status: 'open' | 'settled' | 'voided';
  
  // Timestamps
  createdAt: admin.firestore.Timestamp | admin.firestore.FieldValue;
  settledAt?: admin.firestore.Timestamp | admin.firestore.FieldValue;
  
  // Settlement Results
  winner?: string; // User ID
  loser?: string;  // User ID
  grossWinMicro?: number;
  commissionMicro?: number;
  netWinMicro?: number;
}

export interface SportsEvent {
  id: string;
  
  // Teams
  homeTeam: string;
  awayTeam: string;
  league?: string;
  sport: string;
  
  // Timing
  startTime: admin.firestore.Timestamp | { seconds: number, nanoseconds: number };
  
  // Status
  status: EventStatus;
  marketClosed: boolean;
  
  // Result
  winner?: Selection;
  score?: string; // e.g. "2-1"
  
  // Metadata
  oddsApiSportKey?: string;
  createdAt: admin.firestore.Timestamp | admin.firestore.FieldValue;
  updatedAt: admin.firestore.Timestamp | admin.firestore.FieldValue;
  settledAt?: admin.firestore.Timestamp | admin.firestore.FieldValue;
  
  // AI Verification Data (New)
  aiVerification?: {
    verified: boolean;
    confidence: number; // 0-100
    source?: string;
    lastCheckedAt?: admin.firestore.Timestamp;
    aiAnalysis?: string;
  };
}

export interface SystemSettings {
  // Feature Flags
  aiVerificationEnabled: boolean; // ✅ The toggle requested
  maintenanceMode: boolean;
  
  // Fees
  commissionRate: number;
  
  // Limits
  minStakeMicro: number;
  maxStakeMicro: number;
}

// Zod Schemas will be defined in a separate file or alongside if needed, 
// but for now we keep pure interfaces here.
