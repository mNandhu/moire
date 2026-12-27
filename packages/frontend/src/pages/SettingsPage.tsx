import { Suspense, useEffect, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";
import { SETTINGS_SECTIONS, resolveSettingsSection } from "@/features/settings/components/registry";
import { SettingsTabs } from "@/features/settings/components/SettingsTabs";
import { AiSettingsFormProvider } from "@/features/ai/hooks/useAiSettingsForm";
import { PageHeader, PageBody } from "@/app/components/PageHeader";
import { SectionLookContext } from "@/components/ui/Card";
import { SettingsNav } from "@/features/settings/components/SettingsNav";

export default function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();

  const requested = params.get("section");
  const { section: active, part } = resolveSettingsSection(requested);

  // An id naming a part (an old tab's link) becomes its section's, at the
  // part: `?section=boilerplate` -> `?section=prompts#boilerplate`.
  useEffect(() => {
    if (!part) return;
    const next = new URLSearchParams(params);
    next.set("section", active.id);
    navigate({ search: `?${next}`, hash: part }, { replace: true });
  }, [part, active.id, params, navigate]);

  const selectSection = (id: string) => {
    const next = new URLSearchParams(params);
    next.set("section", id);
    setParams(next, { replace: true });
  };

  const ActivePanel = active.Component;
  const topRef = useRef<HTMLDivElement>(null);
  const { hash } = useLocation();

  // Another section opens at its top: the page scroller would otherwise keep
  // the last one's offset. A link to a part (a hash) scrolls there instead.
  useLayoutEffect(() => {
    if (!hash) topRef.current?.scrollIntoView({ block: "start" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active.id]);

  useDocumentTitle(`${active.label} · Settings`);

  // A handful of sections, so a menu at the page's left edge (tabs where
  // the page is narrow), each section's settings as rows in panels beside it.
  return (
    <>
      <div ref={topRef} />
      <PageHeader title="Settings" width="full" />
      <PageBody width="full">
        <div className="[container-type:inline-size]">
        <div className="mb-5 [@container_(min-width:52rem)]:hidden">
          <SettingsTabs sections={SETTINGS_SECTIONS} active={active} onSelect={selectSection} />
        </div>
        <div className="gap-8 [@container_(min-width:52rem)]:grid [@container_(min-width:52rem)]:grid-cols-[15rem_minmax(0,1fr)]">
          <SettingsNav active={active} onSelect={selectSection} />
          <div className="min-w-0 max-w-5xl space-y-6 [container-type:inline-size]">
            <div className="flex items-center gap-4 pt-1">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-brand-500/15 text-brand-300 ring-1 ring-brand-400/25">
                <active.icon size={22} />
              </span>
              <div className="min-w-0">
                <h2 className="text-xl font-semibold text-neutral-50">{active.label}</h2>
                {active.description && <p className="mt-0.5 text-sm text-neutral-400">{active.description}</p>}
              </div>
            </div>
            <AiSettingsFormProvider>
              <SectionLookContext.Provider value="settings">
                {/* The panels load on first use; the menu stays meanwhile. */}
                <Suspense fallback={null}>
                  <ActivePanel />
                </Suspense>
              </SectionLookContext.Provider>
            </AiSettingsFormProvider>
          </div>
        </div>
        </div>
      </PageBody>
    </>
  );
}
