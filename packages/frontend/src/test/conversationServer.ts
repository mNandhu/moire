/** `/llm/conversations` as services/llm/conversations.py answers it, for a
 * test's `fetch`: the revisions, the refusals and the tombstones. Every body
 * that reached it is kept (`bodies`), to look for what should not have, and the images it was given
 * (`pictures`, `key/id`). */
export function conversationServer() {
  type Part = { data: unknown; rev: number; by: string };
  type Row = { rev: number; last: number; name: string; parts: Map<string, Part>; deleted?: boolean };
  const pictures = new Set<string>();
  const rows = new Map<string, Row>();
  const bodies: string[] = [];
  const state = { down: false, refuse: (_part: string) => false, loseAnswer: false, noPictures: false };
  const since = (r: Row, rev: number) => ({
    rev: r.rev, last: r.last,
    parts: [...r.parts].filter(([, p]) => p.rev > rev && (rev > 0 || p.data !== null)).map(([id, p]) => ({ id, data: p.data, by: p.by })),
  });
  const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });

  const named = (key: string) => [...rows.get(key)?.parts ?? []].flatMap(([id, p]) => {
    const own = id.startsWith("turn:") && (p.data as { attachments?: { picture?: string }[] } | null)?.attachments?.flatMap(a => a.picture ?? []);
    return own || [];
  });
  /** What no turn names goes; what one does and isn't here is asked for. */
  function settled(key: string) {
    for (const p of pictures) if (p.startsWith(key + "/") && !named(key).includes(p.split("/")[1])) pictures.delete(p);
    const missing = named(key).filter(id => !pictures.has(`${key}/${id}`));
    return missing.length ? { missing } : {};
  }

  function handle(url: string, init?: RequestInit): Response | undefined {
    const image = /\/llm\/conversations\/([^/]+)\/images\/([0-9a-f]{32})$/.exec(url);
    if (image) {
      const [, key, id] = image;
      if (state.noPictures) throw new TypeError("Failed to fetch");
      if (init?.method !== "PUT") return pictures.has(`${key}/${id}`) ? new Response("webp") : json({ detail: "No such image" }, 404);
      if (!named(key).includes(id)) return json({ detail: "No turn of this conversation has this image" }, 404);
      pictures.add(`${key}/${id}`);
      return json({ ok: true });
    }
    const at = /\/llm\/conversations(?:\/([^?/]+))?(?:\?since=(\d+))?$/.exec(url);
    if (!at) return undefined;
    if (init?.body) bodies.push(String(init.body));
    if (state.down) throw new TypeError("Failed to fetch");
    const key = at[1];
    if (!key) return json([...rows].filter(([, r]) => !r.deleted).map(([key, { name, last, rev }]) => ({ key, name, last, rev })));
    const row = rows.get(key);
    if (init?.method === "DELETE") {
      rows.set(key, { rev: (row?.rev ?? 0) + 1, last: 0, name: "", parts: new Map(), deleted: true });
      settled(key);
      return json({});
    }
    if (row?.deleted) return json({ detail: "this conversation was deleted" }, 410);
    if (init?.method !== "POST") return row ? json({ ...since(row, Number(at[2] ?? 0)), ...settled(key) }) : json({ detail: "no such conversation" }, 404);
    const body = JSON.parse(String(init.body)) as { rev: number; last: number; parts: Record<string, unknown>; by: string };
    if (!row && body.rev > 0) return json({ detail: "no such conversation" }, 404);
    if (row && row.rev !== body.rev) return json({ behind: true, ...since(row, body.rev < row.rev ? body.rev : 0) });
    const refused = Object.keys(body.parts).filter(state.refuse);
    const next = row ?? { rev: 0, last: 0, name: "", parts: new Map<string, Part>() };
    next.rev++;
    next.last = Math.max(next.last, body.last);
    for (const [id, data] of Object.entries(body.parts)) {
      if (refused.includes(id)) continue;
      next.parts.set(id, { data, rev: next.rev, by: body.by });
      if (id === "name") next.name = (data as { name?: string } | null)?.name ?? "";
    }
    rows.set(key, next);
    if (state.loseAnswer) { state.loseAnswer = false; throw new TypeError("Failed to fetch"); }
    return json({ rev: next.rev, refused, ...settled(key) });
  }
  return { rows, pictures, bodies, state, handle };
}
