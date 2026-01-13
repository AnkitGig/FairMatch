
// Force Reload Trigger 1
export { placeBetRedis } from './bets/placeBetRedis';
export { ledgerWorker } from './workers/ledger';

export { cancelBetV2 } from './bets/cancelBet';
export { generateActiveEventsJSON } from './cron/generateActiveEventsJSON';

// Core Betting V2 (Cloud Run / HTTP)
export { createBetV2, fillBetV2, settleBetV2 } from './bets/compat';

// Core Betting V3 (Callable / Shadow)
export { placeBetV3 } from './bets/placeBetV3';
export { acceptBetV2 } from './bets/accept';

// Public API (Read Layer)
export { getMarketOdds } from './api/getMarketOdds';

// Workers
export { settlementProcessor } from './workers/settlementProcessor';
export { balanceSyncer } from './workers/balanceSyncer';
export { balanceGuardian } from './triggers/balanceGuardian';
export { autoTopUp } from './triggers/autoTopUp';
export { onBetCreated, onBetStatusChange } from './triggers/betTriggers';
export { reconciler } from './cron/reconciler';

export { getSystemHealth } from './admin/healthCheck';

// Admin Dashboard
export { 
  getDashboardMetrics, 
  getAdminBets, 
  getManualSettlementHistory, 
  toggleAiVerification, 
  triggerSettlementCheck,
  forceSettlement,
  getCommissionHistory,
  cleanupZombieEvents,
  getAdminBetDetails
} from './admin/dashboard';

// Phase 1: Market Aggregation
export { aggregateMarket } from './triggers/aggregateMarket';

// Phase 2: Settlement V3 (Side-by-Side)
export { settlementDispatcherV3 } from './triggers/settlementDispatcherV3';
export { settlementWorkerV3 } from './workers/settlementWorkerV3';

// Phase 3: Consistency
export { consistencySweeper } from './cron/consistencySweeper';

export { resetProject } from './admin/resetProject';
export { auditTool } from './admin/auditTool';

// Live Updates & Settlement Triggers (Plan Quirúrgico)
export { updateLiveScores } from './cron/updateLiveScores';
export { syncEventsFromOddsApi as syncEvents } from './cron/syncEvents';
export { onEventStatusUpdate } from './triggers/eventTriggers';
export { sweeper } from './cron/sweeper';

// Event Resolution (Manual/Admin)
export { resolveMarket } from './events/resolveMarket';

// Payments
export { createDeposit, nowPaymentsWebhook, requestWithdrawal } from './payments/nowpayments';



