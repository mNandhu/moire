import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { isNotFound } from "@/lib/api";
import { useLocalPref } from "@/hooks/useLocalPref";
import { useActiveRun, useRuns } from "../lib/runs";
import { preloadablePage } from "@/lib/lazyPage";
import type { RunCardProps } from "./RunCard";

/** Most drafts have no calibration beside them. */
const { Page: RunCard } = preloadablePage<RunCardProps>(() => import("./RunCard").then(m => ({ default: m.RunCard })));

/** The calibration last started outside a conversation. */
const LAST_RUN = "moire.generate.calibration";

/** That calibration, over the batches, until it is taken away. */
export function CalibrationHere({ takePicked, canUseWorkflow }: Pick<RunCardProps, "takePicked" | "canUseWorkflow">) {
  const [last, setLast] = useLocalPref(LAST_RUN, "");
  const [params, setParams] = useSearchParams();
  const [flash, setFlash] = useState<string>();
  const asked = params.get("run");
  // One started in another browser is shown here too, while it goes.
  const { data: active } = useActiveRun(true, false);
  const going = active && active.thread == null && active.state !== "ended" ? active.id : "";
  const id = asked || going || last;
  const [query] = useRuns(id ? [id] : []);
  const run = query?.data;
  const gone = isNotFound(query?.error);
  // Kept: it is still shown once it has ended.
  useEffect(() => { if (id && id !== last) setLast(id); }, [id, last, setLast]);
  useEffect(() => {
    if (!asked || !(run || gone)) return;
    setFlash(asked);
    setParams(p => { p.delete("run"); return p; }, { replace: true });
  }, [asked, run, gone, setParams]);
  useEffect(() => {
    if (!flash) return;
    const el = document.getElementById(`run-${flash}`);
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    el?.focus({ preventScroll: true });
    const t = window.setTimeout(() => setFlash(undefined), 1600);
    return () => window.clearTimeout(t);
  }, [flash]);
  if (!id) return null;
  return <Suspense fallback={null}><RunCard id={id} run={gone ? undefined : run} gone={gone} flash={flash === id} dense canUseWorkflow={canUseWorkflow} takePicked={takePicked} close={() => setLast("")} /></Suspense>;
}
