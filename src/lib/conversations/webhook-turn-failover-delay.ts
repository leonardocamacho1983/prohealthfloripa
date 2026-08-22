export const WEBHOOK_TURN_FAILOVER_GRACE_MS = 1_500;

export function webhookTurnFailoverDelayMs(delaySeconds: number): number {
  return Math.max(0, delaySeconds * 1_000) + WEBHOOK_TURN_FAILOVER_GRACE_MS;
}
