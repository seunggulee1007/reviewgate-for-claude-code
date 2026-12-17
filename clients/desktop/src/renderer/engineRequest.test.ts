import { describe, expect, it } from "vitest";
import { engineRequest, refusalOf } from "./engineRequest";

describe("engineRequest", () => {
  it("keeps a save refusal's version and reason (§83)", async () => {
    const refuse = (r: object) => ({ request: async () => undefined as never, requestDetailed: async () => ({ ok: false as const, error: "refused", ...r }) });
    const save = { type: "save_file", path: "a.ts", text: "a", version: "v1" } as const;
    const changed = await engineRequest(save, refuse({ error: "file_changed_on_disk:a.ts", code: "file_changed_on_disk", version: "v2" })).catch((e: unknown) => e);
    expect(refusalOf(changed)).toEqual({ code: "file_changed_on_disk", error: "file_changed_on_disk:a.ts", detail: "a.ts", version: "v2" });
    const blocked = await engineRequest(save, refuse({ error: "file_not_editable:symlink", code: "file_not_editable", reason: "symlink" })).catch((e: unknown) => e);
    expect(refusalOf(blocked)).toEqual({ code: "file_not_editable", error: "file_not_editable:symlink", detail: "symlink", reason: "symlink" });
  });
});
