export interface HeaderPair {
  key: string;
  value: string;
}

export interface HeaderRule {
  source: string;
  headers: HeaderPair[];
}

export interface PolicyOptions {
  imgSrc?: string[];
  frameSrc?: string[];
  connectSrc?: string[];
  scriptSrc?: string[];
  styleSrc?: string[];
}

export const HSTS: string;
export const REFERRER_POLICY: string;
export const FRAME_ANCESTORS: string;

export function reportOnlyPolicy(options?: PolicyOptions): string;
export function securityHeaderList(options?: PolicyOptions): HeaderPair[];
export function nextSecurityHeaders(options?: {
  policy?: PolicyOptions;
  noindexSources?: string[];
  extra?: HeaderRule[];
}): HeaderRule[];
