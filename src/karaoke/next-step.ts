import { useEffect, useState } from "react";
import type { Plan } from "./plan";
import type { Take } from "./take";
import { plansFor, takesFor } from "./takes-db";

interface Stored {
  plans: Plan[];
  takes: Take[];
}

/** A song's practice plans and takes, newest first; null until they are read. Read again when `stored` changes. */
export function useStored(songKey: string | null, stored: number): Stored | null {
  const [found, setFound] = useState<(Stored & { of: string }) | null>(null);
  useEffect(() => {
    let gone = false;
    if (songKey === null) return;
    void Promise.all([plansFor(songKey).catch(() => []), takesFor(songKey).catch(() => [])]).then(([plans, takes]) => {
      if (!gone) setFound({ of: songKey, plans, takes });
    });
    return () => void (gone = true);
  }, [songKey, stored]);
  return found?.of === songKey ? found : null;
}

export type NextStep =
  | { kind: "sing"; again: boolean }
  /** Find what to practise in a take. */
  | { kind: "review"; take: Take }
  | { kind: "practise"; plan: Plan; cleared: number };

/** What brings a song forward: practise what is weak, else find out what is, else sing it. */
export function nextStep({ plans, takes }: Stored): NextStep {
  const [plan] = plans;
  const [take] = takes;
  const isNewer = take && (!plan || take.created > plan.created);
  if (plan && !plan.finished) return { kind: "practise", plan, cleared: plan.focus.filter((id) => plan.progress[id]?.cleared).length };
  // Also when the plan is finished: a take sung since then shows what is left.
  if (isNewer) return { kind: "review", take };
  return { kind: "sing", again: takes.length > 0 || plans.length > 0 };
}
