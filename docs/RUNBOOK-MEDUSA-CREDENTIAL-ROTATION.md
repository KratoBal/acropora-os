# Runbook: Medusa kulcscsere és a DB-only működés bizonyítása

Ez a lap **parancsokat** ad, nem leírást. Minden parancs a **hostról** fut (nem a
konténerből), másolható, és titok egyikben sem szerepel argumentumként.

Minden lépésnél ott áll, **mit kell látni**, és **mi cáfolná** — egy parancs,
aminek minden kimenete jónak látszik, nem bizonyíték.

**A sorrend nem cserélhető fel.** A régi kulcs visszavonása az egyetlen
visszafordíthatatlan lépés, és csak akkor következik, ha addig minden zöld.

---

## 0. A konténer neve

```bash
docker ps --format '{{.Names}}' | grep acropora-api
```

**Amit látni kell:** pontosan egy név. A továbbiakban ez a `<API>` helyén áll.
**Ami cáfol:** üres kimenet (nem fut a konténer), vagy több név (nem tudni,
melyikről beszélünk — akkor a Coolify oldalán kell megnézni, melyik a stage).

---

## 1. Kiinduló állapot, titok nélkül

```bash
docker exec <API> sh -lc 'echo "commit=${RELEASE_COMMIT_SHA:-nincs beallitva}"; echo "medusa_url=${MEDUSA_ADMIN_URL:-nincs beallitva}"'
```

**Amit látni kell:** a futó build commit SHA-ja és a Medusa cím. Egyik sem titok.
**Ami cáfol:** `nincs beallitva` a commitnál — akkor a futó build nem tudja
magáról, melyik kódból készült, és a jelentésben ezt kell írni, nem tippet.

Az env-kulcs **jelenléte** (az értéke nélkül):

```bash
docker exec <API> sh -lc 'if [ -z "${MEDUSA_ADMIN_API_KEY+x}" ]; then echo "NINCS BEALLITVA"; elif [ -z "$MEDUSA_ADMIN_API_KEY" ]; then echo "URES"; else echo "JELEN VAN, hossz: ${#MEDUSA_ADMIN_API_KEY}"; fi'
```

**Amit látni kell:** a három szó egyike. A kulcs értéke sehol nem jelenik meg; a
hossz azért van benne, mert enélkül a „jelen van" és az „üres" eset nem
különböztethető meg.
**Ami cáfol:** ha bármi más jelenik meg — például maga a kulcs —, azonnal állj meg,
és a kulcsot cseréltnek kell tekinteni.

A Beállítások oldalon (böngésző) ugyanekkor jegyezd fel: **credential source**,
**integration state**, **utolsó ellenőrzés**. A kulcs ott maszkolva látszik.

---

## 2. DB-only bizonyítás

Előfeltétel: a DB-ben érvényes kulcs van, a Beállítások szerint `source =
database`, és a próba zöld.

Az env fallback eltávolítása a stage deploymentből a Coolify felületén történik,
utána újraindítás. **A Coolify felület visszaolvasása nem bizonyíték** — a futó
folyamatot kell mérni, az 1. pont env-parancsával:

**Amit látni kell:** `NINCS BEALLITVA`.
**Ami cáfol:** `JELEN VAN` — akkor a régi konténer fut még, vagy a változás nem
került ki; ilyenkor a DB-only bizonyítás NEM indulhat el.

### Vetítés a tárolt kulccsal

```bash
docker exec <API> sh -lc 'node dist/integrations/medusa/medusa-projection.cli.js <TERMEKAZONOSITO>'
```

**Amit látni kell:**

- egy sor arról, hogy a tárolt hitelesítő adatot használja (`A tárolt hitelesítő
adatot használom (db:N)`);
- és egy eredmény-sor: `<termékazonosító>: created|updated|relinked -> <medusa id>`.

**Ami cáfol:**

- `TARTALÉK ÚT:` kezdetű sor — akkor a kulcs a környezetből jött, tehát a DB-only
  állítás nem áll, és az env eltávolítása nem sikerült;
