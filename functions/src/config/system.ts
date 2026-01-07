export const SYSTEM_CONFIG = {
  FEES: {
    COMMISSION_RATE: 0.09, // 9%
    TREASURY_USER_ID: "test_admin_1765172206444" // Hardcoded for eltubo48@gmail.com
  },
  RULES: {
    MARKET_CLOSURE_MINUTES: 2, // Cierre 2 min antes
    MIN_STAKE_USDT: 1,
    MAX_STAKE_USDT: 1000
  },
  TIMEOUTS: {
    IDEMPOTENCY_TTL_DAYS: 7,
    SETTLEMENT_CHUNK_SIZE: 400,
    MARKET_CLOSER_BATCH_SIZE: 400
  },
  AI: {
    ENABLED_BY_DEFAULT: true,
    CONFIDENCE_THRESHOLD_AUTO: 0.98, // 98% confianza para auto-pagar
    CONFIDENCE_THRESHOLD_MANUAL: 0.70, // 70% para enviar a revisión
    MAX_GOOGLE_SOURCES: 5
  }
};
