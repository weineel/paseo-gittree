import assert from "node:assert/strict";
import test from "node:test";
import { clipboardPaths } from "../client/clipboard-paths.ts";

test("copied paths start at the workspace even when it is inside the target repository", () => {
  assert.deepEqual(clipboardPaths("/work/app/src", "/work/app", "README.md"), {
    absolute: "/work/app/README.md", relative: "../README.md",
  });
  assert.equal(clipboardPaths("/work/app/src", "/work/app", "src2/file.ts").relative, "../src2/file.ts");
  assert.equal(clipboardPaths("/work/app/src", "/work/app", "src").relative, ".");
  assert.equal(clipboardPaths("/work", "/work/app", "nested/").relative, "app/nested/");
});

test("copied paths preserve POSIX filename characters and the Windows host's path syntax", () => {
  assert.deepEqual(clipboardPaths("/", "/", "dir/a\\b #%.ts"), {
    absolute: "/dir/a\\b #%.ts", relative: "dir/a\\b #%.ts",
  });
  assert.deepEqual(clipboardPaths("C:\\Work", "c:\\Work\\repo", "src/test.ts"), {
    absolute: "c:\\Work\\repo\\src\\test.ts", relative: "repo\\src\\test.ts",
  });
  assert.deepEqual(clipboardPaths("\\\\server\\share", "\\\\server\\share\\repo", "dir/name"), {
    absolute: "\\\\server\\share\\repo\\dir\\name", relative: "repo\\dir\\name",
  });
});
