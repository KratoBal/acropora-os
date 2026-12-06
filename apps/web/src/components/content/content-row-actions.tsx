"use client";

import { Alert, Button, Textarea } from "@acropora/ui";
import {
  hasArticleBody,
  hasPermission,
  PERMISSIONS,
  type ContentListItem,
  type ContentMoveOption,
} from "@acropora/types";
import Link from "next/link";
import { useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { contentApi } from "@/lib/api/content";
import { ContentDetailPanel } from "./content-detail-panel";
import { contentMoveLabel } from "./content-labels";

/**
 * A CSELEKVÉS EGY SORON: lépés és hozzászólás.
 *
 * EZ A FÁJL EGYETLEN SZABÁLYT SEM TART. Nincs benne állapotnév, nincs benne
 * átmenet-tábla, és nincs benne az sem, hogy melyik lépés jóváhagyói. Mindezt a
 * sor hozza magával (`item.moves`), a szerverről, ahol mérve is van.
 *
 * MIÉRT SZÁMÍT EZ: ha a felület tartaná a listát, ugyanaz a szabály két helyen
 * állna, és a második egy nap csendben elavulna. A különbség egy olyan gombban
 * jelenne meg, ami elutasításba fut -- és a felhasználó azt tanulná meg, hogy a
 * gombok néha nem működnek.
 *
 * HÁROM DOLGOT KEZEL, AMIT A SZERVER MOND MEG:
 *
 *   1. `requiresApproval` -- jóváhagyói jog nélkül a lépés meg sem jelenik.
 *      Ez NEM a védelem: a kapu a szerveren van. Ez csak annyit tesz, hogy nem
 *      kínálunk fel valamit, amit a hívó úgysem tud végrehajtani.
 *   2. `blockedByExternalWork` -- a lépés látszik, de le van tiltva, ÉS ott áll
 *      az indok. Elrejteni rosszabb lenne: egy ütemezett poszt visszavonása
 *      valódi teendő, csak nem itt.
 *   3. az elvetés OKA kötelező, ahogy a szerveren is. Ok nélkül a gomb nem
 *      indul el, tehát a mező hiánya nem szerver-hibaként jelenik meg.
 */
/**
 * A HALK VEZÉRLŐ ALAKJA, EGY HELYEN.
 *
 * MIÉRT NEM MARADHAT KÉT PÉLDÁNYBAN: picasso mérése szerint a soron egy kiemelt
 * és három halk vezérlő álljon. A lépés-gombok a `MoveButton`-on mennek át, a
 * hozzászólás NEM -- és emiatt a súlyozás azonnal el is csúszott: „egy kiemelt,
 * kettő halk és egy közepes" lett belőle, pont az az egyenetlenség, ami ellen az
 * egész javaslat készült.
 *
 * EZ UGYANAZ AZ ALAK, mint amikor két út vezet ugyanahhoz a megjelenítéshez: a
 * változtatás az EGYIKEN fut végig, a másik csendben régi marad. A közös
 * komponens itt nem járható út (a hozzászólás nem lépés, és egy nem-lépést
 * beleerőltetni többe kerülne), a közös ÉRTÉK viszont igen.
 */
const QUIET_CONTROL = "px-1 underline underline-offset-2";

export function ContentRowActions({
  item,
  onDone,
}: {
  item: ContentListItem;
  onDone: () => void;
}) {
  const { session } = useAuth();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // MELYIK LÉPÉS KÉR SZÖVEGET, AZT A SZERVER MONDJA MEG (`move.note`), nem egy
  // állapotnév itt. Korábban `move.to === "DISCARDED"` állt ezen a helyen: egy
  // szabály-másolat a felületen, pontosan az a fajta, amit ebből a fájlból
  // szándékosan kivettünk.
  const [asking, setAsking] = useState<ContentMoveOption | null>(null);
  const [noteText, setNoteText] = useState("");
  const [commenting, setCommenting] = useState(false);
  const [comment, setComment] = useState("");
  const [reading, setReading] = useState(false);

  const token = session?.token ?? "";
  const canApprove = Boolean(
    session && hasPermission(session.user, PERMISSIONS.CONTENT_APPROVE),
  );
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.CONTENT_MANAGE),
  );

  // A MEZŐ HIÁNYÁVAL IS SZÁMOLUNK. A típus szerint mindig ott van, de az a
  // fordító ígérete: ami a dróton érkezik, azt egy régebbi szerver is
  // küldhette. Ilyenkor egyszerűen nincs lépés -- nem hasal el.
  const moves = item.moves ?? [];
  // A TÜKRÖZÖTT TÉTEL CSAK OLVASHATÓ (B alak, S0): a szerver nem ad rá lépést és nem fogad módosítást, a felület sem kínál. A hiányzó
  // `origin` (régebbi szerver) `OWN`.
  const mirrored = item.origin === "MIRROR";
  const offered = mirrored
    ? []
    : moves.filter(
        (move) => canManage && (!move.requiresApproval || canApprove),
      );

  async function run(move: ContentMoveOption, note?: string) {
    setPending(true);
    setError(null);
    try {
      await contentApi.move(token, item.id, {
        from: item.state,
        to: move.to,
        requiresApproval: move.requiresApproval,
        // A MEZŐ NEVÉT IS A SZERVER ADJA. Így ha holnap egy harmadik lépés is
        // szöveget kíván, itt semmit nem kell átírni.
        ...(note && move.note ? { [move.note.field]: note } : {}),
      });
      setAsking(null);
      setNoteText("");
      // A MEGNYITOTT RESZLET BEZARUL EGY SIKERES LEPES UTAN, es ez nem
      // takaritas.
      //
      // A panel a megnyitaskor tolt, es csak az azonositora figyel -- egy lepes
      // utan tehat a REGI allapotot mutatna tovabb: a regi lepes-listat, es a
      // felvetes nelkuli beszelgetest, holott a visszakuldes epp most irt bele
      // egyet. Aki nyitva hagyja, egy elavult kepbol dontene a kovetkezorol.
      //
      // MERVE: picasso kerdese az "Elolvasom" gomb orzojerol hozta elo. A gomb
      // maga SZANDEKOSAN nem kap `disabled={pending}` erteket (lasd ott), de a
      // kerdes rea mutatott, hogy a panel TARTALMA avul el, nem a gomb.
      setReading(false);
      onDone();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A lépés nem sikerült.",
      );
    } finally {
      setPending(false);
    }
  }

  async function submitComment() {
    if (!comment.trim()) return;
    setPending(true);
    setError(null);
    try {
      await contentApi.comment(token, item.id, comment.trim());
      setComment("");
      setCommenting(false);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "A hozzászólás nem mentődött el.",
      );
    } finally {
      setPending(false);
    }
  }

  // A HOZZÁSZÓLÁS `content.view` JOGON ÁLL, A LÉPÉS `content.manage`-en. Aki csak
  // nézhet, az tehát nem lát lépés-gombot, de hozzászólni tud -- és ez nem
  // engedmény: a lektori észrevétel pontosan attól ér valamit, hogy az is
  // leírhatja, aki magát a tételt nem mozgatja.
  if (!session) return null;

  return (
    <div className="flex w-full flex-col gap-2 sm:w-auto sm:items-end">
      <div className="flex flex-wrap items-center gap-2">
        {mirrored && item.externalUrl ? (
          <a
            href={item.externalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`${QUIET_CONTROL} text-sm`}
          >
            Megnyitás a forráson
          </a>
        ) : null}
        {offered.map((move) => (
          <MoveButton
            key={move.to}
            move={move}
            pending={pending}
            onClick={() => {
              // AMELYIK LÉPÉS SZÖVEGET KÍVÁN, AZ NEM INDUL AZONNAL: előbb
              // megnyílik a mező. A kötelezőséget a szerver őrzi; ez csak annyit
              // tesz, hogy nem futunk bele szándékosan egy elutasításba.
              if (move.note) setAsking(move);
              else void run(move);
            }}
          />
        ))}

        {/*
          A SZÖVEG ELOLVASÁSA ELŐBB ÁLL, MINT A HOZZÁSZÓLÁS, mert a sorrend a
          menetet követi: aki dönt, előbb olvas. Halkított vezérlő mind a kettő,
          ugyanabból a közös értékből.
        */}
        <Button
          variant="ghost"
          size="sm"
          className={QUIET_CONTROL}
          // AZ OLVASAS SZANDEKOSAN NEM VAR A FUTO LEPESRE, es ezert ter el a
          // tobbi vezerlotol. A `disabled={pending}` azokon all, amelyek IRNAK:
          // ket parhuzamos iras ugyanarra a tetelre valodi baj. Az olvasas nem
          // ir semmit, es epp egy futo (vagy elbukott) lepes utan a leghasznosabb
          // megnezni, mi all a tetelen. Egy orzo, ami csak a mintat koveti, itt
          // elvenne valamit, amiert cserebe semmit nem ad.
          onClick={() => setReading((open) => !open)}
        >
          {reading ? "Bezárom" : "Elolvasom"}
        </Button>

        {/*
          A CIKK TÖRZSE SAJÁT LAPON SZERKESZTHETŐ (a teljes szerkesztő), mert a
          sor alatti szakasz egy blogcikk szövegének és előnézetének szűk. A
          lépések (jóváhagyás, közzététel) továbbra is itt, a soron vannak.
        */}
        {!mirrored && hasArticleBody(item.channel) ? (
          <Link
            href={`/tartalom/${encodeURIComponent(item.id)}/cikk`}
            className={`${QUIET_CONTROL} text-sm`}
          >
            {item.channel === "VIDEO_SCRIPT"
              ? "Forgatókönyv szerkesztése"
              : "Cikk szerkesztése"}
          </Link>
        ) : null}
        {!mirrored && item.channel === "TEACHING_SOURCE" ? (
          <Link
            href={`/tartalom/${encodeURIComponent(item.id)}/forras`}
            className={`${QUIET_CONTROL} text-sm`}
          >
            Forrás szerkesztése
          </Link>
        ) : null}

        {mirrored ? null : (
          <Button
            variant="ghost"
            size="sm"
            className={QUIET_CONTROL}
            disabled={pending}
            onClick={() => setCommenting((open) => !open)}
          >
            Hozzászólás
          </Button>
        )}
      </div>

      {asking ? (
        <div className="flex w-full flex-col gap-2 rounded-lg border border-dusk-200 bg-dusk-50 p-3 sm:w-72">
          <Textarea
            aria-label={asking.note!.label}
            placeholder={asking.note!.label}
            value={noteText}
            onChange={(event) => setNoteText(event.target.value)}
          />
          <div className="flex gap-2">
            <Button
              variant={asking.to === "DISCARDED" ? "danger" : "primary"}
              size="sm"
              // SZÖVEG NÉLKÜL EL SEM INDUL. A szerver ugyanezt megtagadná, de
              // akkor a hiányzó mező szerver-hibaként jelenne meg, és a
              // felhasználó egy elrontott lépést látna egy üres mező helyett.
              disabled={pending || !noteText.trim()}
              onClick={() => void run(asking, noteText.trim())}
            >
              {contentMoveLabel(asking.to)}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={pending}
              onClick={() => {
                setAsking(null);
                setNoteText("");
              }}
            >
              Mégsem
            </Button>
          </div>
        </div>
      ) : null}

      {commenting ? (
        <div className="flex w-full flex-col gap-2 rounded-lg border border-dusk-200 bg-dusk-50 p-3 sm:w-72">
          <Textarea
            aria-label="Hozzászólás"
            placeholder="Mit kell tudni erről a tételről?"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={pending || !comment.trim()}
              onClick={() => void submitComment()}
            >
              Elküldöm
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={pending}
              onClick={() => {
                setCommenting(false);
                setComment("");
              }}
            >
              Mégsem
            </Button>
          </div>
        </div>
      ) : null}

      {/*
        A RÉSZLET CSAK AKKOR TÖLTŐDIK LE, HA VALAKI MEGNYITJA. Egy lista, ami
        minden sorhoz lekéri a szöveget és a beszélgetést, tíz sornál tíz hívást
        indít olyan adatért, amit senki nem néz meg.
      */}
      {reading ? <ContentDetailPanel id={item.id} /> : null}

      {error ? (
        <Alert
          variant="danger"
          title="A lépés nem ment át"
          description={error}
        />
      ) : null}
    </div>
  );
}

