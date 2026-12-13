import { useEffect, useRef, useState } from "react";
import { ChevronDown, Minus, Undo2 } from "lucide-react";

import { cn } from "@/lib/utils";
import { hasShiftOverride, type DayOverride } from "@/lib/overrides";
import {
  autoBreakMin,
  formatHours,
  grossMinutes,
  LEAVE_MAX_MIN,
  LEAVE_STEP_MIN,
  minutesToTime,
  netMinutes,
  shiftWithLeave,
  shiftWithOvertime,
  toMinutes,
  type DayData,
  type Leave,
  type LeaveKind,
  type Overtime,
  type OvertimeSide,
} from "@/lib/shifts";

type Panel = "closed" | "edit" | "ot" | "leave" | "holiday";
/** `brk`: pausa scelta a mano (0, 30 o 60 minuti); assente = regola automatica. */
type ShiftDraft = { rest: boolean; start: string; end: string; brk?: number };
type OtDraft = { side: OvertimeSide | "all"; dur: string };
type LeaveDraft = { all: boolean; start: string; end: string; kind: LeaveKind; dur: string };

function draftFromShift(override: DayOverride | undefined, fileShift: DayData): ShiftDraft {
  if (override && hasShiftOverride(override)) {
    if (override.rest) return { rest: true, start: "", end: "" };
    return { rest: false, start: override.start ?? "", end: override.end ?? "", brk: override.brk };
  }
  if (!fileShift) return { rest: false, start: "", end: "" };
  const s = toMinutes(fileShift.start);
  const e = toMinutes(fileShift.end);
  return {
    rest: false,
    start: s === null ? "" : minutesToTime(s),
    end: e === null ? "" : minutesToTime(e),
  };
}

/**
 * Nuovo straordinario: durata a zero; lato "dopo" per i turni di apertura (inizio entro l'orario di
 * apertura del giorno, `openMin`), "prima" per gli altri.
 */
function otDraftFrom(ot: Overtime | undefined, ordinary: DayData, openMin: number): OtDraft {
  if (ot) return ot.side === "all" ? { side: "all", dur: "00:00" } : { side: ot.side, dur: minutesToTime(ot.min) };
  const start = ordinary ? toMinutes(ordinary.start) : null;
  return { side: start !== null && start <= openMin ? "after" : "before", dur: "00:00" };
}

function leaveDraftFrom(leave: Leave | undefined): LeaveDraft {
  // Inizio e fine partono da 00:00 (così il selettore non si apre sull'ora attuale); 00:00–00:00 vale "non ancora inserito".
  if (!leave) return { all: false, start: "00:00", end: "00:00", kind: "rol", dur: "00:00" };
  if ("min" in leave) return { all: false, start: "00:00", end: "00:00", kind: leave.kind, dur: minutesToTime(leave.min) };
  if ("all" in leave) return { all: true, start: "00:00", end: "00:00", kind: leave.kind ?? "rol", dur: "00:00" };
  return { all: false, start: leave.start, end: leave.end, kind: "rol", dur: "00:00" };
}

const cardClass =
  "ios-card glass rounded-[28px] p-5";
const collapsedClass =
  "ios-card glass relative flex min-h-[64px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-[20px] px-1.5 py-1.5 text-center leading-tight text-foreground disabled:opacity-40";
const inputClass =
  "box-border flex h-11 w-full min-w-0 max-w-full appearance-none items-center rounded-xl border border-border bg-clip-padding px-3 py-0 text-left text-[17px] leading-none text-foreground [-webkit-appearance:none] [&::-webkit-date-and-time-value]:m-0 [&::-webkit-date-and-time-value]:text-left";

/**
 * Finestre sotto "Apertura/Chiusura": "Modifica" (orario ordinario a mano), "Straordinario"
 * (ore aggiunte prima o dopo l'ordinario) e "Ferie e ROL" (tutto il turno, oppure una fascia
 * a inizio o fine turno). Chiuse, le prime due stanno affiancate a metà larghezza e la terza sotto,
 * a tutta larghezza; aprendone una occupa tutta la larghezza e le altre scompaiono (così non serve scorrere).
 * Straordinario e ROL non stanno insieme nello stesso giorno. Va montata con una `key` diversa per ogni
 * giorno/nominativo, così riparte chiusa.
 */
