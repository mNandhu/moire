import { Suspense, useContext, useLayoutEffect, useState } from "react";
import { SetDraftContext } from "@/features/generate/components/AssistantProvider";
import { preloadablePage } from "@/lib/lazyPage";
import { useThreads } from "../hooks/useThreads";
import type { ConversationProps } from "./ConversationView";

const { Page: ConversationView, preload: preloadConversation } = preloadablePage(() => import("./ConversationView"));
export { preloadConversation };

/** Generate's conversations. They are kept from the start, shown or not:
 * the draft Manual edits is stored with the one it is of. The rest is read
 * the first time Conversation shows, and stays from then on, so that an
 * answer still lands after a switch to Manual. */
export function Conversation(props: ConversationProps) {
  const { form, visible, draftPrivate = false, remix } = props;
  const kept = useThreads(form, visible, draftPrivate);
  // Each thread is a draft: the Describe box keeps its proposals apart.
  const setDraft = useContext(SetDraftContext);
  const id = kept.thread.id;
  useLayoutEffect(() => setDraft?.(id), [setDraft, id]);
  // A remix comes in before Conversation shows: the view starts it.
  const needed = visible || !!remix;
  const [opened, setOpened] = useState(needed);
  if (needed && !opened) setOpened(true);
  return opened && <Suspense fallback={null}><ConversationView {...props} kept={kept} /></Suspense>;
}
