-- TARTALOM MENUPONT, B ALAK, S2 (task tartalom-b-s2): a Facebook-tukor elso MIRROR sorai ele ket szabaly.
-- 1. A tukor kulcsa: egy kulso poszt egyszer. Egyedi index a (csatorna, kulso azonosito) paron; a NULL kulso azonosito (minden mai sor, mert
--    senki nem tolti) a PostgreSQL-ben nem utkozik, tehat a meglevo sorokon az index ures. Additiv, adatatiras nelkul.
-- 2. A tukrozott sor NEM lehet cikk, oktatoanyag vagy forgatokonyv csatornaju: azoknak a torzset MAS tabla hordja (ArticleBody, TeachingSource),
--    es az o utjaik (cikk-szerkesztes, forras-szerkesztes) a sort csak csatorna es allapot szerint vedik, az eredetet nem nezik. A megkotes
--    ezt a lyukat zarja, mielott az elso MIRROR sor megszuletik (barracuda a #3253-on). Ma minden sor OWN, tehat az ellenorzes atmegy.
CREATE UNIQUE INDEX "ContentItem_channel_externalPostId_key" ON "ContentItem"("channel", "externalPostId");
ALTER TABLE "ContentItem" ADD CONSTRAINT "ContentItem_mirror_channel_check" CHECK ("origin" = 'OWN' OR "channel" NOT IN ('ARTICLE', 'TEACHING_SOURCE', 'VIDEO_SCRIPT'));
