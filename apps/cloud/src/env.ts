export interface Env {
  DB: D1Database;
  DEVICE_RELAY: DurableObjectNamespace;
  OPERATOR_TOKEN?: string;
  ALLOWED_ORIGINS?: string;
}
