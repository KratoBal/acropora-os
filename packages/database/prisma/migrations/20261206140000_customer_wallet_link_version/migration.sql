-- A WALLET-LETOLTO LINKEK VEVONKENTI VISSZAVONASA (B56, task b56-wallet-visszavonas).
-- Csak egy uj oszlop alapertekkel: additiv. Meglevo sort nem ir at (PostgreSQL 11 ota egy allando alapertekes oszlop hozzaadasa nem
-- ujrairja a tablat), a regi kod az oszlopot nem ismeri es nem torik, a 0. verzio pedig a mar kiadott linkek jele: azok tovabb mukodnek.
ALTER TABLE "Customer" ADD COLUMN "walletLinkVersion" INTEGER NOT NULL DEFAULT 0;
