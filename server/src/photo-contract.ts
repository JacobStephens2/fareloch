import type { Macros } from './nutrition.js';

export interface PhotoItem extends Macros {
  name: string;
  quantity: number;
  unit: string;
}

export const maxItems = 20;
export const maxContext = 500;
export const macroFields = ['calories', 'carbsG', 'proteinG', 'fatG'] as const;

export interface PhotoAccess {
  verified: boolean;
  remaining: number;
  reset: string;
  blocked?: string;
}

export interface PhotoLimits {
  daily: number;
  monthlyCents: number;
  warningPercent: number;
}

export interface PhotoUsage {
  time: string;
  userId: number;
  model: string;
  outcome: string;
  input: number | null;
  cached: number | null;
  output: number | null;
  costMicros: number | null;
  reservedMicros: number;
}

export interface PhotoReport {
  adminId: number;
  now: string;
  limits: PhotoLimits;
  accounts: { id: number; email: string; disabled: boolean }[];
  usage: PhotoUsage[];
}
