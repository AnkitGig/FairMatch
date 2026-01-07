// Conversiones micro-USDT
export function toMicro(usdt: number): number {
  return Math.floor(usdt * 1_000_000);
}

export function fromMicro(micro: number): number {
  return micro / 1_000_000;
}

export function formatUSDT(micro: number): string {
  return fromMicro(micro).toFixed(2);
}

// Formatear odds (cuotas)
export function formatOdds(odds: number): string {
  return odds.toFixed(2);
}

// Cálculo de liability: stake * (odds - 1)
export function calculateLiability(stake: number, odds: number): number {
  return stake * (odds - 1);
}

// Cálculo de ganancia potencial
export function calculatePotentialWin(stake: number, odds: number): number {
  return stake * (odds - 1);
}

// Validación de odds
export function validateOdds(odds: number): boolean {
  return odds >= 1.01 && odds <= 50;
}

// Calcular odds máximas permitidas (500% de base, cap 50)
export function getMaxOdds(baseOdds: number): number {
  return Math.min(50, Number((baseOdds * 5).toFixed(2)));
}

// Verificar si un evento está dentro de T-2 (120s antes del kickoff)
export function isBeforeCutoff(cutoffAt: number): boolean {
  return Date.now() < cutoffAt;
}

// Verificar si un evento está en ventana de 15 días
export function isWithin15Days(kickoffAt: number): boolean {
  const now = Date.now();
  const fifteenDays = 15 * 24 * 60 * 60 * 1000;
  return kickoffAt >= now && kickoffAt <= now + fifteenDays;
}

// Calcular comisión (9% sobre ganancia del ganador)
export function calculateCommission(winAmount: number): number {
  return Math.floor(winAmount * 0.09);
}

// Calcular payout para el creador (A gana)
export function calculatePayoutCreator(
  stakeMicro: number,
  liabilityMicro: number
): { payout: number; fee: number } {
  const fee = calculateCommission(liabilityMicro);
  const payout = stakeMicro + (liabilityMicro - fee);
  return { payout, fee };
}

// Calcular payout para el tomador (B gana)
export function calculatePayoutTaker(
  stakeMicro: number,
  liabilityMicro: number
): { payout: number; fee: number } {
  const fee = calculateCommission(stakeMicro);
  const payout = liabilityMicro + (stakeMicro - fee);
  return { payout, fee };
}

// Formatear fecha/hora para mostrar
export function formatKickoff(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const diffMs = timestamp - now.getTime();
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffDays = Math.floor(diffHours / 24);

  if (diffDays > 1) {
    return `${diffDays} días`;
  } else if (diffHours > 1) {
    return `${diffHours} horas`;
  } else {
    const diffMins = Math.floor(diffMs / (1000 * 60));
    return `${diffMins} min`;
  }
}

// Generar ID único
export function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}