- `A Medusa hitelesítő adat nincs beállítva.` — nincs tárolt kulcs;
- bármilyen sor, ami magát a kulcsot tartalmazza.

### Idempotencia

Futtasd le **ugyanazt** a parancsot még egyszer.

**Amit látni kell:** `updated -> <ugyanaz a medusa id>`.
**Ami cáfol:** `created ->` egy MÁSIK azonosítóval — az duplikálás, és azonnal
jelentendő.

### Relink

```bash
docker exec <API> sh -lc 'node dist/integrations/medusa/medusa-projection.cli.js --forget-link <TERMEKAZONOSITO>'
docker exec <API> sh -lc 'node dist/integrations/medusa/medusa-projection.cli.js <TERMEKAZONOSITO>'
```

**Amit látni kell:** az első parancs `leképezés törölve (1 sor)`, a második
`relinked -> <ugyanaz a medusa id>`.
**Ami cáfol:** `created ->` új azonosítóval — akkor a külső azonosító alapján nem
találta meg a meglévő terméket, és a Medusában két termék áll ugyanarról.

---

## 3. Az env fallback kontrollja (nem végállapot)

Csak akkor, ha a fenti bizonyítás megvan. A cél nem az, hogy a fallback maradjon,
hanem hogy lássuk: létezik és látszik.

1. a Beállítások oldalon **töröld** a tárolt kulcsot (`DELETE credential`);
2. az env-kulcs kerüljön vissza a deploymentbe, újraindítás;
3. futtasd a vetítést az előző parancssal.

**Amit látni kell:** a `TARTALÉK ÚT:` kezdetű sor, ÉS az eredmény-sor.
**Ami cáfol:** ha nincs `TARTALÉK ÚT` sor — akkor a tartalék néma, és az a hiba,
nem a fallback ténye.

Ezután **állítsd vissza** a tárolt kulcsot, és vedd ki újra az env-kulcsot. A kör
végállapota a DB-only.

---

## 4. Kulcscsere

1. új secret kulcs a Medusa admin felületén;
2. a Beállítások oldalon mentsd el — **ez a titok egyetlen bevitt útja**, a
   kulcs nem megy parancssorba;
3. a Beállítások szerint `source = database`, a próba zöld;
4. vetítés a 2. pont parancsával, zöld;
5. **és csak ezután** revoke a Medusa admin felületén.

### 4.1 Kulcscsere a bolt admin felülete nélkül

Ha a bolt admin felülete zárva van (`DISABLE_MEDUSA_ADMIN=true`), vagy a bolt áll,
a kulcsot az OS készíti el, és a bolt a következő indulásakor veszi át. A kulcs
értéke egyik lépésben sem jelenik meg. **Az 1. és a 3. lépés között az OS nem éri
el a boltot**, ezért a kettő egymás után, egy ülésben menjen.

1. az OS új kulcsot készít, eltárolja, és kiírja, amit a boltnak adni kell:

   ```bash
   docker exec <API> sh -lc 'node dist/integrations/medusa/medusa-key.cli.js --new'
   ```

   **Amit látni kell:** egy `SECRET_KEY_NEXT=` kezdetű sor (alatta ugyanaz csoportokra
   bontva, a futtatónak). Ez a kulcs lenyomata,
   nem a kulcs. Ha a parancs hibával áll meg, vagy a sor nem látszik, nem tudni,
   hogy az OS kulcsa új-e már: egy perc múlva újra, a megismétlés mindig
   biztonságos. Egy szándékosan letiltott Medusa-kapcsolatot ez visszakapcsol;

2. a sor értéke a bolt backendjének `SECRET_KEY_NEXT` beállításába kerül, és ott
   is maradhat: egy későbbi indulás már nem változtat semmin;
3. a bolt indítása vagy újraindítása. A naplójában ennek kell állnia:
   `Secret API keys: <N> revoked, the next one entered.` Minden más titkos kulcs
   ekkor szűnik meg, a kirakat nyilvános kulcsa nem;
