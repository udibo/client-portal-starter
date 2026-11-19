import { expect, it } from "vitest";

import { formText } from "./forms.ts";

it("reads trimmed text and leaves absent or uploaded fields empty", () => {
  const form = new FormData();
  form.set("title", "  Brief  ");
  form.set("file", new File(["document"], "brief.txt"));
  expect(formText(form, "title")).toBe("Brief");
  expect(formText(form, "absent")).toBe("");
  expect(formText(form, "file")).toBe("");
});
