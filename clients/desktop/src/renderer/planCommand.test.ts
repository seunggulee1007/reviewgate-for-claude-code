// docs/PROTOCOL.md §56.5 `/plan <description>` in a classic chat: the description goes out in plan mode or not at all, and
// what does not go out comes back to the chat it was typed in — as the Mac's PlanCommandTests.
import { beforeAll, describe, expect, it } from "vitest";
import type { DraftImage } from "./composerAttach";
import { initI18n } from "./i18n";
import { NO_CHIPS, runPlanCommand, type BoxDraft, type PlanFacts, type TakenDraft } from "./planCommand";
import type { ModePick } from "./storeAutoMode";

beforeAll(() => initI18n("en", "win32"));

const image = (id: number): DraftImage => ({ id, name: `${id}.png`, bytes: 1, attachment: { kind: "image", mediaType: "image/png", dataBase64: "AA==" }, url: "" });
const chips = (mentions: string[] = [], images: DraftImage[] = []) => ({ mentions, mentionDirs: {}, images });
const idle: PlanFacts = { open: true, starting: false, turn: false, reverting: false, canSend: true, canSteer: false, answeringPlan: false };
const planTurn: PlanFacts = { ...idle, turn: true, canSend: false, canSteer: true };
const TURN = "The running turn can't take this — send it again when the turn ends";
const CHANGED = "The chat or its mode changed before plan mode was on — nothing was sent";

/** A window: what the session says, its box, the drafts kept for other chats; `sent` is everything that went to the engine. */
function setup(facts: PlanFacts, o: { refuse?: string; holds?: boolean; model?: string } = {}) {
  const w = {
    facts,
    sent: [] as [how: string, text: string, extras: object][],
    said: [] as string[],
    history: [] as string[],
    model: o.model ?? (null as string | null),
    box: { text: "", chips: NO_CHIPS, key: "p:a" } as TakenDraft | null,
    kept: new Map<string, BoxDraft>(),
    notes: new Map<string, string>(),
    answer: (_: ModePick) => {},
    run(description: string, taken: BoxDraft, pick?: ModePick) {
      return runPlanCommand(description, { ...taken, key: "p:a" }, {
        now: () => w.facts,
        pick: () => (pick ? Promise.resolve(pick) : new Promise<ModePick>((r) => (w.answer = r))),
        holds: () => o.holds === true,
        send: async (how, text, extras) => {
          w.sent.push([how, text, extras]);
          return o.refuse ?? null;
        },
      }, {
        shown: () => w.box,
        show: (d) => void (w.box = { ...d, key: w.box!.key }),
        model: () => w.model,
        modelUsed: () => void (w.model = null),
        say: (why) => void w.said.push(why),
        remember: (text) => void w.history.push(text),
      }, { load: (key) => w.kept.get(key) ?? { text: "", chips: NO_CHIPS }, save: (key, d) => void w.kept.set(key, d), note: (key, why) => void w.notes.set(key, why) });
    },
  };
  return w;
}