/**
 * EGY LÉPÉS GOMBJA.
 *
 * A BLOKKOLT LÉPÉS LÁTSZIK, DE NEM INDÍTHATÓ, és az indok mellette áll. A másik
 * két lehetőség rosszabb: elrejtve senki nem tudná meg, hogy van teendő, engedve
 * pedig a szerver utasítaná el, és a gomb tanítaná meg, hogy néha nem működik.
 */
function MoveButton({
  move,
  pending,
  onClick,
}: {
  move: ContentMoveOption;
  pending: boolean;
  onClick: () => void;
}) {
  const blocked = move.blockedByExternalWork;
  return (
    <span className="flex flex-col gap-1">
      <Button
        // EGY KIEMELT LÉPÉS SORONKÉNT, A TÖBBI HALKÍTVA.
        //
        // MIÉRT NEM MIND A NÉGY EGYFORMA: egy jóváhagyásra váró soron három
        // lépés-gomb áll a hozzászólás mellett, és picasso lemérte, hogy négy
        // egyforma gomb 390 pixelen két sorba törik -- ráadásul semmi nem
        // mondja meg, mit akar tőlem a rendszer.
        //
        // MELYIK A KIEMELT, AZT A SZERVER DÖNTI EL (`primary`). Ha itt dőlne
        // el, minden képernyő maga találná ki, és a második találgatás egy nap
        // szétcsúszna az elsőtől.
        variant={move.primary ? "primary" : "ghost"}
        size="sm"
        className={move.primary ? undefined : QUIET_CONTROL}
        disabled={pending || blocked !== null}
        title={blocked ?? undefined}
        onClick={onClick}
      >
        {contentMoveLabel(move.to)}
      </Button>
      {blocked ? (
        <span className="max-w-56 text-xs text-amber-700">{blocked}</span>
      ) : null}
    </span>
  );
}