export function DayEditPanels({
  subtitle,
  fileShift,
  ordinary,
  openMin,
  override,
  accent,
  accentText,
  onSaveShift,
  onResetShift,
  onSaveOvertime,
  onRemoveOvertime,
  onSaveLeave,
  onRemoveLeave,
  onOpenChange,
}: {
  subtitle: string;
  /** Turno scritto nel file (null se il giorno è vuoto). */
  fileShift: DayData;
  /** Orario ordinario attuale (file o modificato a mano), senza straordinario; null se a riposo. */
  ordinary: DayData;
  /** Orario di apertura del giorno in minuti (Orari di esercizio): decide il lato proposto per lo straordinario. */
  openMin: number;
  override: DayOverride | undefined;
  accent: string;
  accentText: string;
  onSaveShift: (shift: ShiftDraft) => void;
  onResetShift: () => void;
  onSaveOvertime: (ot: Overtime) => void;
  onRemoveOvertime: () => void;
  onSaveLeave: (leave: Leave) => void;
  onRemoveLeave: () => void;
  /** Avvisa il pop-up quando un pannello si apre o si chiude (la scheda Apertura/Chiusura si riduce). */
  onOpenChange?: (open: boolean) => void;
}) {
  const [panel, setPanel] = useState<Panel>("closed");
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    onOpenChange?.(panel !== "closed");
    return () => onOpenChange?.(false);
  }, [panel, onOpenChange]);
  const [draft, setDraft] = useState<ShiftDraft>(() => draftFromShift(override, fileShift));
  const [otDraft, setOtDraft] = useState<OtDraft>(() => otDraftFrom(override?.ot, ordinary, openMin));
  const [leaveDraft, setLeaveDraft] = useState<LeaveDraft>(() => leaveDraftFrom(override?.perm));
  // Con "Intero turno" attivo, toccando Salva si sceglie se è ferie o ROL.
  const [choosingKind, setChoosingKind] = useState(false);
  // Festivo: con "Altro" si mostra l'elenco delle ore invece dei pulsanti 6 e 8.
  const [holidayOther, setHolidayOther] = useState(false);

  const shiftModified = hasShiftOverride(override);
  const hasOt = !!override?.ot;
  const hasLeave = !!override?.perm;
  // Giorno festivo: solo in un giorno vuoto, con le sole ore (contano nel totale della settimana).
  const isHoliday = !!override?.perm && "min" in override.perm && override.perm.kind === "festivo";
  // Straordinario e ROL si escludono a vicenda; lo straordinario vuole un turno. Le ferie/ROL si possono
  // inserire anche in un giorno vuoto (solo ore), ma non se è segnato "a riposo".
  const canOvertime = !!ordinary && !hasLeave;
  const leaveOnly = !ordinary;
  const canLeave = leaveOnly ? !override?.rest && !isHoliday : !hasOt;
  const canHoliday = leaveOnly && !override?.rest && (!hasLeave || isHoliday);

  const openEdit = () => {
    setDraft(draftFromShift(override, fileShift));
    setPanel("edit");
  };
  const openOt = () => {
    if (!canOvertime) return;
    setOtDraft(otDraftFrom(override?.ot, ordinary, openMin));
    setPanel("ot");
  };
  const openLeave = () => {
    if (!canLeave) return;
    setLeaveDraft(leaveDraftFrom(override?.perm));
    setChoosingKind(false);
    setPanel("leave");
  };
  const openHoliday = () => {
    if (!canHoliday) return;
    setLeaveDraft(leaveDraftFrom(override?.perm));
    setHolidayOther(false);
    setPanel("holiday");
  };
  const close = () => setPanel("closed");

  /** Scelta Ferie / ROL che compare toccando Salva per un giorno intero o per un giorno vuoto. */
  const kindChooser = (onPick: (k: LeaveKind) => void) => (
            <div className="flex flex-col gap-2.5" role="group" aria-label="Tipo di assenza">
              <div className="text-[15px] font-semibold text-foreground">Che tipo di assenza è?</div>
              <div className="flex gap-2">
                {(["ferie", "rol"] as const).map((k) => {
                  const on = leaveDraft.kind === k;
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() => {
                        onPick(k);
                        close();
                      }}
                      className={cn(
                        "min-h-11 flex-1 rounded-xl text-[15px] font-semibold",
                        on ? undefined : "border border-border text-foreground",
                      )}
                      style={on ? { backgroundColor: accent, color: accentText } : undefined}
                    >
                      {k === "ferie" ? "Ferie" : "ROL"}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => setChoosingKind(false)}
                className="min-h-11 w-full rounded-xl border border-border text-[15px] text-foreground"
              >
                Indietro
              </button>
            </div>
  );

  if (panel === "closed") {
    // Tre pulsanti sulla stessa riga: testo più piccolo e freccia sotto il nome ("Ferie e ROL" può andare su due righe).
    return (
      <div className="flex gap-2">
        <button type="button" onClick={openEdit} aria-expanded={false} className={collapsedClass}>
          <span className="text-[13px] font-semibold">Modifica</span>
          {shiftModified && (
            <span
              role="img"
              aria-label="Turno modificato"
              className="absolute right-2 top-2 size-2 rounded-full"
              style={{ backgroundColor: accent }}
            />
          )}
          <ChevronDown className="size-3.5 shrink-0" />
        </button>
        <button
          type="button"
          onClick={leaveOnly ? openHoliday : openOt}
          disabled={leaveOnly ? !canHoliday : !canOvertime}
          aria-expanded={false}
          className={collapsedClass}
        >
          <span className="text-[13px] font-semibold">{leaveOnly ? "Festivo" : "Straordinario"}</span>
          {(leaveOnly ? isHoliday : hasOt) && (
            <span
              role="img"
              aria-label={leaveOnly ? "Giorno festivo" : "Con straordinario"}
              className="absolute right-2 top-2 size-2 rounded-full"
              style={{ backgroundColor: accent }}
            />
          )}
          <ChevronDown className="size-3.5 shrink-0" />
        </button>
        <button
          type="button"
          onClick={openLeave}
          disabled={!canLeave}
          aria-expanded={false}
          className={collapsedClass}
        >
          <span className="text-[13px] font-semibold">Ferie e ROL</span>
          {hasLeave && !isHoliday && (
            <span
              role="img"
              aria-label="Con ferie o ROL"
              className="absolute right-2 top-2 size-2 rounded-full"
              style={{ backgroundColor: accent }}
            />
          )}
          <ChevronDown className="size-3.5 shrink-0" />
        </button>
      </div>
    );
  }

  if (panel === "edit") {
    const s = toMinutes(draft.start);
    const e = toMinutes(draft.end);
    const timesOk = s !== null && e !== null && draft.start !== draft.end;
    const valid = draft.rest || timesOk;
    // Pausa pranzo: se non è stata scelta a mano vale la regola automatica (oltre 8h lorde, 1h).
    const gross = s !== null && e !== null ? grossMinutes(s, e) : 0;
    const autoBrk = autoBreakMin(gross);
    const brk = draft.brk ?? autoBrk;
    const info = draft.rest
      ? "Il giorno resterà senza turno."
      : timesOk
        ? `Ore lavorate: ${formatHours(netMinutes(s, e, brk))}`
        : "Inserisci inizio e fine del turno.";
    const infoNote = !draft.rest && timesOk && brk > 0 ? `(${formatHours(gross)} − pausa ${brk === 30 ? "30 min" : "1h"})` : "";
    const toggleBrk = (value: 30 | 60) => setDraft({ ...draft, brk: brk === value ? 0 : value });
    const breakSwitch = (value: 30 | 60, label: string) => (
      <span className="inline-flex items-center gap-2">
        <span id={`shift-brk-${value}`} className="text-[13px] text-muted-foreground">
          {label}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={brk === value}
          aria-labelledby={`shift-brk-${value}`}
          onClick={() => toggleBrk(value)}
          className="relative h-8 w-[52px] shrink-0 rounded-full"
          style={{ backgroundColor: brk === value ? accent : "var(--app-switch-off)" }}
        >
          <span
            className="absolute top-[3px] size-[26px] rounded-full bg-white shadow"
            style={{ left: brk === value ? 23 : 3 }}
          />
        </button>
      </span>
    );

    return (
      <div ref={cardRef} className={cardClass}>
        <button
          type="button"
          onClick={close}
          aria-expanded
          className="flex w-full items-center justify-between gap-2 rounded-md text-left text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <h3 className="text-lg font-semibold">Modifica turno</h3>
          <span className="inline-flex items-center gap-2.5">
            {shiftModified && (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="size-2 rounded-full" style={{ backgroundColor: accent }} />
                Modificato
              </span>
            )}
            <ChevronDown className="size-5 shrink-0 rotate-180" />
          </span>
        </button>

        <div className="mt-1 flex flex-col gap-3">
          <div className="text-base text-muted-foreground">{subtitle}</div>

          <div className={cn("grid grid-cols-2 gap-2.5", draft.rest && "pointer-events-none opacity-40")}>
            <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
              Inizio
              <input
                type="time"
                value={draft.start}
                onChange={(ev) => setDraft({ ...draft, start: ev.target.value })}
                className={inputClass}
                style={{ backgroundColor: "var(--glass-chip)" }}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
              Fine
              <input
                type="time"
                value={draft.end}
                onChange={(ev) => setDraft({ ...draft, end: ev.target.value })}
                className={inputClass}
                style={{ backgroundColor: "var(--glass-chip)" }}
              />
            </label>
          </div>

          <div className={cn("flex min-h-11 items-center justify-between gap-3", draft.rest && "pointer-events-none opacity-40")}>
            <span className="text-[15px] text-foreground">Pausa pranzo</span>
            <span className="inline-flex items-center gap-3">
              {breakSwitch(30, "30 min")}
              {breakSwitch(60, "1 h")}
            </span>
          </div>

          <div className="flex min-h-11 items-center justify-between gap-3">
            <span id="shift-rest-label" className="text-[15px] text-foreground">
              Nessun turno (a riposo)
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={draft.rest}
              aria-labelledby="shift-rest-label"
              onClick={() => setDraft({ ...draft, rest: !draft.rest })}
              className="relative h-8 w-[52px] shrink-0 rounded-full"
              style={{ backgroundColor: draft.rest ? accent : "var(--app-switch-off)" }}
            >
              <span
                className="absolute top-[3px] size-[26px] rounded-full bg-white shadow"
                style={{ left: draft.rest ? 23 : 3 }}
              />
            </button>
          </div>

          <div className="min-h-5 text-sm text-muted-foreground">
            {info}
            {infoNote && <span className="ml-1.5 text-xs">{infoNote}</span>}
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={close}
              className="min-h-11 flex-1 rounded-xl border border-border text-[15px] text-foreground"
            >
              Annulla
            </button>
            <button
              type="button"
              disabled={!valid}
              onClick={() => {
                onSaveShift(draft.rest ? { rest: true, start: "", end: "" } : { ...draft, brk: draft.brk !== undefined && draft.brk !== autoBrk ? draft.brk : undefined });
                close();
              }}
              className="min-h-11 flex-1 rounded-xl text-[15px] font-semibold disabled:opacity-40"
              style={{ backgroundColor: accent, color: accentText }}
            >
              Salva
            </button>
          </div>

          {shiftModified && (
            <button
              type="button"
              onClick={() => {
                onResetShift();
                close();
              }}
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-border text-[15px] text-foreground"
            >
              <Undo2 className="size-[18px]" aria-hidden="true" />
              Ripristina turno originale
            </button>
          )}
        </div>
      </div>
    );
  }

  if (panel === "holiday" && leaveOnly) {
    // Giorno festivo: di solito 6 o 8 ore (pulsanti); con "Altro" 4, 5, 7 o 9 ore (pulsanti).
    const durMin = toMinutes(leaveDraft.dur);
    const durValid = durMin !== null && durMin > 0 && durMin <= LEAVE_MAX_MIN && durMin % LEAVE_STEP_MIN === 0;
    const quick = durMin === 6 * 60 || durMin === 8 * 60;
    const showList = holidayOther || (durValid && !quick);
    const options = [4 * 60, 5 * 60, 7 * 60, 9 * 60];
    const pick = (m: number) => {
      setHolidayOther(false);
      setLeaveDraft({ ...leaveDraft, dur: minutesToTime(m) });
    };
    const choiceClass = "min-h-11 flex-1 rounded-xl text-[15px] font-semibold";
    const choiceStyle = (on: boolean) => (on ? { backgroundColor: accent, color: accentText } : undefined);
    return (
      <div ref={cardRef} className={cardClass}>
        <button
          type="button"
          onClick={close}
          aria-expanded
          className="flex w-full items-center justify-between gap-2 rounded-md text-left text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <h3 className="text-lg font-semibold">Festivo</h3>
          <span className="inline-flex items-center gap-2.5">
            {isHoliday && (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="size-2 rounded-full" style={{ backgroundColor: accent }} />
                Aggiunto
              </span>
            )}
            <ChevronDown className="size-5 shrink-0 rotate-180" />
          </span>
        </button>

        <div className="mt-1 flex flex-col gap-3">
          <div className="text-base text-muted-foreground">{subtitle}</div>

          <div className="flex gap-2" role="group" aria-label="Ore del giorno festivo">
            <button type="button" onClick={() => pick(6 * 60)} className={cn(choiceClass, (durMin !== 6 * 60 || showList) && "border border-border text-foreground")} style={choiceStyle(durMin === 6 * 60 && !showList)}>
              6 ore
            </button>
            <button type="button" onClick={() => pick(8 * 60)} className={cn(choiceClass, (durMin !== 8 * 60 || showList) && "border border-border text-foreground")} style={choiceStyle(durMin === 8 * 60 && !showList)}>
              8 ore
            </button>
            <button type="button" onClick={() => setHolidayOther(true)} className={cn(choiceClass, !showList && "border border-border text-foreground")} style={choiceStyle(showList)}>
              Altro
            </button>
          </div>

          {showList && (
            <div className="flex gap-2" role="group" aria-label="Altre ore del giorno festivo">
              {options.map((m) => {
                const on = durMin === m;
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setLeaveDraft({ ...leaveDraft, dur: minutesToTime(m) })}
                    className={cn(choiceClass, !on && "border border-border text-foreground")}
                    style={choiceStyle(on)}
                  >
                    {m / 60} ore
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={close}
              className="min-h-11 flex-1 rounded-xl border border-border text-[15px] text-foreground"
            >
              Annulla
            </button>
            <button
              type="button"
              disabled={!durValid}
              onClick={() => {
                if (durValid && durMin !== null) {
                  onSaveLeave({ min: durMin, kind: "festivo" });
                  close();
                }
              }}
              className="min-h-11 flex-1 rounded-xl text-[15px] font-semibold disabled:opacity-40"
              style={{ backgroundColor: accent, color: accentText }}
            >
              Salva
            </button>
          </div>

          {isHoliday && (
            <button
              type="button"
              onClick={() => {
                onRemoveLeave();
                close();
              }}
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-border text-[15px] text-foreground"
            >
              <Minus className="size-[18px]" aria-hidden="true" />
              Rimuovi festivo
            </button>
          )}
        </div>
      </div>
    );
  }

  if (panel === "leave" && leaveOnly) {
    // Giorno senza turno: servono solo le ore (da 30 minuti fino a 12 ore), non gli orari.
    const durMin = toMinutes(leaveDraft.dur);
    const durValid = durMin !== null && durMin > 0 && durMin <= LEAVE_MAX_MIN && durMin % LEAVE_STEP_MIN === 0;
    const durInfo =
      durMin === null || durMin === 0
        ? "Inserisci le ore di ferie o ROL."
        : durMin > LEAVE_MAX_MIN
          ? "Al massimo 12 ore."
          : durMin % LEAVE_STEP_MIN !== 0
            ? "Le ore vanno inserite a passi di 30 minuti."
            : `Ore di ferie o ROL: ${formatHours(durMin)}`;
    return (
      <div ref={cardRef} className={cardClass}>
        <button
          type="button"
          onClick={close}
          aria-expanded
          className="flex w-full items-center justify-between gap-2 rounded-md text-left text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <h3 className="text-lg font-semibold">Ferie e ROL</h3>
          <span className="inline-flex items-center gap-2.5">
            {hasLeave && (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="size-2 rounded-full" style={{ backgroundColor: accent }} />
                Aggiunto
              </span>
            )}
            <ChevronDown className="size-5 shrink-0 rotate-180" />
          </span>
        </button>

        <div className="mt-1 flex flex-col gap-3">
          <div className="text-base text-muted-foreground">{subtitle}</div>

          <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
            Inserisci le ore di ferie o ROL (ore e minuti)
            <input
              type="time"
              step={LEAVE_STEP_MIN * 60}
              value={leaveDraft.dur}
              onChange={(ev) => setLeaveDraft({ ...leaveDraft, dur: ev.target.value })}
              className={inputClass}
              style={{ backgroundColor: "var(--glass-chip)" }}
            />
          </label>

          <div className="min-h-5 text-sm text-muted-foreground">{durInfo}</div>

          {choosingKind ? (
            kindChooser((k) => {
              if (durValid && durMin !== null) onSaveLeave({ min: durMin, kind: k });
            })
          ) : (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={close}
                className="min-h-11 flex-1 rounded-xl border border-border text-[15px] text-foreground"
              >
                Annulla
              </button>
              <button
                type="button"
                disabled={!durValid}
                onClick={() => setChoosingKind(true)}
                className="min-h-11 flex-1 rounded-xl text-[15px] font-semibold disabled:opacity-40"
                style={{ backgroundColor: accent, color: accentText }}
              >
                Salva
              </button>
            </div>
          )}

          {hasLeave && (
            <button
              type="button"
              onClick={() => {
                onRemoveLeave();
                close();
              }}
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-border text-[15px] text-foreground"
            >
              <Minus className="size-[18px]" aria-hidden="true" />
              Rimuovi ferie o ROL
            </button>
          )}
        </div>
      </div>
    );
  }

  if (panel === "leave") {
    const ordStartMin = ordinary ? toMinutes(ordinary.start) : null;
    const ordEndMin = ordinary ? toMinutes(ordinary.end) : null;
    const ordHours = ordStartMin !== null && ordEndMin !== null ? formatHours(netMinutes(ordStartMin, ordEndMin, ordinary?.brk)) : "";
    const draftLeave: Leave | null = leaveDraft.all
      ? { all: true }
      : leaveDraft.start && leaveDraft.end && !(leaveDraft.start === "00:00" && leaveDraft.end === "00:00")
        ? { start: leaveDraft.start, end: leaveDraft.end }
        : null;
    // Il ROL vale solo se coincide con l'inizio o con la fine del turno: lo decide shiftWithLeave.
    const result = draftLeave && ordinary ? shiftWithLeave(ordinary, draftLeave) : null;
    const leaveValid = !!result?.leave;
    const leaveInfo = leaveDraft.all
      ? `Tutto il turno (${ordHours}) sarà ferie o ROL.`
      : !draftLeave
        ? "Inserisci inizio e fine del ROL."
        : !leaveValid
          ? "Il ROL deve cominciare con il turno oppure finire con il turno."
          : `Ore di ROL: ${formatHours(result!.leave!.min)} · Ore lavorate: ${result!.total ?? ""}`;

    return (
      <div ref={cardRef} className={cardClass}>
        <button
          type="button"
          onClick={close}
          aria-expanded
          className="flex w-full items-center justify-between gap-2 rounded-md text-left text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <h3 className="text-lg font-semibold">Ferie e ROL</h3>
          <span className="inline-flex items-center gap-2.5">
            {hasLeave && (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className="size-2 rounded-full" style={{ backgroundColor: accent }} />
                Aggiunto
              </span>
            )}
            <ChevronDown className="size-5 shrink-0 rotate-180" />
          </span>
        </button>

        <div className="mt-1 flex flex-col gap-3">
          <div className="text-base text-muted-foreground">{subtitle}</div>

          <div className="flex min-h-11 items-center justify-between gap-3">
            <span id="leave-all-label" className="text-[15px] text-foreground">
              Intero turno
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={leaveDraft.all}
              aria-labelledby="leave-all-label"
              onClick={() => setLeaveDraft({ ...leaveDraft, all: !leaveDraft.all })}
              className="relative h-8 w-[52px] shrink-0 rounded-full"
              style={{ backgroundColor: leaveDraft.all ? accent : "var(--app-switch-off)" }}
            >
              <span
                className="absolute top-[3px] size-[26px] rounded-full bg-white shadow"
                style={{ left: leaveDraft.all ? 23 : 3 }}
              />
            </button>
          </div>

          <div className={cn("grid grid-cols-2 gap-2.5", leaveDraft.all && "pointer-events-none opacity-40")}>
            <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
              Inizio
              <input
                type="time"
                value={leaveDraft.start}
                onChange={(ev) => setLeaveDraft({ ...leaveDraft, start: ev.target.value })}
                className={inputClass}
                style={{ backgroundColor: "var(--glass-chip)" }}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
              Fine
              <input
                type="time"
                value={leaveDraft.end}
                onChange={(ev) => setLeaveDraft({ ...leaveDraft, end: ev.target.value })}
                className={inputClass}
                style={{ backgroundColor: "var(--glass-chip)" }}
              />
            </label>
          </div>

          <div className="min-h-5 text-sm text-muted-foreground">{leaveInfo}</div>

          {choosingKind ? (
            kindChooser((k) => onSaveLeave({ all: true, kind: k }))
          ) : (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={close}
                className="min-h-11 flex-1 rounded-xl border border-border text-[15px] text-foreground"
              >
                Annulla
              </button>
              <button
                type="button"
                disabled={!leaveDraft.all && !leaveValid}
                onClick={() => {
                  if (leaveDraft.all) {
                    setChoosingKind(true);
                    return;
                  }
                  if (draftLeave && leaveValid) onSaveLeave(draftLeave);
                  close();
                }}
                className="min-h-11 flex-1 rounded-xl text-[15px] font-semibold disabled:opacity-40"
                style={{ backgroundColor: accent, color: accentText }}
              >
                Salva
              </button>
            </div>
          )}

          {hasLeave && (
            <button
              type="button"
              onClick={() => {
                onRemoveLeave();
                close();
              }}
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-border text-[15px] text-foreground"
            >
              <Minus className="size-[18px]" aria-hidden="true" />
              Rimuovi ferie o ROL
            </button>
          )}
        </div>
      </div>
    );
  }

  // panel === "ot"
  const durMin = toMinutes(otDraft.dur);
  const wholeShift = otDraft.side === "all";
  const otValid = !!ordinary && (wholeShift || (durMin !== null && durMin > 0));
  const preview =
    otValid && !wholeShift && durMin !== null && otDraft.side !== "all"
      ? shiftWithOvertime(ordinary, { side: otDraft.side, min: durMin })
      : null;
  const ordStart = ordinary ? toMinutes(ordinary.start) : null;
  const ordEnd = ordinary ? toMinutes(ordinary.end) : null;
  const ordinaryHours = ordStart !== null && ordEnd !== null ? formatHours(netMinutes(ordStart, ordEnd, ordinary?.brk)) : "";
  const info =
    preview && preview.ot
      ? `Straordinario ${preview.ot.start} – ${preview.ot.end}. Totale con ordinario: ${preview.total ?? ""}`
      : "";

  const segClass = "min-h-11 min-w-0 flex-1 whitespace-nowrap rounded-xl px-0.5 text-center seg-label tracking-tight";
  const dim = wholeShift ? "opacity-40" : "";
  const segStyle = (on: boolean) =>
    on ? { backgroundColor: accent, color: accentText } : undefined;

  return (
    <div ref={cardRef} className={cardClass}>
      <button
        type="button"
        onClick={close}
        aria-expanded
        className="flex w-full items-center justify-between gap-2 rounded-md text-left text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <h3 className="text-lg font-semibold">Straordinario</h3>
        <span className="inline-flex items-center gap-2.5">
          {hasOt && (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="size-2 rounded-full" style={{ backgroundColor: accent }} />
              Aggiunto
            </span>
          )}
          <ChevronDown className="size-5 shrink-0 rotate-180" />
        </span>
      </button>

      <div className="mt-1 flex flex-col gap-3">
        <div className="text-base text-muted-foreground">{subtitle}</div>

        <div
          className="flex items-baseline justify-between rounded-xl px-3 py-2.5"
          style={{ backgroundColor: "var(--glass-chip)" }}
        >
          <div>
            <div className="text-xs text-muted-foreground">Orario ordinario</div>
            <div className="text-[17px] font-semibold text-foreground">
              {ordinary ? `${ordinary.start} – ${ordinary.end}` : ""}
            </div>
          </div>
          <div className="text-sm text-muted-foreground">{ordinaryHours}</div>
        </div>

        <div className="flex gap-1">
          <button
            type="button"
            aria-pressed={otDraft.side === "before"}
            onClick={() => setOtDraft({ ...otDraft, side: "before" })}
            className={cn(segClass, otDraft.side === "before" ? "font-semibold" : cn("border border-border text-foreground", dim))}
            style={segStyle(otDraft.side === "before")}
          >
            Aggiungi prima
          </button>
          <button
            type="button"
            aria-pressed={otDraft.side === "after"}
            onClick={() => setOtDraft({ ...otDraft, side: "after" })}
            className={cn(segClass, otDraft.side === "after" ? "font-semibold" : cn("border border-border text-foreground", dim))}
            style={segStyle(otDraft.side === "after")}
          >
            Aggiungi dopo
          </button>
          <button
            type="button"
            aria-pressed={wholeShift}
            onClick={() => setOtDraft({ ...otDraft, side: "all" })}
            className={cn(segClass, wholeShift ? "font-semibold" : "border border-border text-foreground")}
            style={segStyle(wholeShift)}
          >
            Tutto il turno
          </button>
        </div>

        {!wholeShift && (
          <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
            Inserisci la durata dello straordinario (ore e minuti)
            <input
              type="time"
              value={otDraft.dur}
              onChange={(ev) => setOtDraft({ ...otDraft, dur: ev.target.value })}
              className={inputClass}
              style={{ backgroundColor: "var(--glass-chip)" }}
            />
          </label>
        )}

        {info && <div className="text-sm leading-snug text-muted-foreground">{info}</div>}

        <div className="flex gap-2">
          <button
            type="button"
            onClick={close}
            className="min-h-11 flex-1 rounded-xl border border-border text-[15px] text-foreground"
          >
            Annulla
          </button>
          <button
            type="button"
            disabled={!otValid}
            onClick={() => {
              if (!otValid) return;
              if (otDraft.side === "all") onSaveOvertime({ side: "all" });
              else if (durMin !== null) onSaveOvertime({ side: otDraft.side, min: durMin });
              close();
            }}
            className="min-h-11 flex-1 rounded-xl text-[15px] font-semibold disabled:opacity-40"
            style={{ backgroundColor: accent, color: accentText }}
          >
            Salva
          </button>
        </div>

        {hasOt && (
          <button
            type="button"
            onClick={() => {
              onRemoveOvertime();
              close();
            }}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-border text-[15px] text-foreground"
          >
            <Minus className="size-[18px]" aria-hidden="true" />
            Rimuovi straordinario
          </button>
        )}
      </div>
    </div>
  );
}