4. a próba, az eredménye a Beállítások oldalon is látszik:

   ```bash
   docker exec <API> sh -lc 'node dist/integrations/medusa/medusa-key.cli.js --test'
   ```

   **Amit látni kell:** `a bolt elfogadja a kulcsot`.

**Ami cáfol:** ha a bolt a 3. lépésben nem indul el, a naplója megmondja, a
kulcscserénél állt-e meg (hibás érték, adatbázis-hiba vagy időkorlát). A
`SECRET_KEY_NEXT` kiürítése után elindul, de ilyenkor **az OS-nek nincs élő
kulcsa**: az övé új, a boltban a régiek élnek. Ezért utána az egész elölről, az 1.
lépéstől; az OS percenként egyszer készít új kulcsot. Ha másodszor sem megy: a bolt
admin felületének megnyitása, ott új titkos kulcs, és beírása a Beállítások,
Medusa kapcsolat oldalon.

A boltnak olyan változattal kell indulnia, amelyik ismeri a `SECRET_KEY_NEXT`-et.
Egy régebbi szó nélkül átlép rajta: a régi kulcsok élnek tovább, az OS-é nem.

---

## 5. A régi kulcs elutasításának ellenőrzése

**KÉT mérés, ebben a sorrendben, és az első NEM hagyható ki.** Egy `401`
önmagában nem bizonyítja, hogy a kulcs vissza van vonva: ugyanezt kapjuk akkor
is, ha a hívás ALAKJA rossz (elgépelt cím, rossz végpont, elrontott basic-auth
forma). A két eset kívülről megkülönböztethetetlen, és a második egy hamis
megnyugvás: azt hinnénk, hogy a revoke hatott, holott csak rosszul kérdeztünk.

Ezért előbb az ÚJ kulccsal mérünk, ugyanazon az úton, ugyanabban a formában. Ha
az `200`-at ad, akkor a hívás alakja bizonyítottan jó, és onnantól a régi kulcs
`401`-e a KULCSRÓL szól, nem a kérdésről.

A hívás ártalmatlan (egyetlen olvasás, `limit=1`), és a kulcs **nem** kerül sem
parancssorba, sem héj-előzménybe: a `curl` konfigurációs fájlból olvassa.

### 5.1 Kontroll az ÚJ kulccsal (előbb)

```bash
install -m 600 /dev/null /tmp/medusa-key.conf
```

Nyisd meg szerkesztővel a `/tmp/medusa-key.conf` fájlt, és írd bele:

```
url = "<MEDUSA_URL>/admin/products?limit=1"
user = "<UJ_KULCS>:"
silent
output = "/dev/null"
write-out = "%{http_code}\n"
```

A mérés:

```bash
curl --config /tmp/medusa-key.conf
```

**Amit látni kell:** `200`.
**Ami cáfol:** bármi más. Ilyenkor **a mérés nem folytatható**: nem a régi kulcs
állapotát mérnénk, hanem a saját hívásunk hibáját. Előbb a cím és a forma
javítandó, és csak utána jön az 5.2.

### 5.2 A régi kulcs (csak az 5.1 után)

Ugyanabban a fájlban cseréld ki a `user` sort a RÉGI kulcsra, és futtasd újra:

```bash
curl --config /tmp/medusa-key.conf
```

**Amit látni kell:** `401` (vagy `403`).
**Ami cáfol:** `200` — akkor a régi kulcs a revoke után is működik. Ilyenkor NE
találgass: jegyezd fel az időpontot, ismételd meg a mérést öt és tizenöt perc
múlva, és a jelentésbe a mért időzítés kerüljön.

### 5.3 A fájl törlése

```bash
shred -u /tmp/medusa-key.conf
```

**Ez akkor is fusson le, ha a mérés félbeszakad** — hiba, megszakítás, vagy mert
közbejött valami. A fájlban egy éles kulcs áll: vagy az, amit épp visszavonunk,
vagy az, amit épp élesbe állítottunk. Ha bizonytalan vagy benne, megvan-e még,
egyetlen parancs eldönti:

