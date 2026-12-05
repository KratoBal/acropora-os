-- A NYEREMENYJATEK HETI JELZESENEK ERTESITESI SZEREPE (kartya 31445d0f, task t-20261205-jatek-heti-jelzes).
-- Csak egy uj enum-ertek: meglevo sort nem ervel at, senkinel nincs bejelolve, a jelzes kapcsoloja (JATEK_WEEK_NOTICE_AUTO) alapbol ki van.
--
-- Az `ALTER TYPE ... ADD VALUE` ugyanabban a tranzakcioban biztonsagos, mert a migracio az uj erteket nem hasznalja DML-ben
-- (a repo eddigi enum-bovitesenek alakja, lasd 20261116220000_ticket_ai_model).
ALTER TYPE "NotificationRole" ADD VALUE 'GAME_WEEK_NOTICE';
