-- TARTALOM MENUPONT, B ALAK, S2 (task tartalom-b-s2): a Facebook-tukor elso MIRROR sorai ele ket szabaly.
-- 1. A tukor kulcsa: egy kulso poszt egyszer. Egyedi index a (csatorna, kulso azonosito) paron; a NULL kulso azonosito (minden mai sor, mert
--    senki nem tolti) a PostgreSQL-ben nem utkozik, tehat a meglevo sorokon az index ures. Additiv, adatatiras nelkul.
-- 2. A tukrozott sor NEM lehet cikk, oktatoanyag vagy forgatokonyv csatornaju: azoknak a torzset MAS tabla hordja (ArticleBody, TeachingSource),
--    es az o utjaik (cikk-szerkesztes, forras-szerkesztes) a sort csak csatorna es allapot szerint vedik, az eredetet nem nezik. A megkotes
--    ezt a lyukat zarja, mielott az elso MIRROR sor megszuletik (barracuda a #3253-on). Ma minden sor OWN, tehat az ellenorzes atmegy.
-- 0. ELOSZOR EGY ERTHETO MEGALLAS: ha a tablaban mar van ket azonos (csatorna, kulso azonosito) par (a NULL-ok nem szamitanak), az index
--    epitese cryptic hibaval buknek, a migracio felutan allna, es minden tovabbi telepitest megallitana. Itt a hiba megmondja, mi a baj es mit
--    kell tenni (a duplikaltak egyiket nullazni vagy torolni, kezzel, a telepites elott). A mainen a kulso azonositot semmi nem irja, tehat
--    ez csak egy kezzel irt sorra szolna (barracuda es acrobot a #3254-en).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "ContentItem" WHERE "externalPostId" IS NOT NULL
    GROUP BY "channel", "externalPostId" HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'ContentItem has duplicate (channel, externalPostId) pairs: clear the externalPostId of all but one of each pair by hand, then deploy again (task tartalom-b-s2)';
  END IF;
END $$;
CREATE UNIQUE INDEX "ContentItem_channel_externalPostId_key" ON "ContentItem"("channel", "externalPostId");
ALTER TABLE "ContentItem" ADD CONSTRAINT "ContentItem_mirror_channel_check" CHECK ("origin" = 'OWN' OR "channel" NOT IN ('ARTICLE', 'TEACHING_SOURCE', 'VIDEO_SCRIPT'));
