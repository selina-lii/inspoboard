// "Formulas → words" (SPEC 7.10): one icon button (Σ) in the reader bar (and in a page). With a "math-text" plugin, the words
// of each formula show at the left of the text, and read aloud says them in place of the formula.
// - Off: no formula work at all (a PDF is not scanned).
// - On, in a PDF: formulas are found when they are needed (the sentences that read aloud says next, the pages in
//   view) and saved for this PDF. A spinner shows while this work runs.

import { LoaderCircle, Sigma } from "lucide-react";
import { useSession, useSessionState } from "../app/sessionContext";
import "./plugins.css";

export function FormulaButton({ busy = false, count = null }: { busy?: boolean; count?: number | null }) {
  const session = useSession();
  const { settings } = useSessionState();
  const on = settings.formulaNotes;
  const set = (value: boolean) => void session.updateSettings({ formulaNotes: value });
  // One icon, as the other tools of the bar (no label): the tip says what it does, and the number of formulas.
  const tip = !on
    ? "Formulas → words: read aloud says each formula as words, and the words show at the left of the text"
    : busy
      ? "Reading formulas (for the next sentences and the pages in view). Click: off"
      : count === null
        ? "Formulas are read as words, and their words show at the left (click: off)"
        : `${count} formulas are read as words, and their words show at the left (click: off)`;
  return (
    <button className={`icon-button formula-button${on ? " active" : ""}`} data-tip={tip} data-tip-end aria-pressed={on} onClick={() => set(!on)}>
      {on && busy ? <LoaderCircle size={16} className="spin" /> : <Sigma size={16} />}
    </button>
  );
}