```bash
ls -l /tmp/medusa-key.conf
```

Ha a fájl létezik, töröld a fenti `shred` paranccsal.

## 6. Végállapot-ellenőrzés

| Amit meg kell nézni          | Hol                           | Elvárt érték      |
| ---------------------------- | ----------------------------- | ----------------- |
| credential source            | Beállítások oldal             | `database`        |
| integration state            | Beállítások oldal             | működő állapot    |
| env-kulcs a futó folyamatban | az 1. pont parancsa           | `NINCS BEALLITVA` |
| új kulcs (kontroll)          | az 5.1 parancsa               | `200`             |
| régi kulcs                   | az 5.2 parancsa               | `401` vagy `403`  |
| új kulcs                     | vetítés a 2. pont parancsával | zöld              |

Ha az env-kulcs valamilyen rollback okból bent marad, azt **dokumentálni kell**:
hogy jelen van, hogy nem aktív, és hogy mikor vehető ki. Határidő nélküli néma
fallback nem maradhat.

---

## Melléklet: a 2026-08-26-i stage kör mért eredménye

Ez a szakasz **nem** eljárás, hanem jegyzőkönyv: mi történt ténylegesen, és mi
NEM. A fenti lépések változatlanul érvényesek a következő cserére.

### Hitelesítő adat, végállapot

| Amit megnéztünk                               | Mért érték |
| --------------------------------------------- | ---------- |
| credential source normál működésben           | `database` |
| `credentialMode`                              | `DATABASE` |
| `credentialRevision`                          | `1`        |
| titkosított credential az adatbázisban        | jelen van  |
| `MEDUSA_ADMIN_API_KEY` a futó API folyamatban | **NINCS**  |
| a vetítés által kiírt kulcs-forrás            | `db:1`     |

Vagyis az env-oldali admin kulcs a normál stage működéshez **nem szükséges**.

### Vetítés: három állítás, három mérés

```
created  -> prod_01M0Z9TAYE7KV7YM3YHMR9YGF3
updated  -> prod_01M0Z9TAYE7KV7YM3YHMR9YGF3
relinked -> prod_01M0Z9TAYE7KV7YM3YHMR9YGF3
```

1. **Létrehozás a DB-ben tárolt kulcsból működik** (`created`).
2. **Az újrafuttatás nem duplikál**: ugyanaz a Medusa termék frissül (`updated`).
3. **A mapping elvesztése után ugyanaz a termék linkelődik vissza**
   (`relinked`) — a mapping-sor törlése egy sort érintett, a Medusa termék
   érintetlen maradt.

### Visszavonás: amit mértünk, és amit nem

- A régi Medusa kulcs **visszavonása megtörtént**.
- A visszavonás UTÁN az új, adatbázisban tárolt hitelesítő adattal a vetítés
  **továbbra is sikeres volt**.
- A visszavont régi kulccsal **NEM futott közvetlen HTTP kérés**, mert a régi
  kulcs nyílt szövege már nem állt rendelkezésre.

**Ezért az 5.2 lépés ebben a körben KIMARADT**, és a 6. pont táblázatának „régi
kulcs" sora ehhez a körhöz **nem mért érték**. A visszavont kulcs elutasítását
továbbra sem figyeltük meg.

Amit a kör bizonyít: a rendszer már az új hitelesítő adaton dolgozik. Amit nem:
hogy a régi kulcs elutasításra kerül. A kettő nem ugyanaz, és az elsőt nem
szabad a másodiknak nevezni.

**A következő cserénél ez egy döntéssel lezárható:** a kimenő kulcs nyílt
szövege maradjon olvasható addig, amíg az 5.1 kontroll és az 5.2 mérés le nem
futott, és csak utána semmisüljön meg.

### Titok-higiénia

A kör alatt sehol nem került elő admin secret, master key, `Authorization`
fejléc, visszafejtett hitelesítő adat, sem olyan héj-parancs, ami titkot
tartalmazott volna. A modell változatlan: a titok **egyszer** kerül be a
Beállítások felületen, és utána nem olvasható vissza.