describe("/plan <description>: what goes out", () => {
  it("goes out with its chips and the one-message model once plan mode is on", async () => {
    const w = setup(idle, { model: "opus" });
    await w.run("add a login page", { text: "/plan add a login page", chips: chips(["src/a.ts"], [image(1)]) }, "on");
    expect(w.sent).toEqual([["send", "add a login page", { mentions: ["src/a.ts"], attachments: [image(1).attachment], model: "opus" }]]);
    expect([w.history, w.said, w.model]).toEqual([["add a login page"], [], null]);
    expect(w.box?.text).toBe("");
  });

  it("goes into a plan-mode turn, as a plain Enter; the one-message model stays", async () => {
    const w = setup(planTurn, { model: "opus" });
    await w.run("use OAuth", { text: "/plan use OAuth", chips: chips(["src/a.ts"]) }, "on");
    expect(w.sent).toEqual([["steer", "use OAuth", { mentions: ["src/a.ts"], attachments: [] }]]);
    expect(w.model).toBe("opus");
  });

  it("comes back when the turn cannot take it: refused, images, a plan just answered", async () => {
    const refused = setup(planTurn, { refuse: "steer_unavailable" });
    await refused.run("use OAuth", { text: "/plan use OAuth", chips: NO_CHIPS }, "on");
    expect([refused.said, refused.box?.text, refused.history]).toEqual([[TURN], "/plan use OAuth", []]);
    for (const [facts, images] of [[planTurn, [image(1)]], [{ ...idle, answeringPlan: true }, []], [{ ...planTurn, canSteer: false }, []]] as [PlanFacts, DraftImage[]][]) {
      const w = setup(facts);
      await w.run("use OAuth", { text: "/plan use OAuth", chips: chips([], images) }, "on");
      expect([w.sent, w.said, w.box]).toEqual([[], [TURN], { text: "/plan use OAuth", chips: chips([], images), key: "p:a" }]);
    }
  });

  it("comes back when the send is refused or a review would hold it in the queue", async () => {
    const refused = setup(idle, { refuse: "another session runs", model: "opus" });
    await refused.run("x", { text: "/plan x", chips: NO_CHIPS }, "on");
    expect([refused.said, refused.box?.text, refused.model]).toEqual([["another session runs"], "/plan x", "opus"]);
    const held = setup(idle, { holds: true });
    await held.run("x", { text: "/plan x", chips: NO_CHIPS }, "on");
    expect([held.sent, held.said, held.box?.text]).toEqual([[], ["Waits until you finish the review"], "/plan x"]);
  });

  it("says when plan mode comes: at the turn's end, or once the session is ready", async () => {
    const turn = setup({ ...planTurn });
    await turn.run("x", { text: "/plan x", chips: NO_CHIPS }, "waits");
    expect([turn.sent, turn.said]).toEqual([[], ["Plan mode starts when this turn ends — send this again then"]]);
    const starting = setup({ ...idle, starting: true, canSend: false });
    await starting.run("x", { text: "/plan x", chips: NO_CHIPS }, "waits");
    expect(starting.said).toEqual(["Plan mode starts once the session is ready — send this again then"]);
    const alone = setup({ ...planTurn });
    await alone.run("", { text: "/plan", chips: NO_CHIPS }, "waits");
    expect([alone.said, alone.box?.text]).toEqual([[], ""]); // the mode line says it waits
    const closed = setup({ ...idle, open: false });
    await closed.run("", { text: "/plan", chips: NO_CHIPS }, "on");
    expect(closed.said).toEqual(["The permission mode can be picked once the session has started"]);
  });
});

describe("/plan <description>: what comes back", () => {
  const taken = { text: "/plan x", chips: chips(["src/a.ts"], [image(1)]) };

  it("a refusal fills only what is empty: an image pasted meanwhile stays, the banner says why", async () => {
    const w = setup(idle);
    const run = w.run("x", taken);
    w.box = { text: "", chips: chips([], [image(2)]), key: "p:a" };
    w.answer("refused");
    await run;
    expect(w.box).toEqual({ text: "/plan x", chips: chips(["src/a.ts"], [image(2)]), key: "p:a" });
    expect([w.sent, w.said, w.history]).toEqual([[], [], []]);
  });

  it("new text stays, and the taken one is in the prompt history", async () => {
    const w = setup(idle);
    const run = w.run("x", taken);
    w.box = { text: "wait", chips: NO_CHIPS, key: "p:a" };
    w.answer("refused");
    await run;
    expect(w.box).toEqual({ text: "wait", chips: taken.chips, key: "p:a" });
    expect(w.history).toEqual(["/plan x"]);
  });

  it("another chat shown meanwhile gets neither the message nor the chips", async () => {
    const w = setup(idle);
    const run = w.run("x", taken);
    const other: TakenDraft = { text: "hello", chips: chips([], [image(2)]), key: "p:b" };
    w.box = other;
    w.answer("on");
    await run;
    expect([w.sent, w.said]).toEqual([[], [CHANGED]]);
    expect(w.box).toBe(other);
    expect(w.kept.get("p:a")).toEqual(taken);
  });

  it("no box on screen when the answer comes: the draft waits for its chat with why", async () => {
    const w = setup(idle);
    const run = w.run("x", taken);
    w.box = null;
    w.answer("on");
    await run;
    expect([w.sent, w.said]).toEqual([[], []]);
    expect([w.kept.get("p:a"), w.notes.get("p:a")]).toEqual([taken, CHANGED]);
  });

  it("another mode picked meanwhile: nothing goes out", async () => {
    const w = setup(idle);
    await w.run("x", taken, "overtaken");
    expect([w.sent, w.said, w.box?.text]).toEqual([[], [CHANGED], "/plan x"]);
  });
});
