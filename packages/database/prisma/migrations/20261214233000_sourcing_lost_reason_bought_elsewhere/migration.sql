-- Balázs 2026-12-14 22:24 UTC (S2): the closing reasons offered are "vevő elállt", "nem beszerezhető", "máshol vette"; the last
-- is new. Additive, no row changes; the older values stay readable (task beszerzes-s2).
ALTER TYPE "SourcingLostReason" ADD VALUE 'BOUGHT_ELSEWHERE';
